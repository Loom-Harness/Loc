// Which paged runs' reads take the principal, and which routes must bind it.
// Any other read takes its arguments from `read-signature.ts`.
// A read method takes a trailing `currentUser` exactly when its `where` reads
// it (`findUsesCurrentUser`); a caller passes the argument on the same answer.
// What else the caller does with the principal (a gate, an argument, a
// `select`) decides whether it binds the actor, never what it passes.

import {
  type BoundedContextIR,
  exprUsesCurrentUser,
  findUsesCurrentUser,
  type QueryHandlerIR,
} from "../types/loom-ir.js";
import {
  pagedRowRead,
  pagedRunArgs,
  pagedRunFindName,
  pagedRunGates,
  pagedRunStmt,
  returnedListRead,
} from "../util/paged-run.js";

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
 *  it, a run argument (or the row read's id) does, or the read takes it. */
export function pagedRunUsesCurrentUser(
  h: Pick<QueryHandlerIR, "statements" | "returnValue" | "rateLimit">,
  ctx: Pick<BoundedContextIR, "repositories">,
): boolean {
  const run = pagedRunStmt(h);
  const row = pagedRowRead(h);
  const list = returnedListRead(h);
  return (
    pagedRunGates(h).some((g) => exprUsesCurrentUser(g.expr)) ||
    (!!h.rateLimit && exprUsesCurrentUser(h.rateLimit.key)) ||
    (!!run && pagedRunArgs(run).some(exprUsesCurrentUser)) ||
    (!!row && exprUsesCurrentUser(row.id)) ||
    (list?.kind === "projection-let" && (list.args ?? []).some(exprUsesCurrentUser)) ||
    pagedRunReadTakesCurrentUser(h, ctx)
  );
}
