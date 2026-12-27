import { describe, expect, it } from "vitest";
import { scopeFn } from "../../_helpers/drizzle-scope.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { withPlurals } from "../../_helpers/plurals.js";

// ---------------------------------------------------------------------------
// DEBT-02 (slice 2) — capability `filter` on a `shape: embedded` aggregate
// (node / Hono+Drizzle).  An embedded aggregate keeps its root scalars as real
// columns (only containments fold into jsonb), so a capability filter on a root
// scalar AND-s into the SQL `where` of every root read — the same Drizzle
// machinery the relational repository uses, not the in-app path the document
// repository needs.
// ---------------------------------------------------------------------------

const SOURCE = `
system EmbFilter {
  subdomain Sales {
    context Shop has handlers {
      aggregate Wishlist is optimisticallyConcurrent {
        label: string
        archived: bool
        filter not this.archived
        contains items: WishItem[]
        operation archive() { archived := true }
        entity WishItem { sku: string }
      }
      criterion WishlistsByLabel(l: string) of Wishlist = label == l
      query GetWishlistByLabel { l: string }
      queryHandler GetWishlistByLabel(q: GetWishlistByLabel): Wishlist {
        if let x = Wishlist.find(WishlistsByLabel(q.l)) { return x } else { notFound "not_found" }
      }
    }
  }
  api ShopApi has routes(of: Sales)
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Wishlist: embedded } }
  deployable api { platform: node, contexts: [Shop], dataSources: [shopState], serves: ShopApi, port: 4000 }
}
`;

async function repo(src = SOURCE): Promise<string> {
  const files = await generateSystemFiles(withPlurals(src));
  const key = [...files.keys()].find((k) => /\/wishlist\.repository\.ts$/i.test(k))!;
  expect(key, "Wishlist embedded repository not emitted").toBeDefined();
  return files.get(key!)!;
}

describe("node embedded capability filter (DEBT-02 slice 2)", () => {
  it("the capability predicate lives once, in the aggregate's scope helper", async () => {
    const files = await generateSystemFiles(withPlurals(SOURCE));
    expect(scopeFn(files, "wishlistScope")).toContain("not(eq(schema.wishlists.archived, true))");
    expect(await repo()).not.toContain("archived, true");
  });

  it("ANDs the scope into findById's SQL where", async () => {
    expect(await repo()).toContain("where(and(eq(schema.wishlists.id, id), wishlistScope()))");
  });

  it("ANDs the scope into findManyByIds", async () => {
    expect(await repo()).toContain(
      "where(and(inArray(schema.wishlists.id, ids), wishlistScope()))",
    );
  });

  it("emits the scope alone on the synthesized findAll", async () => {
    expect(await repo()).toContain("where(wishlistScope())");
  });

  // An embedded criterion read (`find<C>`) is the relational SQL
  // query, so the scope ANDs into the criterion's predicate.
  it("ANDs the scope into a criterion read's own predicate", async () => {
    expect(await repo()).toMatch(
      /async findByLabel\(l: string[\s\S]*?where\(and\(wishlistsByLabelCriterion\(l\), wishlistScope\(\)\)\)/,
    );
  });

  it("leaves a filter-free embedded aggregate's reads byte-identical", async () => {
    const noFilter = SOURCE.replace("        filter not this.archived\n", "");
    const r = await repo(noFilter);
    expect(r).toContain("where(eq(schema.wishlists.id, id))");
    expect(r).not.toContain("archived, true");
  });
});

// ---------------------------------------------------------------------------
// DEBT-02 Slice A — a PRINCIPAL-referencing capability filter
// (`filter this.tenantId == currentUser.tenantId`) on a `shape: embedded`
// aggregate (node).  The embedded root scalars are real columns, so the
// principal predicate reuses the relational-principal path: every embedded
// root read AND-s `eq(schema.<agg>.tenantId, requireCurrentUser().tenantId)`,
// and the repository imports `requireCurrentUser` from `../platform/auth/middleware`.
// Previously gated by `loom.context-filter-no-principal`; the system needs a
// `user {}` block AND `auth: required`.
// ---------------------------------------------------------------------------

const PRINCIPAL_SOURCE = `
system EmbTenancy {
  user { id: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context Shop has handlers {
      aggregate Order is optimisticallyConcurrent {
        tenantId: string
        code: string
        filter this.tenantId == currentUser.tenantId
        contains items: Item[]
        entity Item { sku: string }
        operation addItem(sku: string) { items += Item { sku: sku } }
      }
      criterion OrdersByCode(code: string) of Order = this.code == code
      query GetOrderByCode { code: string }
      queryHandler GetOrderByCode(q: GetOrderByCode): Order {
        if let x = Order.find(OrdersByCode(q.code)) { return x } else { notFound "not_found" }
      }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg, shape: { Order: embedded } }
  deployable api { platform: node, contexts: [Shop], dataSources: [st], serves: A, auth: required, port: 4100 }
}
`;

async function principalRepo(): Promise<string> {
  const files = await generateSystemFiles(withPlurals(PRINCIPAL_SOURCE));
  const key = [...files.keys()].find((k) => /\/order\.repository\.ts$/i.test(k));
  expect(key, "Order embedded repository not emitted").toBeDefined();
  return files.get(key!)!;
}

describe("node embedded principal (tenancy) capability filter (DEBT-02 Slice A)", () => {
  it("the scope helper imports requireCurrentUser from the auth middleware; the repository does not", async () => {
    const files = await generateSystemFiles(withPlurals(PRINCIPAL_SOURCE));
    expect(nodeFile(files, "api/db/read-scopes.ts")).toContain(
      'import { requireCurrentUser } from "../platform/auth/middleware"',
    );
    expect(await principalRepo()).not.toContain("requireCurrentUser");
  });

  it("the principal predicate renders against the caller the read names, inside the helper", async () => {
    const files = await generateSystemFiles(withPlurals(PRINCIPAL_SOURCE));
    expect(scopeFn(files, "orderScope")).toContain(
      "eq(schema.orders.tenantId, whose(use).tenantId)",
    );
  });

  it("weaves the scope into the synthesized findAll", async () => {
    expect(await principalRepo()).toContain("where(orderScope({ by: this.#work.caller }))");
  });

  it("ANDs the scope into findById so a guessed cross-tenant id can't leak", async () => {
    expect(await principalRepo()).toContain(
      "where(and(eq(schema.orders.id, id), orderScope({ by: this.#work.caller })))",
    );
  });

  // An embedded criterion read (`find<C>`) is the relational SQL
  // query, so the scope ANDs into the criterion's predicate.
  it("ANDs the scope into a criterion read's own predicate", async () => {
    expect(await principalRepo()).toMatch(
      /async findByCode\(code: string[\s\S]*?where\(and\(ordersByCodeCriterion\(code\), orderScope\(\{ by: this\.#work\.caller \}\)\)\)/,
    );
  });
});
