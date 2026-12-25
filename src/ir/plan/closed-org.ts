// Closing a tenant (docs/tenancy.md → "Closing a tenant").
//
// A registry that hides its soft-deleted rows can be closed: such a row is a
// closed tenant.  That is what `softDeletable` declares, an `isDeleted` flag and the
// filter `!this.isDeleted`, and it is read off those members, so the same two
// written by hand count too.  Nobody enters a closed tenant (403, however a request or a `with`
// block names it) and delivery drops the events raised in it.  A registry
// without them has no closed state, so nothing is checked.
//
// The deployable that hosts the registry answers whether a tenant is closed.  One
// that serves tenant data without hosting the registry could not tell and would
// go on serving a closed tenant, so it is refused (`servesUnseenClosing`).
//
// A tenant with no registry row is not closed: a tenancy claim may name a tenant the
// registry never held, and it reads its own empty tenant.  A purge of a closed
// tenant's rows therefore keeps the registry row, which is what says it is closed.

import type { AggregateIR, BoundedContextIR, ExprIR, SystemIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { classifyTenantStance } from "../util/tenant-stance.js";

/** The flag of a soft-deleted row. */
const SOFT_DELETE_FLAG = "isDeleted";

/** Is `e` the filter `!this.isDeleted`? */
function hidesSoftDeleted(e: ExprIR): boolean {
  if (e.kind === "paren") return hidesSoftDeleted(e.inner);
  return (
    e.kind === "unary" &&
    e.op === "!" &&
    e.operand.kind === "member" &&
    e.operand.member === SOFT_DELETE_FLAG &&
    e.operand.receiver.kind === "this"
  );
}

/** The registry whose rows can be closed. */
export interface ClosableRegistry {
  readonly aggregate: AggregateIR;
  readonly context: BoundedContextIR;
  /** The bool field that is true on a closed tenant's row. */
  readonly closedField: string;
}

/** The registry of `sys` when a tenant can be closed, else `undefined`. */
export function closableRegistry(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
): ClosableRegistry | undefined {
  const name = sys.tenancy?.registryName;
  if (!name) return undefined;
  for (const sd of sys.subdomains) {
    for (const context of sd.contexts) {
      const aggregate = context.aggregates.find((a) => a.name === name);
      if (aggregate)
        return (loweredAggregate(aggregate).contextFilters ?? []).some(hidesSoftDeleted)
          ? { aggregate, context, closedField: SOFT_DELETE_FLAG }
          : undefined;
    }
  }
  return undefined;
}

/** {@link closableRegistry} on a deployable that hosts it. */
export function hostedClosableRegistry(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
  hostedContextNames: readonly string[],
): ClosableRegistry | undefined {
  const plan = closableRegistry(sys);
  return plan && hostedContextNames.includes(plan.context.name) ? plan : undefined;
}

/** True when `hostedContextNames` hold the registry or tenant data of a tenancy
 *  whose tenants can be closed. */
export function servesClosableTenancy(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
  hostedContextNames: readonly string[],
): boolean {
  const plan = closableRegistry(sys);
  if (!plan) return false;
  return sys.subdomains.some((sd) =>
    sd.contexts.some(
      (c) =>
        hostedContextNames.includes(c.name) &&
        (c === plan.context ||
          c.aggregates.some((a) => classifyTenantStance(a, sys) === "tenantOwned")),
    ),
  );
}

/** True when a deployable hosting `hostedContextNames` serves tenant data but
 *  not the closable registry: it cannot see that a tenant was closed. */
export function servesUnseenClosing(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
  hostedContextNames: readonly string[],
): boolean {
  return (
    servesClosableTenancy(sys, hostedContextNames) &&
    hostedClosableRegistry(sys, hostedContextNames) === undefined
  );
}
