// `persistence: dapper` honours the `ignoring` filter-bypass clause
// (named-filter-bypass.md §11) — the Dapper twin of `filter-bypass.test.ts`
// (which covers the EF adapter's `.IgnoreQueryFilters(…)`).
//
// Dapper has no EF `HasQueryFilter`, so there is nothing to "ignore": the
// capability predicate is SPLICED into every SELECT's WHERE by the emitter, and
// the bypass is therefore expressed by OMITTING that conjunct from the
// generated SQL.  Before this gate the emitter had zero `bypass` references —
// `ignoring softDeletable` on a `persistence: dapper` deployable compiled
// green and still filtered the rows out, which is the silent shape of the bug
// (`bypassSupported` passes the whole `dotnet` family on the strength of the
// EF adapter alone).
//
// Two paths, because the bypass arrives differently:
//   - a single-row `if let o = Repo.find(C) ignoring <Cap>` derives its own
//     repository method per stance (`FindFirst<C>Ignoring<Cap>`), so the
//     bypass is STATIC → the predicate is simply never emitted into its SQL;
//   - a retrieval `Run<Name>Async` takes a RUNTIME `FilterBypass bypass` port
//     param (bound by a workflow's inline `Repo.run(...) ignoring …`), so the
//     SQL is composed per call from the capability predicates the caller did
//     not name.

import { describe, expect, it } from "vitest";
import { dapperScopeClass, inlineDapperScope } from "../../_helpers/dapper-scope.js";
import { dotnetFile, dotnetPaths } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SRC = `
  system S {
    capability softDeletable { isDeleted: bool  filter this.isDeleted == false }
    capability tenantScoped { tenantKey: string  filter this.tenantKey == "acme" }
    subdomain D { context C {
      criterion BigOrders() of Order = this.total > 0
      aggregate Order with softDeletable, tenantScoped { total: int }
      repository OrderRepo for Order
      criterion OrdersRecent of Order = this.total > 0
      criterion OrdersNormal of Order = this.total > 0
      workflow Sweep {
        create(x: int) {
          let xs = OrderRepo.all(BigOrders()) ignoring softDeletable
          for o in xs { }
          if let r = OrderRepo.find(OrdersRecent()) ignoring softDeletable { }
          if let n = OrderRepo.find(OrdersNormal()) { }
          if let a = OrderRepo.find(BigOrders()) ignoring * { }
        }
      }
    }}
    storage primary { type: postgres }
    resource cState { for: C, kind: state, use: primary }
    deployable api { platform: dotnet { persistence: dapper }  contexts: [C]  dataSources: [cState]  port: 3000 }
  }
`;

let cache: Map<string, string> | undefined;
async function rawRepo(): Promise<string> {
  cache ??= await generateSystemFiles(SRC);
  const text = dotnetFile(cache, "Infrastructure/Repositories/OrderRepository.cs");
  expect(text, "OrderRepository.cs not emitted").toBeDefined();
  return text!;
}
/** The repository with each statement's `OrderScope.<member>` reference resolved
 *  to the SQL it holds — the SQL the statement runs. */
async function repo(): Promise<string> {
  return inlineDapperScope(await rawRepo());
}

/** The body of one emitted repository method, so an assertion about `recent()`
 *  can't be satisfied by SQL belonging to `normal()`. */
function method(src: string, signatureFragment: string): string {
  const start = src.indexOf(signatureFragment);
  expect(start, `method ${signatureFragment} not emitted`).toBeGreaterThan(-1);
  const end = src.indexOf("\n    public ", start + 1);
  return src.slice(start, end === -1 ? undefined : end);
}

describe("dapper ignoring filter-bypass emission", () => {
  it("a find(C) with no `ignoring` still carries every capability predicate", async () => {
    // The plain read rides the criterion's runtime-bypass retrieval with the
    // default (empty) bypass, so every guarded conjunct applies.
    const normal = method(
      inlineDapperScope(await rawRepo(), { runtime: true }),
      "public async Task<IReadOnlyList<Order>> RunFindAllByOrdersNormalAsync(",
    );
    expect(normal).toContain("(is_deleted = FALSE)");
    expect(normal).toContain("(tenant_key = 'acme')");
  });

  it("`find(C) … ignoring <Cap>` OMITS that capability's predicate, keeping the others", async () => {
    const recent = method(
      await repo(),
      "public async Task<Order?> FindFirstOrdersRecentIgnoringSoftDeletable(",
    );
    // The whole point: the bypassed capability's conjunct is gone from the SQL.
    expect(recent).not.toContain("is_deleted = FALSE");
    // …and the capability that was NOT named still scopes the read.
    expect(recent).toContain("(tenant_key = 'acme')");
    expect(recent).toContain("(total > 0)");
  });

  it("`find(C) … ignoring *` drops every capability predicate", async () => {
    const all = method(await repo(), "public async Task<Order?> FindFirstBigOrdersIgnoringAll(");
    expect(all).not.toContain("is_deleted = FALSE");
    expect(all).not.toContain("tenant_key = 'acme'");
    expect(all).toContain("FROM orders");
    // Only the criterion's own predicate is left — it is the query.
    expect(all).toContain("WHERE (total > 0) ORDER BY id ASC LIMIT 1");
  });

  it("a retrieval composes its WHERE from the runtime FilterBypass (capability names, not EF filter names)", async () => {
    const run = method(
      await repo(),
      "public async Task<IReadOnlyList<Order>> RunFindAllByBigOrdersIgnoringSoftDeletableAsync(",
    );
    // The retrieval composes its tail from the aggregate's scope helper and the
    // runtime bypass — it spells no capability predicate itself.
    expect(run).toContain("OrderScope.Runtime(bypass)");
    expect(run).not.toContain("is_deleted = FALSE");
    // The retrieval's own predicate is NOT bypassable — it is the query.
    expect(run).toContain("WHERE (total > 0)");
    // Each spliced capability predicate is guarded by the DOMAIN capability
    // name the `ignoring` clause spells — the adapter owns the mapping, the
    // port stays ORM-neutral (audit S7).
    const scope = dapperScopeClass(await rawRepo());
    expect(scope).toContain('bypass.Capabilities?.Contains("softDeletable") != true');
    expect(scope).toContain('bypass.Capabilities?.Contains("tenantScoped") != true');
    expect(scope).toContain("!bypass.All");
    // Composed, not baked: the predicates join the SQL only when kept.
    expect(scope).toContain('string.Join(" AND ", parts)');
  });

  it("the inline workflow read still passes a DOMAIN FilterBypass to the Dapper repository", async () => {
    const files = await generateSystemFiles(SRC);
    const key = dotnetPaths(files, "Application/Workflows/SweepHandler.cs")[0];
    expect(key, "SweepHandler.cs not emitted").toBeDefined();
    expect(files.get(key!)).toContain('bypass: FilterBypass.Bypass("softDeletable")');
  });
});
