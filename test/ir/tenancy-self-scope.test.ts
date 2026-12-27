// Derived registry self-scope filter (multi-tenancy Phase 1b, capstone
// decision 4 — https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/multi-tenancy-design-note.md): under
// `tenancy using <Registry>` with `tenant: user.<claim>`, enrichment appends
// `this.id == currentUser.<claim>` to the registry's `contextFilters`
// (origin `TENANCY_SELF_SCOPE_ORIGIN`), DERIVED from the declaration, never written by the author.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { AggregateIR, ExprIR, LoomModel } from "../../src/ir/types/loom-ir.js";
import { loweredAggregate } from "../../src/ir/types/lowered.js";
import {
  guidFromStringSelfScope,
  guidFromStringTenancyClaim,
  TENANCY_SELF_SCOPE_ORIGIN,
} from "../../src/ir/util/tenant-stance.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { viewForEmission } from "../../src/system/deployable-view.js";
import { buildLoomModel, reEnrich } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

/** The own-tenant comparison of a registry slot: on a live host the slot is
 *  `<own> || <system read>` (#7368 Q14), on a frozen one the comparison alone. */
function ownOf(pred: ExprIR): ExprIR {
  return pred.kind === "binary" && pred.op === "||" ? pred.left : pred;
}

function findAgg(ir: LoomModel, name: string): AggregateIR {
  for (const s of ir.systems) {
    for (const m of s.subdomains) {
      for (const c of m.contexts) {
        for (const a of c.aggregates) if (a.name === name) return a;
      }
    }
  }
  throw new Error(`aggregate ${name} not found in IR`);
}

const TENANCY_SRC = `
  system Billder {
    user { id: guid  tenantId: Organization id }
    auth { provider: keycloak  enforcement: opt }
    subdomain Billing {
      tenancy using Organization
      context Invoicing has handlers {
        aggregate Invoice is tenantOwned, optimisticallyConcurrent { number: string }
        aggregate Plan is optimisticallyConcurrent { code: string }
      }
      context Accounts has handlers {
        aggregate Organization is optimisticallyConcurrent { name: string }
      }
    }
    deployable api { platform: node contexts: [Invoicing, Accounts] port: 3000 auth: required tenant: user.tenantId serves: none }
  }
`;

describe("registry self-scope filter (enrichment derivation)", () => {
  it("synthesizes `this.id == currentUser.<claim>` on the registry, fully resolved", async () => {
    const ir = await buildLoomModel(TENANCY_SRC);
    const org = findAgg(ir, "Organization");
    expect(loweredAggregate(org).contextFilters).toHaveLength(1);
    expect(loweredAggregate(org).contextFilterOrigins).toEqual([TENANCY_SELF_SCOPE_ORIGIN]);
    expect(loweredAggregate(org).contextFilterRefs).toEqual([undefined]);
    const pred = ownOf(loweredAggregate(org).contextFilters![0]!);
    // The exact resolved shape every backend's principal-filter path consumes.
    expect(pred).toMatchObject({
      kind: "binary",
      op: "==",
      left: {
        kind: "member",
        receiver: { kind: "this" },
        member: "id",
        receiverType: { kind: "entity", name: "Organization", declKind: "aggregate" },
        memberType: { kind: "id", targetName: "Organization" },
      },
      right: {
        kind: "member",
        receiver: { kind: "ref", name: "currentUser", refKind: "current-user" },
        member: "tenantId",
        memberType: { kind: "id", targetName: "Organization" },
      },
      resultType: { kind: "primitive", name: "bool" },
    });
  });

  it("derives nothing on tenantOwned / crossTenant aggregates beyond their own filters", async () => {
    const ir = await buildLoomModel(TENANCY_SRC);
    const invoice = findAgg(ir, "Invoice");
    // tenantOwned's own capability filter only — no self-scope entry.
    expect(loweredAggregate(invoice).contextFilterOrigins).toEqual(["tenantOwned"]);
    const plan = findAgg(ir, "Plan");
    expect(loweredAggregate(plan).contextFilters).toEqual([]);
  });

  it("derives nothing without a tenancy (same-named aggregate)", async () => {
    const ir = await buildLoomModel(`
      system Plain {
        user { id: guid  tenantId: Organization id }
        subdomain Core {
          context Accounts {
            aggregate Organization is optimisticallyConcurrent { name: string }
          }
        }
      }
    `);
    expect(loweredAggregate(findAgg(ir, "Organization")).contextFilters).toEqual([]);
  });

  it("keeps a hand-written registry filter and appends the derived one after it", async () => {
    const ir = await buildLoomModel(`
      system Billder {
        user { id: guid  tenantId: Organization id }
        auth { provider: keycloak  enforcement: opt }
        subdomain Billing {
          tenancy using Organization
          context Accounts has handlers {
            aggregate Organization is optimisticallyConcurrent {
              name: string
              active: bool
              filter this.active
            }
          }
        }
        deployable api { platform: node contexts: [Accounts] port: 3000 auth: required tenant: user.tenantId serves: none }
      }
    `);
    const org = findAgg(ir, "Organization");
    expect(loweredAggregate(org).contextFilters).toHaveLength(2);
    expect(loweredAggregate(org).contextFilterOrigins).toEqual([
      undefined,
      TENANCY_SELF_SCOPE_ORIGIN,
    ]);
    expect(loweredAggregate(org).contextFilterRefs).toHaveLength(2);
  });

  it("is idempotent — a second enrichment pass appends nothing", async () => {
    const { model } = await parseString(TENANCY_SRC, { validate: false });
    const once = enrichLoomModel(lowerModel(model));
    const twice = reEnrich(once);
    expect(loweredAggregate(findAgg(twice, "Organization")).contextFilters).toHaveLength(1);
    expect(twice).toEqual(once);
  });

  it("derives nothing on a claim-type mismatch (the validator owns the rejection)", async () => {
    const { model } = await parseString(
      TENANCY_SRC.replace("tenantId: Organization id", "tenantId: string"),
      {
        validate: false,
      },
    );
    const ir = enrichLoomModel(lowerModel(model));
    expect(loweredAggregate(findAgg(ir, "Organization")).contextFilters).toEqual([]);
    const diags = validateLoomModel(ir);
    expect(diags.some((d) => d.code === "loom.tenancy-claim-type-mismatch")).toBe(true);
  });

  it("reads an optional claim of the registry's id", async () => {
    const ir = await buildLoomModel(
      TENANCY_SRC.replace("tenantId: Organization id", "tenantId: Organization id?"),
    );
    expect(ownOf(loweredAggregate(findAgg(ir, "Organization")).contextFilters![0]!)).toMatchObject({
      right: { memberType: { kind: "optional", inner: { targetName: "Organization" } } },
    });
  });

  it("lets the system principal with no tenant read every row, on a live host only", async () => {
    const live = loweredAggregate(findAgg(await buildLoomModel(TENANCY_SRC), "Organization"))
      .contextFilters![0]!;
    expect(live).toMatchObject({
      kind: "binary",
      op: "||",
      right: {
        kind: "binary",
        op: "&&",
        left: { left: { member: "isSystem" } },
        right: { left: { member: "tenantId" }, right: { kind: "literal", lit: "null" } },
      },
    });
    const frozen = loweredAggregate(
      findAgg(
        await buildLoomModel(TENANCY_SRC.replace("platform: node", "platform: dotnet")),
        "Organization",
      ),
    ).contextFilters![0]!;
    expect(frozen).toMatchObject({ kind: "binary", op: "==" });
  });
});

// A frozen backend holds the claim as text, so its comparison with the registry's
// id is the one that can fail to parse.  Each of them renders parse-to-null where
// these two predicates say so; missing one binds the bare text, and a claim that is
// no id answers 500.
describe("the frozen view of the self-scope", () => {
  const registryOf = async (platform: string) => {
    const declared = (await buildLoomModel(TENANCY_SRC.replace("platform: node", platform)))
      .systems[0]!;
    const sys = viewForEmission(declared, declared.deployables[0]!);
    const aggs = sys.subdomains.flatMap((m) => m.contexts).flatMap((c) => c.aggregates);
    const of = (name: string) =>
      loweredAggregate(aggs.find((a) => a.name === name)!).contextFilters!.map(ownOf);
    return { sys, of };
  };

  it("parses a text claim on a frozen backend", async () => {
    const { sys, of } = await registryOf("platform: dotnet");
    expect(of("Organization").map(guidFromStringSelfScope)).toEqual([
      { claim: "tenantId", idOnLeft: true },
    ]);
    expect(guidFromStringTenancyClaim(sys)).toBe("tenantId");
    // The floor compares two texts.
    expect(of("Invoice").map(guidFromStringSelfScope)).toEqual([undefined]);
  });

  it("parses nothing on node, where the claim is the registry's id", async () => {
    const { sys, of } = await registryOf("platform: node");
    expect(of("Organization").map(guidFromStringSelfScope)).toEqual([undefined]);
    expect(guidFromStringTenancyClaim(sys)).toBeUndefined();
  });
});

describe("loom.tenancy-claim-type-mismatch", () => {
  it("errors with the suggested fix when the claim is not the registry's id", async () => {
    const { model } = await parseString(
      TENANCY_SRC.replace("tenantId: Organization id", "tenantId: string"),
      {
        validate: false,
      },
    );
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.code === "loom.tenancy-claim-type-mismatch",
    );
    expect(diags).toHaveLength(1);
    expect(diags[0]!.severity).toBe("error");
    expect(diags[0]!.message).toContain("typed 'string'");
    expect(diags[0]!.message).toContain("'tenantId: Organization id'");
  });

  it("does not fire for a claim of the registry's id", async () => {
    const { model } = await parseString(TENANCY_SRC, { validate: false });
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model)));
    expect(diags.filter((d) => d.code === "loom.tenancy-claim-type-mismatch")).toHaveLength(0);
  });
});

describe("registry filter trips the principal-filter auth gate", () => {
  it("errors loom.context-filter-no-principal when the hosting deployable has no auth", async () => {
    const { model } = await parseString(
      `
      system Billder {
        user { id: guid  tenantId: Organization id }
        subdomain Billing {
          tenancy using Organization
          context Accounts has handlers {
            aggregate Organization is optimisticallyConcurrent { name: string }
          }
        }
        api BillingApi has routes(of: Billing)
        storage primary { type: postgres }
        resource accountsState { for: Accounts, kind: state, use: primary }
        deployable d {
          platform: node
          contexts: [Accounts]
          dataSources: [accountsState]
          serves: BillingApi
          port: 4000
          tenant: user.tenantId
        }
      }
    `,
      { validate: false },
    );
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.code === "loom.context-filter-no-principal",
    );
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain("Organization");
    expect(diags[0]!.message).toContain("auth");
  });
});
