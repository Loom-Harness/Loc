// Closing an org (docs/tenancy.md → "Closing an org").
//
// A registry that is `softDeletable` can be closed: its soft-deleted row is a
// closed org.  Nobody enters a closed org (403, however a request or a `with`
// block names it) and delivery drops the events raised in it.  A registry
// without the capability has no closed state, so nothing is checked.
//
// The deployable that hosts the registry answers whether an org is closed.  One
// that serves tenant data without hosting the registry could not tell and would
// go on serving a closed org, so it is refused (`servesUnseenClosing`).
//
// An org with no registry row is not closed: a tenancy claim may name an org the
// registry never held, and it reads its own empty tenant.  A purge of a closed
// org's rows therefore keeps the registry row, which is what says it is closed.

import type { AggregateIR, BoundedContextIR, SystemIR } from "../types/loom-ir.js";
import { hasTenantOwned } from "../util/tenant-stance.js";

/** The prelude capability whose flag marks a registry row as closed. */
const SOFT_DELETABLE_CAPABILITY = "softDeletable";

/** The registry whose rows can be closed. */
export interface ClosableRegistry {
  readonly aggregate: AggregateIR;
  readonly context: BoundedContextIR;
  /** The bool field that is true on a closed org's row. */
  readonly closedField: string;
}

/** The registry of `sys` when an org can be closed, else `undefined`. */
export function closableRegistry(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
): ClosableRegistry | undefined {
  const name = sys.tenancy?.registryName;
  if (!name) return undefined;
  for (const sd of sys.subdomains) {
    for (const context of sd.contexts) {
      const aggregate = context.aggregates.find((a) => a.name === name);
      if (aggregate)
        return aggregate.capabilities.includes(SOFT_DELETABLE_CAPABILITY)
          ? { aggregate, context, closedField: "isDeleted" }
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
 *  whose orgs can be closed. */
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
        (c === plan.context || c.aggregates.some((a) => hasTenantOwned(a))),
    ),
  );
}

/** True when a deployable hosting `hostedContextNames` serves tenant data but
 *  not the closable registry: it cannot see that an org was closed. */
export function servesUnseenClosing(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
  hostedContextNames: readonly string[],
): boolean {
  return (
    servesClosableTenancy(sys, hostedContextNames) &&
    hostedClosableRegistry(sys, hostedContextNames) === undefined
  );
}
