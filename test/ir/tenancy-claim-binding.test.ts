// Tenancy claim binding — the principal side of the `tenantOwned` capability.
//
// Under `tenancy by user.<claim> of <Registry>`, the prelude `tenantOwned`
// filters and stamps on `currentTenant`, which lowers to the derived
// principal member `operatingTenant` — the operating tenant, whose home value is the
// DECLARED claim (the auth middleware's switch gate reads it).  The registry
// self-scope reads the declared claim directly.  Without a `tenancy by` there
// is no operating tenant, and the expander rebinds both sides to
// `currentUser.tenantId`.
//
// The ROW column stays `tenantId` throughout: the capability owns that name,
// and it is not the author's to choose.  Only the principal side moves.

import { describe, expect, it } from "vitest";
import type { AggregateIR, ExprIR, LoomModel } from "../../src/ir/types/loom-ir.js";
import { loweredAggregate } from "../../src/ir/types/lowered.js";
import { TENANT_OWNED_CAPABILITY } from "../../src/ir/util/tenant-stance.js";
import { buildLoomModel } from "../_helpers/ir.js";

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

/** The `tenantOwned`-origin read filter — the flat tenant floor. */
function floorFilter(agg: AggregateIR): ExprIR {
  const origins = loweredAggregate(agg).contextFilterOrigins ?? [];
  const i = origins.indexOf(TENANT_OWNED_CAPABILITY);
  expect(i).toBeGreaterThanOrEqual(0);
  return loweredAggregate(agg).contextFilters![i]!;
}

/** The create stamp assigning the capability's `tenantId` column. */
function tenantStampValue(agg: AggregateIR): ExprIR {
  for (const s of agg.contextStamps ?? []) {
    for (const a of s.assignments) if (a.field === "tenantId") return a.value;
  }
  throw new Error(`no tenantId stamp on ${agg.name}`);
}

const src = (claim: string) => `
  system Billder {
    user { id: guid  ${claim}: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain Billing {
      tenancy using Organization
      context Invoicing has handlers {
        aggregate Invoice is tenantOwned, optimisticallyConcurrent { number: string }
      }
      context Accounts has handlers {
        aggregate Organization is optimisticallyConcurrent { name: string }
      }
    }
    deployable api { platform: node contexts: [Invoicing, Accounts] port: 3000 auth: required tenant: user.${claim} serves: none }
  }
`;

describe("tenancy claim binding — tenantOwned principal side", () => {
  it("anchors the read filter's RHS on the operating tenant, keeping the row column", async () => {
    const inv = findAgg(await buildLoomModel(src("orgId")), "Invoice");
    expect(floorFilter(inv)).toMatchObject({
      kind: "binary",
      op: "==",
      // LHS — the capability's ROW column, unchanged.
      left: { kind: "member", receiver: { kind: "this" }, member: "tenantId" },
      // RHS — the operating tenant (home value: the DECLARED claim).
      right: {
        kind: "member",
        receiver: { kind: "ref", name: "currentUser", refKind: "current-user" },
        member: "operatingTenant",
      },
    });
  });

  it("anchors the create stamp on the operating tenant, keeping the stamped column", async () => {
    const inv = findAgg(await buildLoomModel(src("orgId")), "Invoice");
    expect(tenantStampValue(inv)).toMatchObject({
      kind: "member",
      receiver: { kind: "ref", name: "currentUser", refKind: "current-user" },
      member: "operatingTenant",
    });
  });

  it("the registry self-scope reads the DECLARED claim", async () => {
    const ir = await buildLoomModel(src("orgId"));
    // On a live host the slot is `<own> || <system read>`; both read the claim.
    const registryClaim = loweredAggregate(findAgg(ir, "Organization")).contextFilters![0]!;
    expect(registryClaim).toMatchObject({
      left: { right: { member: "orgId" } },
      right: { right: { left: { member: "orgId" } } },
    });
  });

  it("falls back to `currentUser.tenantId` without a tenancy", async () => {
    const inv = findAgg(
      await buildLoomModel(`
        system Billder {
          user { id: guid  tenantId: string }
          subdomain Billing {
            context Invoicing has handlers {
              aggregate Invoice is tenantOwned, optimisticallyConcurrent { number: string }
            }
          }
        }
      `),
      "Invoice",
    );
    expect(floorFilter(inv)).toMatchObject({
      left: { member: "tenantId" },
      right: { member: "tenantId" },
    });
    expect(tenantStampValue(inv)).toMatchObject({ member: "tenantId" });
  });

  it("leaves an AUTHOR's own `currentUser.tenantId` alone", async () => {
    // Under a system whose tenancy claim is `orgId`, a principal may still
    // legitimately carry an unrelated `tenantId` field.  The pass rebinds only
    // capability-derived nodes, so a hand-written filter keeps its own name —
    // otherwise the fix would silently rewrite author intent.
    const ir = await buildLoomModel(`
      system Billder {
        user { id: guid  orgId: Organization id  tenantId: string }
        auth { provider: keycloak  enforcement: opt }
        subdomain Billing {
          tenancy using Organization
          context Invoicing has handlers {
            aggregate Invoice is tenantOwned, optimisticallyConcurrent {
              number: string
              legacyTenant: string
              filter this.legacyTenant == currentUser.tenantId
            }
          }
          context Accounts has handlers {
            aggregate Organization is optimisticallyConcurrent { name: string }
          }
        }
        deployable api { platform: node contexts: [Invoicing, Accounts] port: 3000 auth: required tenant: user.orgId serves: none }
      }
    `);
    const inv = findAgg(ir, "Invoice");
    // The capability filter anchors on the operating tenant …
    expect(floorFilter(inv)).toMatchObject({ right: { member: "operatingTenant" } });
    // … while the author's own filter still reads `tenantId`.
    const authored = (loweredAggregate(inv).contextFilters ?? []).find(
      (f) => f.kind === "binary" && f.left.kind === "member" && f.left.member === "legacyTenant",
    );
    expect(authored).toMatchObject({ right: { member: "tenantId" } });
  });
});

describe("tenancy claim binding — an incomplete `tenancy` declaration", () => {
  it("expands without a claim to bind (the source is still being typed)", async () => {
    const { parseString } = await import("../_helpers/index.js");
    const src = `system S {
  user { id: guid }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { tenancy using Invoice context C has handlers {
    aggregate Invoice is tenantOwned has crud { number: string }
  } }
  deployable api { platform: node contexts: [C] port: 3000 auth: required tenant: user. serves: none }
}`;
    const r = await parseString(src, { validate: true });
    expect(r.model).toBeDefined();
  });
});
