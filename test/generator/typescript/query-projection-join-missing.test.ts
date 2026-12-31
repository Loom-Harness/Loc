// A query-time projection's `join` lookup is TOTAL on node (G2667-D3, node arm).
//
// `join <Agg> as c on <idRef>` bulk-loads the followed aggregate THROUGH its
// repository (`findManyByIds`), so the joined aggregate's own capability
// filters apply to that load: a `softDeletable` target that has been deleted,
// an out-of-tenant target under `tenantOwned`, or an ordinary dangling
// reference is simply ABSENT from the `Map` the handler builds.  The emitter
// read it as `customerById.get(<key> as string)!.name` — a TypeError ("Cannot
// read properties of undefined") → 500, produced by data the model permits, on
// a route that is not even about the missing row.
//
// The rule pinned here is the .NET arm's: LEFT JOIN — the source row survives
// and the joined field carries the absent value.  Dropping the source row
// instead would let a FOREIGN aggregate's filters change this projection's row
// count while the source aggregate's own list still shows the row, trading one
// silent failure for another.
//
// Node passes ONE looked-up row per join ALIAS (`customer`) to the row's serializer
// rather than the .NET arm's one `out var` per joined SELECT: a `Map.get` is the whole
// lookup here, so every field on the same alias shares it.
//
// Why a string test: `tsc` is blind to it (`!` asserts the undefined away, which
// is exactly the bug), and the corpus e2e (`projection-join.ddd`) only exercises
// join targets that are present.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

// `Customer` is softDeletable, so the join target can genuinely vanish from the
// bulk load while the `Order` rows referencing it stay readable.  `signedUpAt`
// (datetime), `discount` (decimal) and `credit` (money) are joined too: each of
// their wire projections wraps the value in a CALL (the canonical-instant trim,
// `Number(...)`, `.toFixed(4, Decimal.ROUND_HALF_EVEN)`), and that wrap must sit INSIDE the guard — on a
// null receiver it would throw at exactly the point the guard exists to make
// safe.
const SRC = (platform: string) => `
  system JoinSys {
    subdomain Sales { context Orders has handlers {
      aggregate Customer is softDeletable has crud {
        name: string
        signedUpAt: datetime
        discount: decimal
        credit: money
      }
      aggregate Order has crud {
        code: string
        customerId: Customer id
      }
      projection OrderWithCustomer {
        orderId: Order id
        code: string
        customerName: string
        customerSignedUpAt: datetime
        customerDiscount: decimal
        customerCredit: money
        from Order as o
        join Customer as c on o.customerId
        select orderId = o.id,
               code = o.code,
               customerName = c.name,
               customerSignedUpAt = c.signedUpAt,
               customerDiscount = c.discount,
               customerCredit = c.credit
      }
    }}
    api OrdersApi has routes(of: Sales)
    storage pg { type: postgres }
    resource ordersState { for: Orders, kind: state, use: pg }
    deployable d {
      platform: ${platformSource(platform)}
      contexts: [Orders]
      resources: [ordersState]
      serves: OrdersApi
      port: 4000
    }
  }
`;

const cache = new Map<string, string>();
async function handler(platform: string): Promise<string> {
  let src = cache.get(platform);
  if (src === undefined) {
    const files = await generateSystemFiles(SRC(platform));
    const key = [...files.keys()].find((k) => k.endsWith("host/query-projections.wire.ts"));
    expect(key, "host/query-projections.wire.ts not emitted").toBeDefined();
    src = files.get(key!)!;
    cache.set(platform, src);
  }
  return src;
}

// The repository-sourced shape is adapter-NEUTRAL (both adapters synthesise the
// same projection find and both go through `findManyByIds`), so the guard has
// to hold on both — and asserting both is what proves the claim.
for (const [adapter, platform] of [
  ["drizzle", "node"],
  ["mikroorm", "node { persistence: mikroorm }"],
] as const) {
  describe(`query-projection join lookup is total — ${adapter}`, () => {
    it("keeps every wire wrap INSIDE the guarded branch", async () => {
      const src = await handler(platform);
      const guarded = [...src.matchAll(/(\w+) === undefined \? null : (.*?),\n/g)].map((m) => ({
        bind: m[1]!,
        arm: m[2]!,
      }));
      // name / signedUpAt / discount / credit.
      expect(guarded).toHaveLength(4);
      // Every present-branch reads through the bind, never the raw map.
      for (const g of guarded) {
        expect(g.arm).toContain(g.bind);
        expect(g.arm).not.toContain("customerById");
      }
      const armFor = (field: string): string =>
        guarded.find((g) => g.arm.includes(field))?.arm ?? "";
      // datetime → the canonical RS-4 trim; money → the fixed wire scale.
      // Both are CALLS on the joined value, so both would throw on `null`.
      expect(armFor("signedUpAt")).toContain('.toISOString().replace(/\\.000Z$/, "Z")');
      expect(armFor("credit")).toMatch(/^sentExact\(\w+\.credit, 19, 4, "credit"\)$/);
    });
  });
}

describe("a join-free query projection", () => {
  it("emits no joined argument and no guard", async () => {
    const files = await generateSystemFiles(
      SRC("node")
        .replace("join Customer as c on o.customerId\n", "")
        .replace(/,\n *customerName = c\.name[\s\S]*?customerCredit = c\.credit/, "")
        .replace(/ *customerName: string\n/, "")
        .replace(/ *customerSignedUpAt: datetime\n/, "")
        .replace(/ *customerDiscount: decimal\n/, "")
        .replace(/ *customerCredit: money\n/, ""),
    );
    const key = [...files.keys()].find((k) => k.endsWith("host/query-projections.wire.ts"));
    const src = files.get(key!)!;
    expect(src).toContain("export function orderWithCustomerWire(\n  r: ReadOnlyOrder,\n) {");
    expect(src).not.toMatch(/\bcustomer: Customer \| undefined/);
  });
});

// Wiring no fixture boots: a key masked from the caller must not be followed,
// or the chained row would tell them what the mask hides.
describe("a join chained off a masked key", () => {
  it("answers what it reads only to a caller who sees the key", async () => {
    const files = await generateSystemFiles(`
      system MaskedKeySys {
        user { id: guid  desk: string }
        auth { provider: keycloak  enforcement: opt }
        subdomain Sales { context Orders has handlers {
          aggregate Region has crud { title: string }
          aggregate Customer has crud {
            name: string
            region: Region id mask unless currentUser.desk == "north"
          }
          aggregate Order has crud { code: string  customerId: Customer id }
          projection OrderRegion {
            code: string
            regionTitle: string?
            from Order as o
            join Customer as c on o.customerId
            join Region as r on c.region
            select code = o.code, regionTitle = r.title
          }
        }}
        api OrdersApi has routes(of: Sales)
        storage pg { type: postgres }
        resource ordersState { for: Orders, kind: state, use: pg }
        deployable d {
          platform: node
          contexts: [Orders]
          resources: [ordersState]
          serves: OrdersApi
          port: 4000
          auth: required
        }
      }
    `);
    const src = files.get(
      [...files.keys()].find((k) => k.endsWith("host/query-projections.wire.ts"))!,
    )!;
    expect(src).toContain(
      "regionTitle: seesRegionTitle ? (region === undefined ? null : (region.title == null ? null : region.title)) : null",
    );
  });
});
