// Whether a paged-run queryHandler needs the request principal, and where.
//
// The route of `let r = Repo.all(<Criterion | Retrieval>(args)); return r` can
// read `currentUser` in four places: its `requires` gates, the arguments it
// passes, the event-stream row id, and the predicate of the paged find it
// calls — whose repository method then takes the principal as its last
// parameter (`findUsesCurrentUser`, the same fact the method is declared by).
// A route that answers only the gates compiles to a call one argument short,
// or to a name nothing binds, so the whole answer is derived here.

import type { BoundedContextIR, QueryHandlerIR } from "../types/loom-ir.js";
import { exprUsesCurrentUser, findUsesCurrentUser } from "../types/loom-ir.js";
import {
  eventStreamReadStmt,
  pagedRunArgs,
  pagedRunFindName,
  pagedRunGatesUseCurrentUser,
  pagedRunStmt,
} from "../util/paged-run.js";

export interface PagedReadPrincipal {
  /** The route binds `currentUser` before its first statement. */
  readonly bind: boolean;
  /** The paged find takes the principal after the page controls. */
  readonly passToFind: boolean;
}

export function pagedReadPrincipal(
  handler: Pick<QueryHandlerIR, "statements" | "returnValue">,
  ctx: Pick<BoundedContextIR, "repositories">,
): PagedReadPrincipal {
  const stream = eventStreamReadStmt(handler);
  const run = stream ? undefined : pagedRunStmt(handler);
  const find = run
    ? ctx.repositories
        .find((r) => r.aggregateName === run.aggName)
        ?.finds.find((f) => f.name === pagedRunFindName(run))
    : undefined;
  const passToFind = !!find && findUsesCurrentUser(find);
  const bind =
    passToFind ||
    pagedRunGatesUseCurrentUser(handler) ||
    (!!run && pagedRunArgs(run).some(exprUsesCurrentUser)) ||
    (!!stream && exprUsesCurrentUser(stream.id));
  return { bind, passToFind };
}
