import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// DEBT-02 (slice 1) — capability `filter` on a `shape: document` aggregate
// (node / Hono+Drizzle).  A document aggregate stores every field in the `data`
// jsonb column, so the filter can't be a SQL column predicate — it's applied
// in-app over the rehydrated aggregate (the read already deserialises every
// row).  The capability narrows the visible set on every read: findById (→
// not-found when hidden), findManyByIds, the synthesized findAll, and each
// criterion read (capability narrows BEFORE the criterion's own predicate).
// ---------------------------------------------------------------------------

const SOURCE = `
system DocFilter {
  subdomain Sales {
    context Shop has handlers {
      aggregate Cart is optimisticallyConcurrent {
        label: string
        isDeleted: bool
        filter not this.isDeleted
        operation softDelete() { isDeleted := true }
      }
      criterion CartsByLabel(l: string) of Cart = label == l
    }
  }
  api ShopApi has routes(of: Sales)
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: node, contexts: [Shop], dataSources: [shopState], serves: ShopApi, port: 4000 }
}
`;

async function repo(): Promise<string> {
  const files = await generateSystemFiles(SOURCE);
  const key = [...files.keys()].find((k) => /shop\/cart\.repository\.ts$/.test(k))!;
  expect(key, "Cart document repository not emitted").toBeDefined();
  return files.get(key!)!;
}

describe("node document capability filter (DEBT-02 slice 1)", () => {
  it("filters findManyByIds by the capability predicate", async () => {
    expect(await repo()).toContain(
      "rows.map((row) => cartFromDoc(this.#work, row.data as CartDoc, row.rowVersion)).filter((x) => (!x.isDeleted));",
    );
  });

  it("leaves a filter-free document aggregate's findById byte-identical", async () => {
    const noFilter = SOURCE.replace("        filter not this.isDeleted\n", "");
    const files = await generateSystemFiles(noFilter);
    const key = [...files.keys()].find((k) => /shop\/cart\.repository\.ts$/.test(k))!;
    const r = files.get(key!)!;
    expect(r).toContain("return cartFromDoc(this.#work, row.data as CartDoc, row.rowVersion);");
    expect(r).not.toContain("const rec =");
  });
});

// ---------------------------------------------------------------------------
// DEBT-02 Slice B — a PRINCIPAL-referencing capability filter
// (`filter this.tenantId == currentUser.tenantId`) on a `shape: document`
// node aggregate.  The principal can't be a static predicate, so each in-app
// document read binds `const currentUser = userOf(this.#work.caller);` (fail-closed
// — throws when unauthenticated) and AND-s the principal predicate over the
// rehydrated aggregate.  Requires `auth: required` + a system `user {}` block.
// ---------------------------------------------------------------------------

const PRINCIPAL_SOURCE = `
system DocTenancy {
  user { id: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    context Shop has handlers {
      aggregate Order is optimisticallyConcurrent {
        tenantId: string
        code: string
        filter this.tenantId == currentUser.tenantId
        operation rename(code: string) { code := code }
      }
      criterion OrdersByCode(c: string) of Order = code == c
      query GetOrderByCode { c: string }
      queryHandler GetOrderByCode(q: GetOrderByCode): Order {
        if let x = Order.find(OrdersByCode(q.c)) { return x } else { notFound "not_found" }
      }
    }
  }
  api ShopApi has routes(of: Sales)
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Order: document } }
  deployable api { platform: node, contexts: [Shop], dataSources: [shopState], serves: ShopApi, auth: required, port: 4000 }
}
`;

async function principalRepo(): Promise<string> {
  const files = await generateSystemFiles(PRINCIPAL_SOURCE);
  const key = [...files.keys()].find((k) => /shop\/order\.repository\.ts$/.test(k))!;
  expect(key, "Order document repository not emitted").toBeDefined();
  return files.get(key!)!;
}

describe("node document principal capability filter (DEBT-02 Slice B)", () => {
  it("reads the user off its own caller, never the ambient one", async () => {
    const r = await principalRepo();
    expect(r).toMatch(/\buserOf\b[^}]*\} from "\.\.\/platform\/auth\/callers";/);
    expect(r).not.toContain("requireCurrentUser");
  });

  it("binds the fail-closed principal in findById and gates the rehydrated aggregate", async () => {
    const r = await principalRepo();
    expect(r).toContain("const currentUser = userOf(this.#work.caller);");
    expect(r).toContain(
      "const rec = orderFromDoc(this.#work, row.data as OrderDoc, row.rowVersion);",
    );
    expect(r).toContain("if (!((rec.tenantId === currentUser.tenantId))) return null;");
  });

  it("binds the principal in findManyByIds and AND-s the in-app predicate", async () => {
    expect(await principalRepo()).toContain(
      "rows.map((row) => orderFromDoc(this.#work, row.data as OrderDoc, row.rowVersion)).filter((x) => (x.tenantId === currentUser.tenantId));",
    );
  });

  it("narrows the synthesized findAll by the principal predicate", async () => {
    const r = await principalRepo();
    expect(r).toContain(
      "const all = rows.map((row) => orderFromDoc(this.#work, row.data as OrderDoc, row.rowVersion));",
    );
    expect(r).toContain("all.filter((x) => (x.tenantId === currentUser.tenantId))");
  });

  // A document criterion read (`find<C>`) filters in-app: the
  // principal capability first, then the criterion's own predicate.
  it("applies the principal capability BEFORE a criterion read's own predicate", async () => {
    const r = await principalRepo();
    const start = r.indexOf("async findOrdersByCode(");
    expect(start).toBeGreaterThanOrEqual(0);
    const body = r.slice(start, r.indexOf("\n  async ", start + 1));
    expect(body).toContain("const currentUser = userOf(this.#work.caller);");
    expect(body).toMatch(/x\.tenantId === currentUser\.tenantId[\s\S]*x\.code === c/);
  });
});
