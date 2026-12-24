// The answer to a request that got no database connection: the database is
// away, restarting, or has no free connection.
//
// A 503 tells a client and every proxy on the way that the request was not run
// and may be sent again, so it is answered only where that is certain: to a
// request that only reads, and to any other request that has not sent a
// changing statement and cannot have called another system.  Every other request
// that loses its database answers the internal error, because part of it may
// have happened.

import type { BoundedContextIR, DataSourceIR } from "../types/loom-ir.js";

export const DATABASE_UNAVAILABLE = {
  status: 503,
  title: "Service Unavailable",
  code: "problem.unavailable",
  detail: "The service is temporarily unavailable. Try again in a moment.",
  /** `Retry-After`, in seconds. */
  retryAfterSeconds: 2,
} as const;

/** The resource kinds a request reaches over a client of their own. */
const OUTSIDE_KINDS: ReadonlySet<DataSourceIR["kind"]> = new Set([
  "objectStore",
  "queue",
  "api",
  "mailer",
]);

/** Whether a request to a deployable may have an effect that no statement of
 *  its own database shows: it wires a client of another system, or it runs
 *  hand-written code, which may call anything. */
export function callsOtherSystems(
  contexts: readonly BoundedContextIR[],
  wired: { readonly resourceKinds: readonly DataSourceIR["kind"][]; readonly apiClients: boolean },
): boolean {
  return (
    wired.apiClients ||
    wired.resourceKinds.some((k) => OUTSIDE_KINDS.has(k)) ||
    contexts.some(
      (c) =>
        (c.ports?.length ?? 0) > 0 ||
        c.aggregates.some((a) => a.operations.some((o) => o.extern)) ||
        [...(c.commandHandlers ?? []), ...(c.queryHandlers ?? [])].some((h) => h.extern),
    )
  );
}
