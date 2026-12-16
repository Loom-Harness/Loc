// M-T1.3 Phase 1 — a Flutter (Dart/Riverpod) page READS a query-time
// projection.  Sixth and LAST leg, after React (#2324), Vue (#2366), Svelte
// (#2369), Angular (#2376) and Feliz (#2467).
//
// Flutter forks the client-module emitter (no zod, no TanStack Query, and the
// unit a page consumes is a `FutureProvider` it `ref.watch`es rather than a
// hook), but it does NOT fork the readability predicate — the last describe
// below is what holds that line.
//
// The emission is two halves that have to agree: a `<Proj>Row` class in
// `models.dart` and a provider in `reads.dart` that decodes into it.  Both are
// derived from one `FlutterRead` descriptor, and these assertions are what
// would catch them drifting apart — or, more likely, the page hoisting a
// `ref.watch(<var>Provider)` for a provider the collector never emitted (the
// exact failure `collectFlutterReads` used to have, since it skipped
// projection reads while the walker resolved them).

import { describe, expect, it } from "vitest";
import { generateSystemFilesUnchecked } from "../../_helpers/generate.js";

/** `select orders = count, revenue = sum(o.total)` — no `group by`, so ONE row. */
const SINGLETON = `
system Shop {
  subdomain Sales {
    context Orders with scaffoldHandlers {
      enum OrderStatus { Draft Confirmed }
      aggregate Order {
        code: string
        total: money
        status: OrderStatus
        derived display: string = code
      }
      repository Orders for Order {}
      criterion ConfirmedOrders of Order as o = o.status == OrderStatus.Confirmed
      projection SalesTotals {
        orders: int
        revenue: money
        from Order as o
        where ConfirmedOrders
        select orders = count, revenue = sum(o.total)
      }
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  ui WebApp {
    api Sales: SalesApi
    page Dash {
      route: "/dash"
      title: "Dashboard"
      body: Stack {
        QueryView {
          of: Sales.SalesTotals,
          loading: Text { "Loading" },
          error: Text { "Failed" },
          empty: Text { "No data" },
          data: t => Stack {
            Text { t.orders },
            Money { t.revenue }
          }
        }
      }
    }
  }
  deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
  deployable shopApp { platform: flutter targets: api ui: WebApp { Sales: api } port: 3000 }
}
`;

/** `emitted` for the UNREADABLE-projection case, whose whole premise is a
 *  projection shape the validator refuses. */
async function emittedUnchecked(src: string): Promise<Map<string, string>> {
  return generateSystemFilesUnchecked(
    src,
    "an unreadable projection (non-id key + group by) is the input under test — " +
      "correcting it into readability would delete the case",
  );
}

function file(files: Map<string, string>, suffix: string): string {
  const hit = [...files].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`no ${suffix} emitted; got ${[...files.keys()].join(", ")}`);
  return hit[1];
}

describe("flutter forks the emitter, NOT the readability rule", () => {
  it("agrees with the shared predicate about what is readable", async () => {
    // Every port so far has held this line: the framework decides how to emit
    // a projection read, never WHETHER a given projection is readable.  A
    // keyed projection is unreadable on every frontend, so Flutter must emit
    // no row and no provider for it — not "a Flutter-shaped opinion about it".
    const keyed = SINGLETON.replace(
      "      projection SalesTotals {",
      `      projection ByCode keyed by code {
        code: string
        n: int
        from Order as o
        group by o.code
        select code = o.code, n = count
      }
      projection SalesTotals {`,
    );
    // Deliberately invalid, and doubly so: `keyed by code` is not id-shaped
    // (`loom.projection-key-not-id`) and pairing `keyed by` with `group by` is
    // rejected outright (`loom.projection-groupby-keyed-invalid`).  An
    // UNREADABLE projection is precisely the input this pins, so it must reach
    // the emitter rather than be corrected into readability.
    const files = await emittedUnchecked(keyed);
    expect(file(files, "lib/models.dart")).not.toContain("class ByCodeRow");
    expect(file(files, "lib/reads.dart")).not.toContain("byCodeReadProvider");
    // …and the readable sibling in the same context is unaffected.
    expect(file(files, "lib/models.dart")).toContain("class SalesTotalsRow");
  });
});
