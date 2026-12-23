// Which repository reads take the principal, and which routes must bind it.
// A read method takes a trailing `currentUser` exactly when its `where` reads
// it (`findUsesCurrentUser`); a caller passes the argument on the same answer.
// What else the caller does with the principal (a gate, an argument, a
// `select`) decides whether it binds the actor, never what it passes.

import {
  type BoundedContextIR,
  exprUsesCurrentUser,
  findUsesCurrentUser,
  type ProjectionIR,
  type QueryHandlerIR,
} from "../types/loom-ir.js";
import {
  eventStreamReadStmt,
  pagedRunArgs,
  pagedRunFindName,
  pagedRunGates,
  pagedRunStmt,
} from "../util/paged-run.js";

/** True when a query-time projection's source read takes the principal: its
 *  `where` reads it.  A `select` that reads it renders beside the read. */
export function projectionReadTakesCurrentUser(p: ProjectionIR): boolean {
  return exprUsesCurrentUser(p.query?.filter);
}

/** True when the repository method a paged run calls takes the principal: the
 *  `where` of its criterion or retrieval reads it. */
export function pagedRunReadTakesCurrentUser(
  h: Pick<QueryHandlerIR, "statements" | "returnValue">,
  ctx: Pick<BoundedContextIR, "repositories">,
): boolean {
  const run = pagedRunStmt(h);
  if (!run) return false;
  const find = ctx.repositories
    .find((r) => r.aggregateName === run.aggName)
    ?.finds.find((f) => f.name === pagedRunFindName(run));
  return !!find && findUsesCurrentUser(find);
}

/** True when a paged route must bind the principal: a `requires` gate reads
 *  it, a run argument (or the stream's row id) does, or the read takes it. */
export function pagedRunUsesCurrentUser(
  h: Pick<QueryHandlerIR, "statements" | "returnValue" | "rateLimit">,
  ctx: Pick<BoundedContextIR, "repositories">,
): boolean {
  const run = pagedRunStmt(h);
  const stream = eventStreamReadStmt(h);
  return (
    pagedRunGates(h).some((g) => exprUsesCurrentUser(g.expr)) ||
    (!!h.rateLimit && exprUsesCurrentUser(h.rateLimit.key)) ||
    (!!run && pagedRunArgs(run).some(exprUsesCurrentUser)) ||
    (!!stream && exprUsesCurrentUser(stream.id)) ||
    pagedRunReadTakesCurrentUser(h, ctx)
  );
}
