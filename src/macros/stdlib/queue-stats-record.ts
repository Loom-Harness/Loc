// The built-in `QueueStats` record a queue's `stats()` verb answers
// (`src/util/queue-stats.ts`).
//
// `payload QueueStats { depth: int, consumers: int }` is real AST, spliced into
// a context that calls `<queue>.stats()` (a resource of kind `queue` in the
// system), so the call types, lowers and renders through the ordinary payload
// path.  A context that never calls it carries no record, so its emitted
// output does not change.  An authored declaration of the name there is
// refused (`loom.queue-stats-name-reserved`), so the record never competes
// with one.

import type { BoundedContext, PayloadDecl } from "../../language/generated/ast.js";
import { callsQueueStats } from "../../language/queue-stats-ast.js";
import { QUEUE_STATS_FIELDS, QUEUE_STATS_TYPE } from "../../util/queue-stats.js";
import { field, payload, primType } from "../api/index.js";

/** The `QueueStats` record `ctx` needs: one when it calls `stats()` and does
 *  not declare the name itself (that declaration is refused). */
export function queueStatsRecords(ctx: BoundedContext): PayloadDecl[] {
  if (!callsQueueStats(ctx)) return [];
  if ((ctx.members ?? []).some((m) => (m as { name?: string }).name === QUEUE_STATS_TYPE))
    return [];
  return [
    payload(
      QUEUE_STATS_TYPE,
      QUEUE_STATS_FIELDS.map((f) => field(f.name, primType("int"))),
    ),
  ];
}
