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

import { AstUtils } from "langium";
import {
  type BoundedContext,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isResource,
  isSystem,
  type PayloadDecl,
} from "../../language/generated/ast.js";
import { QUEUE_STATS_FIELDS, QUEUE_STATS_TYPE, QUEUE_STATS_VERB } from "../../util/queue-stats.js";
import { field, payload, primType } from "../api/index.js";

/** The queue resources of `ctx`'s system, by name. */
function queueResources(ctx: BoundedContext): Set<string> {
  const sys = AstUtils.getContainerOfType(ctx, isSystem);
  const out = new Set<string>();
  for (const n of sys ? AstUtils.streamAllContents(sys) : [])
    if (isResource(n) && n.kind === "queue") out.add(n.name);
  return out;
}

/** True when `ctx` calls `<queue>.stats()`. */
export function callsQueueStats(ctx: BoundedContext): boolean {
  const queues = queueResources(ctx);
  if (queues.size === 0) return false;
  for (const n of AstUtils.streamAllContents(ctx)) {
    if (!isPostfixChain(n) || !isNameRef(n.head) || !queues.has(n.head.name)) continue;
    const first = n.suffixes[0];
    if (isMemberSuffix(first) && first.call && first.member === QUEUE_STATS_VERB) return true;
  }
  return false;
}

/** The `QueueStats` record `ctx` needs: one when it calls `stats()` and does
 *  not declare the name itself (that declaration is refused). */
export function queueStatsRecords(ctx: BoundedContext): PayloadDecl[] {
  if (!callsQueueStats(ctx)) return [];
  if ((ctx.members ?? []).some((m) => (m as { name?: string }).name === QUEUE_STATS_TYPE))
    return [];
  return [payload(QUEUE_STATS_TYPE, QUEUE_STATS_FIELDS.map((f) => field(f.name, primType("int"))))];
}
