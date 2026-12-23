// `loom.queue-stats-name-reserved` — a context that calls `<queue>.stats()`
// declares its own `QueueStats`: the name is the built-in record the verb
// answers (`src/util/queue-stats.ts`).

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { QUEUE_STATS_TYPE } from "../../util/queue-stats.js";
import { isBoundedContext, type Model } from "../generated/ast.js";
import { isAuthorsDeclaration } from "../macro-origin.js";
import { callsQueueStats } from "../queue-stats-ast.js";
import { modelContents } from "./model-contents.js";

export function checkQueueStatsName(model: Model, accept: ValidationAcceptor): void {
  for (const ctx of modelContents(model)) {
    if (!isBoundedContext(ctx)) continue;
    const own = ctx.members.find(
      (m) => (m as { name?: unknown }).name === QUEUE_STATS_TYPE && isAuthorsDeclaration(m),
    );
    if (!own || !callsQueueStats(ctx)) continue;
    accept("error", diagMessage("loom.queue-stats-name-reserved", { context: ctx.name }), {
      node: own,
      property: "name" as never,
      code: "loom.queue-stats-name-reserved",
    });
  }
}
