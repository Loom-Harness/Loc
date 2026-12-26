// Gate for D-TENANCY-FLAT (docs/decisions).
// `policy { allow [write] local on <Aggregate> }` — the flat ladder
// (D-TENANCY-FLAT).  `local`, the tenant floor, is the only level: a rule only
// names an aggregate for the phase-⑦ target checks, and enrichment leaves the
// `tenantOwned` floor exactly as the capability contributed it.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { loweredAggregate } from "../../src/ir/types/lowered.js";
import type { LoomDiagnostic } from "../../src/ir/validate/validate.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const shop = (opts: { policy: string; extra?: string }): string => `
  system Shop {
    user { id: guid  tenantId: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain S {
      tenancy using Org
      context C has handlers {
        aggregate Invoice is tenantOwned { amount: int }
        aggregate Order is tenantOwned { total: int }
        ${opts.extra ?? ""}
        aggregate Org {
          name: string
        }
        policy Reach {
          ${opts.policy}
        }
      }
    }
    api ShopApi has routes(of: S)
    storage primarySql { type: postgres }
    resource shopState { for: C, kind: state, use: primarySql }
    deployable api {
      platform: node
      contexts: [C]
      dataSources: [shopState]
      serves: ShopApi
      port: 3001
      auth: required
      tenant: user.tenantId
    }
  }
`;

const POLICY_CODES = new Set([
  "loom.policy-unknown-aggregate",
  "loom.policy-target-not-tenant-owned",
  "loom.policy-duplicate-target",
]);

async function policyDiags(source: string): Promise<LoomDiagnostic[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.code !== undefined && POLICY_CODES.has(d.code),
  );
}

describe("policy levels — lowering", () => {
  it("lowers `allow [write] local on <Agg>` onto the read and write rule lists", async () => {
    const model = await buildLoomModel(
      shop({ policy: "allow local on Invoice\nallow write local on Order" }),
    );
    const ctx = model.systems[0]!.subdomains[0]!.contexts[0]!;
    expect(ctx.policyReadLevels).toEqual([
      { aggregate: "Invoice", level: "local", source: "allow local on Invoice" },
    ]);
    expect(ctx.policyWriteLevels).toEqual([
      { aggregate: "Order", level: "local", source: "allow write local on Order" },
    ]);
  });

  it("a context with no policy carries no rule lists", async () => {
    const model = await buildLoomModel(shop({ policy: "" }));
    const ctx = model.systems[0]!.subdomains[0]!.contexts[0]!;
    expect(ctx.policyReadLevels).toEqual([]);
    expect(ctx.policyWriteLevels).toEqual([]);
  });

  it("`local` leaves the tenantOwned floor and the write seam untouched", async () => {
    const plain = await buildLoomModel(shop({ policy: "" }));
    const ruled = await buildLoomModel(
      shop({ policy: "allow local on Invoice\nallow write local on Invoice" }),
    );
    const inv = (m: typeof plain) =>
      m.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find((a) => a.name === "Invoice")!;
    expect(loweredAggregate(inv(ruled)).contextFilters).toEqual(
      loweredAggregate(inv(plain)).contextFilters,
    );
    expect(loweredAggregate(inv(ruled)).writeScopeFilter).toBeUndefined();
  });
});

describe("policy levels — target validation (fail closed)", () => {
  it("valid `local` rules produce no policy diagnostics", async () => {
    expect(
      await policyDiags(shop({ policy: "allow local on Invoice\nallow write local on Order" })),
    ).toEqual([]);
  });

  it("unknown aggregate → loom.policy-unknown-aggregate", async () => {
    const diags = await policyDiags(shop({ policy: "allow local on Ghost" }));
    expect(diags.map((d) => d.code)).toContain("loom.policy-unknown-aggregate");
  });

  it("the tenant registry → loom.policy-target-not-tenant-owned", async () => {
    const diags = await policyDiags(shop({ policy: "allow write local on Org" }));
    expect(diags.map((d) => d.code)).toContain("loom.policy-target-not-tenant-owned");
  });

  it("duplicate target → loom.policy-duplicate-target", async () => {
    const diags = await policyDiags(
      shop({ policy: "allow local on Invoice\nallow local on Invoice" }),
    );
    expect(diags.map((d) => d.code)).toContain("loom.policy-duplicate-target");
  });
});
