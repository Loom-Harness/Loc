// .NET emission of the `ignoring` filter-bypass clause (named-filter-bypass.md
// §11) — the only honoring backend this slice.  A bypassed capability filter
// resolves to its EF named query filter and the read installs
// `.IgnoreQueryFilters(["<Name>"])` (or the parameterless overload for `*`) on
// the `_db.<Set>` IQueryable before `.Where(...)`.
//
// Covered: a widened single-row read (`if let o = Repo.find(C) ignoring …`,
// which derives its own repository method) and inline `Repo.findAll(...)` in a
// workflow body.  The EF filter name must match the
// `HasQueryFilter("<Name>", ...)` the entity configuration emits.
import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
  system S {
    capability softDeletable { isDeleted: bool  filter this.isDeleted == false }
    subdomain D { context C has handlers {
      criterion BigOrders() of Order = this.total > 0
      aggregate Order is softDeletable, optimisticallyConcurrent { total: int }
      criterion OrdersRecent of Order = this.total > 0
      criterion OrdersNormal of Order = this.total > 0
      workflow Sweep {
        create(x: int) {
          let xs = Order.all(BigOrders()) ignoring softDeletable
          let ys = Order.all(BigOrders()) ignoring *
          if let a = Order.find(BigOrders()) ignoring softDeletable { }
          if let b = Order.find(BigOrders()) ignoring * { }
          for o in xs { }
          for o in ys { }
        }
      }
    }}
    storage primary { type: postgres }
    storage pg { type: postgres }
    resource cState { for: C, kind: state, use: pg }
    deployable api { platform: dotnet  contexts: [C]  dataSources: [cState]  port: 3000   serves: none
}
  }
`;

let cache: Map<string, string> | undefined;
async function files(): Promise<Map<string, string>> {
  cache ??= await generateSystemFiles(withPlurals(SRC));
  return cache;
}

function get(map: Map<string, string>, suffix: string): string {
  const k = dotnetPaths(map, suffix)[0];
  expect(k, `${suffix} not emitted`).toBeDefined();
  return map.get(k!)!;
}

describe("dotnet ignoring filter-bypass emission", () => {
  it("emits the EF named filter the bypass resolves against", async () => {
    const cfg = get(
      await files(),
      "Infrastructure/Persistence/Configurations/OrderConfiguration.cs",
    );
    expect(cfg).toContain('builder.HasQueryFilter("IsDeletedFilter",');
  });

  it('find(C) `ignoring <Cap>` → IgnoreQueryFilters(["<Name>"]) before Where', async () => {
    const repo = get(await files(), "Infrastructure/Repositories/OrderRepository.cs");
    expect(repo).toContain(
      '_db.Orders.IgnoreQueryFilters(["IsDeletedFilter"]).Where(new BigOrdersCriterion().ToExpression()).OrderBy(x => x.Id).FirstOrDefaultAsync',
    );
  });

  it("find(C) `ignoring *` → parameterless IgnoreQueryFilters()", async () => {
    const repo = get(await files(), "Infrastructure/Repositories/OrderRepository.cs");
    expect(repo).toContain(
      "_db.Orders.IgnoreQueryFilters().Where(new BigOrdersCriterion().ToExpression()).OrderBy(x => x.Id).FirstOrDefaultAsync",
    );
  });

  it("inline `Repo.findAll(...) ignoring <Cap>` passes a DOMAIN FilterBypass (capability names), not EF filter names (audit S7)", async () => {
    const handler = get(await files(), "Application/Workflows/SweepHandler.cs");
    // The call site names the DOMAIN capability (`softDeletable`), NOT the EF
    // filter name (`IsDeletedFilter`) — the adapter owns that translation.
    expect(handler).toContain('bypass: FilterBypass.Bypass("softDeletable")');
    expect(handler).toContain("bypass: FilterBypass.BypassAll()");
    expect(handler).not.toContain("ignoreFilters");
    expect(handler).not.toContain("IsDeletedFilter");
  });

  it("the port's retrieval method takes a domain FilterBypass; the adapter translates it to EF filter names (audit S7)", async () => {
    const repo = get(await files(), "Infrastructure/Repositories/OrderRepository.cs");
    // Domain-termed port param — no EF `IgnoreQueryFilters` vocabulary in the
    // signature.
    expect(repo).toContain("FilterBypass bypass = default");
    expect(repo).not.toContain("bool ignoreAllFilters");
    expect(repo).not.toContain("string[]? ignoreFilters");
    // Adapter-side: `bypass.All` → IgnoreQueryFilters(); a named capability is
    // translated to its EF filter name via the generated (cap → filter) map.
    expect(repo).toContain("if (bypass.All) query = query.IgnoreQueryFilters();");
    expect(repo).toContain(
      'new (string Capability, string Filter)[] { ("softDeletable", "IsDeletedFilter") }',
    );
    expect(repo).toContain(
      ".Where(m => bypass.Capabilities.Contains(m.Capability)).Select(m => m.Filter).ToArray()",
    );
  });

  it("the interface port also takes the domain FilterBypass (no EF vocabulary)", async () => {
    const iface = get(await files(), "Domain/Orders/IOrderRepository.cs");
    expect(iface).toContain("FilterBypass bypass = default");
    expect(iface).not.toContain("ignoreFilters");
  });
});
