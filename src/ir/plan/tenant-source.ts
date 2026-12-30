// How a request names its tenant, per deployable (`tenant:`).
//
// One plan fact every backend renders from and every validator judges by:
//   - a claim source reads the tenant from the token and has a HOME tenant (the
//     claim's value); `x-tenant-context` may switch the operating tenant away from it;
//   - a header or path source only NAMES the tenant: there is no home tenant, entry
//     into the named tenant is admitted by membership, a share record or the
//     registry rung, and policy reads `currentTenant`, never a claim.
// A deployable serving tenant data declares its `tenant:` (the validator
// refuses one without it); one serving none reads the tenancy's claim.

import type { DeployableIR, ExprIR, SystemIR, TenantSourceIR } from "../types/loom-ir.js";
import { isRegistry } from "../util/tenancy-registry.js";

/** The tenant source of `d`, or `undefined` when the system has no tenancy. */
export function tenantSourceOf(
  sys: Pick<SystemIR, "tenancy">,
  d: Pick<DeployableIR, "tenant">,
): TenantSourceIR | undefined {
  if (d.tenant) return d.tenant;
  return sys.tenancy ? { kind: "claim", claim: sys.tenancy.claimField } : undefined;
}

/** The registry seed rows of `sys` that carry a label and a literal `id`: the
 *  tenants a test may name in `in { tenant: <label> }`. */
function seededOrgs(sys: SystemIR): { name: string; id: string }[] {
  const lit = (e: ExprIR | undefined): string | undefined =>
    e?.kind === "literal" ? e.value : undefined;
  const out: { name: string; id: string }[] = [];
  for (const sd of sys.subdomains)
    for (const ctx of sd.contexts)
      for (const seed of ctx.seeds)
        for (const row of seed.rows) {
          if (!isRegistry(sys.tenancy, ctx.name, row.aggregate)) continue;
          const id = lit(row.fields.find((f) => f.name === "id")?.value);
          if (row.label !== undefined && id !== undefined) out.push({ name: row.label, id });
        }
  return out;
}

/** The id of the seeded tenant a test names, or `undefined` when no row (or more
 *  than one) carries that label. */
export function seededOrgId(sys: SystemIR, name: string): string | undefined {
  const hits = seededOrgs(sys).filter((o) => o.name === name);
  return hits.length === 1 ? hits[0]!.id : undefined;
}
