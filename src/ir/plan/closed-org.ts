// Which tenants may be entered: the ones that are there and open (docs/tenancy.md →
// "Closing a tenant" and "Writing to a row inside a tenant block").
//
// The two halves apply in different places:
//
//   - closed: on every entry (a request, the live stream, a `with` block) and on
//     delivery;
//   - not there, no registry row: on the entry of a `with` block, and where an
//     operation's own block raises an event in the tenant.  A token may
//     name a tenant the registry never held, and it reads its own empty tenant, but a
//     block names its tenant in the model's own code, from a value anybody may have
//     sent.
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
// A tenant with no registry row is not closed.  A purge of a closed tenant's rows
// therefore keeps the registry row, which is what says it is closed.
//
// A `with` block asks the registry too, so a deployable that holds one and does not
// host the registry is refused (`entersUnseenTenant`).

import type { AggregateIR, BoundedContextIR, ExprIR, SystemIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { registryOf } from "../util/tenancy-registry.js";
import { isTenantData } from "../util/tenant-stance.js";
import { aggregateCrossOrgEmits } from "./cross-org-emit.js";
import { entersTenant } from "./override-record.js";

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

/** The flag a soft-deleted row of `agg` carries, read off the filter that hides it. */
export const softDeleteFlag = (agg: AggregateIR): string | undefined =>
  loweredAggregate(agg).contextFilters.some(hidesSoftDeleted) ? SOFT_DELETE_FLAG : undefined;

/** The registry whose rows can be closed. */
export interface ClosableRegistry {
  readonly aggregate: AggregateIR;
  readonly context: BoundedContextIR;
  /** The bool field that is true on a closed tenant's row. */
  readonly closedField: string;
}

/** The registry a deployable asks about a tenant. */
export interface AskedRegistry {
  readonly aggregate: AggregateIR;
  readonly context: BoundedContextIR;
  /** Set when its tenants can be closed. */
  readonly closedField?: string;
}

function askedRegistry(sys: Pick<SystemIR, "subdomains" | "tenancy">): AskedRegistry | undefined {
  const registry = registryOf(sys);
  if (!registry) return undefined;
  const closedField = softDeleteFlag(registry.aggregate);
  return { ...registry, ...(closedField ? { closedField } : {}) };
}

/** The registry of `sys` when a tenant can be closed, else `undefined`. */
export function closableRegistry(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
): ClosableRegistry | undefined {
  const registry = askedRegistry(sys);
  return registry?.closedField === undefined
    ? undefined
    : { ...registry, closedField: registry.closedField };
}

/** The contexts among `hostedContextNames` whose bodies enter a tenant, or whose
 *  operations raise an event in one. */
function enteringContexts(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
  hostedContextNames: readonly string[],
): BoundedContextIR[] {
  return sys.subdomains
    .flatMap((sd) => sd.contexts)
    .filter((c) => hostedContextNames.includes(c.name))
    .filter(
      (c) => entersTenant(c) || c.aggregates.some((a) => aggregateCrossOrgEmits(sys, a).size > 0),
    );
}

/** The registry a deployable that hosts it reads: a tenant can be closed, or a
 *  hosted body enters one. */
export function hostedAskedRegistry(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
  hostedContextNames: readonly string[],
): AskedRegistry | undefined {
  const registry = askedRegistry(sys);
  if (!registry || !hostedContextNames.includes(registry.context.name)) return undefined;
  return registry.closedField !== undefined || enteringContexts(sys, hostedContextNames).length > 0
    ? registry
    : undefined;
}

/** The first context of a deployable whose bodies enter a tenant the deployable
 *  cannot look up, since it does not host the registry. */
export function entersUnseenTenant(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
  hostedContextNames: readonly string[],
): BoundedContextIR | undefined {
  const registry = registryOf(sys);
  if (!registry || hostedContextNames.includes(registry.context.name)) return undefined;
  return enteringContexts(sys, hostedContextNames)[0];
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
        (c === plan.context || c.aggregates.some((a) => isTenantData(a))),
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
