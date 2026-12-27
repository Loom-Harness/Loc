// A page READS a query-time projection.
//
// Three pieces, each pinned below: the row schemas in `src/api/projections.ts`, the
// route client the page's hook comes from (`src/api/routes.ts`), and the
// single-record binding a singleton needs (one object out, so the collection
// semantics would read `.length` on an object and render nothing).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      enum OrderStatus { Draft Confirmed }
      aggregate Order is optimisticallyConcurrent {
        code: string
        total: money
        status: OrderStatus
        derived display: string = code
      }
      criterion Confirmed of Order as o = o.status == OrderStatus.Confirmed
      projection SalesTotals {
        orders: int
        revenue: money
        from Order as o
        where Confirmed
        select orders = count, revenue = sum(o.total)
      }
    }
  }

  api SalesApi has routes(of: Sales)
  storage primarySql { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primarySql }

  ui WebApp has pages(of: [SalesApi]), home {
    page Dash {
      route: "/dash"
      title: "Dashboard"
      body: Stack {
        QueryView {
          of: SalesApi.getSalesTotals(),
          empty: Text { "No data" },
          data: t => Group {
            Stat { "Orders", t.orders },
            Stat { "Revenue", Money { t.revenue } }
          }
        }
      }
    }
  }

  deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
  deployable web { platform: web design: shadcn targets: api ui: WebApp { SalesApi: api } port: 3000 }
}
`;

/** The react deployable's files, path-prefixed off the system tree. */
async function files(src = SRC): Promise<Map<string, string>> {
  const all = await generateSystemFiles(src);
  const out = new Map<string, string>();
  for (const [path, content] of all) {
    if (path.startsWith("web/")) out.set(path.slice("web/".length), content);
  }
  return out;
}

describe("react projection client", () => {
  it("emits a `src/api/projections.ts` module", async () => {
    expect((await files()).has("src/api/projections.ts")).toBe(true);
  });

  it("mirrors the backend row shape field-for-field", async () => {
    // Both sides read the same `wireShape`, so they cannot drift.  Money is the
    // interesting one: `moneySchema` parses the wire string into a Decimal.
    const m = (await files()).get("src/api/projections.ts")!;
    expect(m).toContain("export const SalesTotalsResponse = z.object({");
    expect(m).toContain("orders: z.number().int(),");
    expect(m).toContain("revenue: moneySchema,");
  });

  it("hits the projection's own route with no arguments", async () => {
    // A singleton read takes no id and no query — the projection IS the row.
    const m = (await files()).get("src/api/routes.ts")!;
    expect(m).toContain("export function useGetSalesTotals() {");
    expect(m).toContain('queryKey: ["route", "getSalesTotals", ],');
    expect(m).toContain("await api.get(`/projections/sales_totals`)");
    expect(m).toContain("return SalesTotalsResponse.parse(response);");
  });

  it("is NOT emitted for a projection-free app", async () => {
    // Byte-identical output for every app that declares no readable
    // projection — the module is emitted on demand, not unconditionally.
    const plain = `system S {
  subdomain Sales { context Orders has handlers {
    aggregate Order is optimisticallyConcurrent { code: string  derived display: string = code }
  } }
  api SalesApi has routes(of: Sales)
  storage primarySql { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primarySql }
  ui WebApp has pages(of: [SalesApi]), home {
    page Dash { route: "/dash"  title: "D"  body: Stack { Text { "hi" } } }
  }
  deployable api { platform: node contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 }
  deployable web { platform: web design: shadcn targets: api ui: WebApp { SalesApi: api } port: 3000 }
}`;
    expect((await files(plain)).has("src/api/projections.ts")).toBe(false);
  });
});

describe("react projection read in a page", () => {
  it("resolves the read to a hoisted hook — no unresolved receiver", async () => {
    const page = (await files()).get("src/pages/dash.tsx")!;
    expect(page).toContain('import { useGetSalesTotals } from "../api/routes";');
    expect(page).toContain("const getSalesTotals = useGetSalesTotals();");
    expect(page).not.toContain("unresolved");
    expect(page).not.toContain("undefined.SalesTotals");
  });

  it("binds SINGLE-record, since a singleton returns one object", async () => {
    // The collection semantics (`data.length === 0` / `> 0`) would read
    // `.length` on an object — always undefined, so the body would never
    // render.  Derived from the query, not from an author-written `single:`.
    const page = (await files()).get("src/pages/dash.tsx")!;
    expect(page).toContain("{ getSalesTotals.data && (");
    expect(page).not.toContain("getSalesTotals.data.length");
  });

  it("reads row fields straight off `.data`", async () => {
    expect((await files()).get("src/pages/dash.tsx")!).toContain("getSalesTotals.data.orders");
  });
});

describe("Stat with a nested display primitive", () => {
  it("renders a money value through `Money` instead of dropping it", async () => {
    // A `money` deserialises client-side to a decimal.js `Decimal`: a bare
    // React child is `TS2322: Type 'Decimal' is not assignable to ReactNode`.
    const page = (await files()).get("src/pages/dash.tsx")!;
    expect(page).toContain("<MoneyValue value={ getSalesTotals.data.revenue } />");
  });

  it("leaves a plain expression value on the text path", async () => {
    // The nested-primitive branch must not disturb the ordinary slot.
    expect((await files()).get("src/pages/dash.tsx")!).toContain(
      ">{getSalesTotals.data.orders}</p>",
    );
  });
});

// ---------------------------------------------------------------------------
// The SHORTHAND projection's response shape.
//
// `projection BigOrders { from Order as o where Confirmed }` — no declared row
// fields, no `select` — returns the filtered SOURCE ROWS: a JSON array whose
// element shape is the source aggregate's own wire shape.  It is UNKEYED, so
// "is this grouped" does not answer array-vs-object; "is this the whole-table
// aggregation" does (`projectionReadShape`).
// ---------------------------------------------------------------------------

const SHORTHAND = SRC.replace(
  "      projection SalesTotals {",
  `      projection BigOrders { from Order as o where Confirmed }
      projection SalesTotals {`,
).replace(
  `        QueryView {
          of: SalesApi.getSalesTotals(),`,
  `        QueryView {
          of: SalesApi.listBigOrders(),
          empty: Text { "No big orders" },
          data: rows => Text { "{rows.count} big orders" }
        },
        QueryView {
          of: SalesApi.getSalesTotals(),`,
);

describe("shorthand projection client", () => {
  it("wraps the row in z.array — the shorthand read returns the source ROWS", async () => {
    const m = (await files(SHORTHAND)).get("src/api/projections.ts")!;
    expect(m).toContain("export const BigOrdersRow = z.object({");
    expect(m).toContain("export const BigOrdersResponse = z.array(BigOrdersRow);");
    // The whole-table aggregation on the same system stays the bare object.
    expect(m).toContain("export const SalesTotalsResponse = z.object({");
  });

  it("binds it with the COLLECTION arms, not the singleton object check", async () => {
    const page = (await files(SHORTHAND)).get("src/pages/dash.tsx")!;
    expect(page).toContain("listBigOrders.data && listBigOrders.data.items.length === 0");
    expect(page).toContain("listBigOrders.data && listBigOrders.data.items.length > 0");
    expect(page).not.toContain("!listBigOrders.data &&");
  });
});
