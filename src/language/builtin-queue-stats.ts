// The queue-stats library: `payload QueueStats { depth: int, consumers: int }`,
// what a queue's `stats()` verb answers.  Seen by a context that calls the verb.

import { type AstNode, AstUtils } from "langium";
import { field, payload, primType } from "../macros/api/index.js";
import { QUEUE_STATS_FIELDS, QUEUE_STATS_TYPE, QUEUE_STATS_VERB } from "../util/queue-stats.js";
import { projectSystemMembers } from "./composed-roots.js";
import {
  type BoundedContext,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isResource,
} from "./generated/ast.js";

/** The queue resources of the project, by name. */
function queueResources(ctx: BoundedContext): Set<string> {
  const out = new Set<string>();
  for (const n of projectSystemMembers(ctx))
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

/** The library's declarations, built fresh. */
export const queueStatsMembers = (): AstNode[] => [
  payload(
    QUEUE_STATS_TYPE,
    QUEUE_STATS_FIELDS.map((f) => field(f.name, primType("int"))),
  ),
];
