// Whether a context calls a queue's `stats()` verb, read off the AST: the macro
// layer splices the built-in `QueueStats` record into such a context, and the
// AST validator refuses an authored declaration of the name there.

import { AstUtils } from "langium";
import { QUEUE_STATS_VERB } from "../util/queue-stats.js";
import {
  type BoundedContext,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isResource,
  isSystem,
} from "./generated/ast.js";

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
