// The declared filter that keeps shared rows to the tenant they name.

import { PRINCIPAL_OPERATING_TENANT } from "../../util/principal.js";
import type { AggregateIR, ExprIR, SystemIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";

const bare = (e: ExprIR): ExprIR => (e.kind === "paren" ? bare(e.inner) : e);

/** The field `f` of `agg` where one of its filters is `this.f == currentTenant`. */
export function sharedTenantFilter(
  sys: Pick<SystemIR, "tenancy">,
  agg: AggregateIR,
): { tenantFilter?: string } {
  if (!sys.tenancy) return {};
  const claims = [PRINCIPAL_OPERATING_TENANT, sys.tenancy.claimField];
  const mine = (e: ExprIR): boolean =>
    e.kind === "member" &&
    e.receiver.kind === "ref" &&
    e.receiver.refKind === "current-user" &&
    claims.includes(e.member);
  const find = (filter: ExprIR): string | undefined => {
    const e = bare(filter);
    if (e.kind !== "binary") return undefined;
    if (e.op === "&&") return find(e.left) ?? find(e.right);
    if (e.op !== "==") return undefined;
    const sides = [bare(e.left), bare(e.right)];
    const own = sides.find((x) => !mine(x));
    return sides.some(mine) && own?.kind === "member" && own.receiver.kind === "this"
      ? own.member
      : undefined;
  };
  for (const filter of loweredAggregate(agg).contextFilters) {
    const field = find(filter);
    if (field !== undefined) return { tenantFilter: field };
  }
  return {};
}
