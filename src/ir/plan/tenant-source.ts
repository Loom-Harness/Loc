// How a request names its org, per deployable (`tenant:`).
//
// One plan fact every backend renders from and every validator judges by:
//   - a claim source reads the org from the token and has a HOME org (the
//     claim's value); `x-org-context` may switch the operating org away from it;
//   - a header or path source only NAMES the org: there is no home org, entry
//     into the named org is admitted by membership, a share record or the
//     registry rung, and policy reads `organizationContext.org`, never a claim.
// A deployable declaring no `tenant:` in a system with `tenancy by` takes the
// system's claim, so the claim source is the default.

import type { DeployableIR, SystemIR, TenantSourceIR } from "../types/loom-ir.js";

/** The org source of `d`, or `undefined` when the system has no tenancy. */
export function tenantSourceOf(
  sys: Pick<SystemIR, "tenancy">,
  d: Pick<DeployableIR, "tenant">,
): TenantSourceIR | undefined {
  if (d.tenant) return d.tenant;
  return sys.tenancy ? { kind: "claim", claim: sys.tenancy.claimField } : undefined;
}

/** A source that only names the org (no home org). */
export function isNamedSource(
  s: TenantSourceIR | undefined,
): s is Extract<TenantSourceIR, { kind: "header" | "path" }> {
  return s?.kind === "header" || s?.kind === "path";
}

/** The registry seed rows of `sys` that carry a label and a literal `id`: the
 *  orgs a test may name in `in { org: <label> }`. */
export function seededOrgs(sys: SystemIR): { name: string; id: string }[] {
  const registry = sys.tenancy?.registryName;
  if (!registry) return [];
  const lit = (e: { kind: string } | undefined): string | undefined =>
    e && e.kind === "literal" ? (e as unknown as { value: string }).value : undefined;
  const out: { name: string; id: string }[] = [];
  for (const sd of sys.subdomains)
    for (const ctx of sd.contexts)
      for (const seed of ctx.seeds)
        for (const row of seed.rows) {
          if (row.aggregate !== registry) continue;
          const id = lit(row.fields.find((f) => f.name === "id")?.value);
          if (row.label !== undefined && id !== undefined) out.push({ name: row.label, id });
        }
  return out;
}

/** The id of the seeded org a test names, or `undefined` when no row (or more
 *  than one) carries that label. */
export function seededOrgId(sys: SystemIR, name: string): string | undefined {
  const hits = seededOrgs(sys).filter((o) => o.name === name);
  return hits.length === 1 ? hits[0]!.id : undefined;
}
