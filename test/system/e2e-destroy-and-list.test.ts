// The request each `test e2e` call sends, against the routes the api writes.
//
// The delete and the list read have the two shapes that differ from every other
// operation's: `DELETE /api/<aggs>/{id}`, and `GET` on the bare collection.
// These tests read both off the api's own routes rather than off a hand-written
// string, so a route that moves fails here.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";

const SYS = `
  system Shop {
    subdomain Sales {
      context Orders has handlers, getHandler(of: ByStatus) {
        aggregate Order is optimisticallyConcurrent, has crud {
          code: string
          status: string
        }
        criterion ByStatus(status: string) of Order = this.status == status
      }
    }
    api OrdersApi has routes(of: Sales), getRoute(of: ByStatus)
    storage pg { type: postgres }
    resource s { for: Orders, kind: state, use: pg }
    deployable d {
      platform: node
      contexts: [Orders]
      dataSources: [s]
      serves: OrdersApi
      port: 4000
    }
    test e2e "list, delete, list again" against d {
      let a = OrdersApi.createOrder(code: "A", status: "Open")
      OrdersApi.createOrder(code: "B", status: "Open")
      let both = OrdersApi.listOrders()
      expect(both.items.length).toBe(2)
      OrdersApi.destroyOrder(id: a.id)
      expect(OrdersApi.getOrderById(id: a.id)).toThrow(404)
      let left = OrdersApi.listOrders()
      expect(left.items.length).toBe(1)
      let open = OrdersApi.getOrderByStatus(status: "Open")
      expect(open.code).toBe("B")
    }
  }

language Domain { term Order { plural: Orders } }
`;

const e2eOf = async (src: string): Promise<string> =>
  (await generateSystemFiles(src)).get("e2e/Shop.e2e.test.ts")!;

/** `(method, path)` of every api call the emitted suite makes, with template
 *  substitutions collapsed back to `{id}` so the pairs compare to
 *  the written routes directly. */
function emittedRoutes(e2e: string): Set<string> {
  const METHOD: Record<string, string> = {
    post: "post",
    get: "get",
    getQuery: "get",
    remove: "delete",
  };
  const out = new Set<string>();
  // `getQuery` BEFORE `get` — the alternation is ordered, and only a call site
  // is matched (the helper DEFINITIONS take `(url: string`, not a template).
  for (const m of e2e.matchAll(/(post|getQuery|get|remove)\(`([^`]*)`/g)) {
    const path = m[2]!.replace(/^\$\{base\}/, "").replace(/\$\{[^}]*\}/g, "{id}");
    out.add(`${METHOD[m[1]!]} ${path}`);
  }
  return out;
}

/** `(method, path)` of every route the model's apis write. */
async function writtenRoutes(src: string): Promise<Set<string>> {
  const { model } = await parseString(src, { validate: false });
  const enriched = enrichLoomModel(lowerModel(model));
  return new Set(
    enriched.systems
      .flatMap((sys) => sys.apis)
      .flatMap((api) => api.routes)
      .map((r) => `${r.method.toLowerCase()} /api${r.path}`),
  );
}

describe("e2e `destroy` — the canonical DELETE route", () => {
  it("renders DELETE /api/<aggs>/{id}, not POST /{id}/destroy", async () => {
    const e2e = await e2eOf(SYS);
    expect(e2e).toContain("await remove(`${base}/api/orders/${a.id}`)");
    expect(e2e).not.toContain("/destroy");
  });

  it("emits a `remove` helper that pins the declared 204-empty success", async () => {
    const e2e = await e2eOf(SYS);
    expect(e2e).toContain("async function remove(");
    expect(e2e).toContain('method: "DELETE"');
    // Not just `r.ok`: the declared contract is 204 with an empty body on all
    // five backends, and a 200-with-body would satisfy `r.ok` (the #2342 class).
    expect(e2e).toContain('if (response.status !== 204 || text !== "")');
  });

  it("emits `remove` ONLY when a suite deletes", async () => {
    const withoutDelete = SYS.replace("      OrdersApi.destroyOrder(id: a.id)\n", "");
    const e2e = await e2eOf(withoutDelete);
    expect(e2e).not.toContain("remove");
  });

  it("the emitted DELETE is a route the api writes", async () => {
    expect(await writtenRoutes(SYS)).toContain("delete /api/orders/{id}");
    expect(emittedRoutes(await e2eOf(SYS))).toContain("delete /api/orders/{id}");
  });

  it("an aggregate with only a NAMED destroy has no DELETE route, and no operation for it", async () => {
    // `destroy archive { }` is a domain command, so no DELETE is routed for it
    // and the call that would send one is refused.
    const named = `
      system Shop {
        subdomain Sales {
          context Orders has handlers {
            aggregate Order is optimisticallyConcurrent {
              code: string
              create(code: string) { code := code }
              destroy archive { }
            }
          }
        }
        api OrdersApi has routes(of: Sales)
        storage pg { type: postgres }
        resource s { for: Orders, kind: state, use: pg }
        deployable d { platform: node contexts: [Orders] dataSources: [s] port: 4000   serves: OrdersApi
}
        test e2e "delete it" against d {
          let a = OrdersApi.createOrder(code: "A")
          OrdersApi.destroyOrder(id: a.id)
        }
      }
    
language Domain { term Order { plural: Orders } }
`;
    expect([...(await writtenRoutes(named))].filter((r) => r.startsWith("delete "))).toEqual([]);
    const { model } = await parseString(named, { validate: false });
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model)));
    expect(diags.filter((d) => d.code?.startsWith("loom.e2e-")).map((d) => d.code)).toEqual([
      "loom.e2e-unknown-operation",
    ]);
  });

  it("validation accepts the delete of an aggregate that HAS a canonical destroy", async () => {
    const { model } = await parseString(SYS, { validate: false });
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model)));
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });
});

describe("e2e `all` — the auto-findAll at the bare collection root", () => {
  it("renders GET /api/<aggs>, never GET /api/<aggs>/all", async () => {
    const e2e = await e2eOf(SYS);
    expect(e2e).toContain("await get(`${base}/api/orders`)");
    expect(e2e).not.toContain("/api/orders/all");
  });

  it("still renders a named single-row read (`getHandler`) under its own path segment", async () => {
    const e2e = await e2eOf(SYS);
    expect(e2e).toContain('await getQuery(`${base}/api/orders/by_status`, { status: "Open" })');
  });

  it("sends the paging controls as the query string, under their wire names", async () => {
    const paged = SYS.replace(
      "OrdersApi.listOrders()\n",
      'OrdersApi.listOrders(page: 1, pageSize: 25, sortKey: "code")\n',
    );
    const e2e = await e2eOf(paged);
    expect(e2e).toContain(
      'await getQuery(`${base}/api/orders`, { page: 1, pageSize: 25, sort: "code" })',
    );
  });

  it("the emitted root GET is a route the api writes", async () => {
    expect(await writtenRoutes(SYS)).toContain("get /api/orders");
    expect(emittedRoutes(await e2eOf(SYS))).toContain("get /api/orders");
  });

  it("every route the suite calls is one the api writes", async () => {
    const written = await writtenRoutes(SYS);
    const unmounted = [...emittedRoutes(await e2eOf(SYS))].filter((r) => !written.has(r));
    expect(unmounted, `e2e calls that address no mounted route: ${unmounted.join(", ")}`).toEqual(
      [],
    );
  });
});
