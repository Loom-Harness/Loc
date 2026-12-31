// Gate for docs/target-language.md section 8: a level rule on an aggregate with
// no tenant.  Its floor is every row, so the caller's reach is a filter of its
// own, which no `ignoring` drops.  What each caller then reads is asserted by the
// `test e2e` of `row-rules-without-tenant`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { rowScopeRestrictions, rowScopeWriteGuard } from "../../src/ir/plan/row-scope.js";
import type { AggregateIR } from "../../src/ir/types/loom-ir.js";
import { loweredAggregate } from "../../src/ir/types/lowered.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const shop = (policy: string, opts: { tenancy?: boolean } = {}): string => `
  system Shop {
    roles { buyer  admin }
    user { id: string  tenantId: Org id  role: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain S {
      ${opts.tenancy ? "tenancy using Org" : ""}
      context C has handlers {
        aggregate Order is attributed { note: string }
        aggregate Plan { tier: string }
        aggregate Org { name: string }
        policy { ${policy} }
      }
    }
    api ShopApi has routes(of: S)
    storage pg { type: postgres }
    resource shopState { for: C, kind: state, use: pg }
    deployable api {
      platform: node
      contexts: [C]
      resources: [shopState]
      serves: ShopApi
      port: 3001
      auth: required
      ${opts.tenancy ? "tenant: user.tenantId" : ""}
    }
  }
`;

async function order(policy: string): Promise<{ order: AggregateIR; pool: AggregateIR[] }> {
  const model = await buildLoomModel(shop(policy));
  const pool = model.systems[0]!.subdomains[0]!.contexts[0]!.aggregates;
  return { order: pool.find((a) => a.name === "Order")!, pool };
}

async function codes(source: string): Promise<(string | undefined)[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code);
}

describe("a level rule on an aggregate with no tenant", () => {
  it("may ask for a row of another aggregate, with a tenancy or without", async () => {
    const rule = "exists Plan as p where p.tier == o.note";
    for (const access of ["", "write "])
      for (const tenancy of [false, true])
        expect(
          await codes(shop(`allow ${access}local on Order as o where ${rule}`, { tenancy })),
          `${access}${tenancy}`,
        ).not.toContain("loom.exists-outside-query");
  });

  it("adds the reach as a filter no `ignoring` drops", async () => {
    const { order: o, pool } = await order("allow own on Order when currentUser.role == buyer");
    expect(loweredAggregate(o).contextFilters).toHaveLength(1);
    expect(loweredAggregate(o).contextFilterOrigins).toEqual([undefined]);
    for (const ignoring of [undefined, { bypassAll: true }, { bypassCaps: ["tenantOwned"] }]) {
      const scope = rowScopeRestrictions(o, pool, { ignoring, split: true });
      expect(scope.restrictions.map((r) => r.kind)).toEqual(["filter"]);
      expect(scope.dropped).toEqual([]);
    }
  });

  it("scopes a write by the write rules, and by the read rules alone without one", async () => {
    const read = "allow local on Order when currentUser.role == admin";
    expect(rowScopeWriteGuard((await order(read)).order)).toBeUndefined();
    const { order: o } = await order(
      `${read} allow write own on Order when currentUser.role == buyer`,
    );
    expect(rowScopeWriteGuard(o)?.usesPrincipal).toBe(true);
  });

  it("changes nothing for an unconditional `local`, which is already every row", async () => {
    const { order: o } = await order("allow local on Order allow write local on Order");
    expect(loweredAggregate(o).contextFilters).toEqual([]);
    expect(loweredAggregate(o).writeScopeFilter).toBeUndefined();
  });

  it("composes once, however often the model is enriched", async () => {
    const { model } = await parseString(shop("allow own on Order when currentUser.role == buyer"), {
      validate: false,
    });
    const once = enrichLoomModel(lowerModel(model));
    const twice = enrichLoomModel(once as never);
    const filters = (m: typeof once) =>
      m.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.map(
        (a) => loweredAggregate(a).contextFilters.length,
      );
    expect(filters(twice)).toEqual(filters(once));
  });

  it("still refuses `own` where no creator is recorded", async () => {
    expect(await codes(shop("allow own on Plan when currentUser.role == buyer"))).toContain(
      "loom.policy-own-no-creator",
    );
  });

  it("reads the token only on shared data beside a tenancy: a role is a tenant's", async () => {
    const rule = "allow own on Order when currentUser.role == buyer";
    expect(await codes(shop(rule, { tenancy: true }))).toContain("loom.tenancy-tenantless-gate");
    expect(await codes(shop("allow own on Order", { tenancy: true }))).not.toContain(
      "loom.tenancy-tenantless-gate",
    );
  });
});
