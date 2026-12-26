// The stale-row refusal at the request door.
//
// A save of a loaded row is checked against the version its load read, so a body
// that changes one answers a version conflict (409) when another request changed
// the row in between, whether or not its caller sent an `If-Match`.  A command
// handler's route and a workflow's command route declare the status from here;
// the derived operations declare it by their own contract
// (`enrich/version-check.ts`).

import { operationVersionCheck } from "../enrich/version-check.js";
import type { AggregateIR, BoundedContextIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import type { CommandBusContext } from "./command-bus.js";
import { sentHandler } from "./route-handler.js";

const checked = (agg: AggregateIR): boolean =>
  !agg.isAbstract && operationVersionCheck(agg).checksVersion !== "none";

/** True when a request body can raise the refusal: it changes a row it loaded, or
 *  `send`s a command whose handler (resolved among `contexts`) does.  A row the
 *  body created is inserted, which nothing can precede. */
export function bodyCanLoseRace(
  statements: readonly WorkflowStmtIR[],
  contexts: readonly (CommandBusContext & Pick<BoundedContextIR, "aggregates">)[],
  seen: ReadonlySet<string> = new Set(),
): boolean {
  const created = new Set<string>();
  let reached = false;
  for (const root of statements) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind === "factory-let") created.add(st.name);
      if (st.kind === "op-call" && !created.has(st.target)) {
        const agg = contexts.flatMap((c) => c.aggregates).find((a) => a.name === st.aggName);
        reached ||= agg !== undefined && checked(agg);
      }
      if (st.kind !== "send" || reached) return;
      const key = `${st.context}.${st.record}`;
      if (seen.has(key)) return;
      const named = contexts.find((c) => c.name === st.context);
      for (const context of named ? [named] : contexts) {
        const routed = sentHandler(context, st.record);
        if (!routed) continue;
        reached =
          routed.kind === "command" &&
          (routed.handler.extern
            ? handWrittenCanLoseRace(context)
            : bodyCanLoseRace(routed.handler.statements, contexts, new Set([...seen, key])));
        break;
      }
    });
  }
  return reached;
}

/** True when a hand-written command handler of `ctx` can raise it: its body may
 *  change any row the context's repositories load. */
export function handWrittenCanLoseRace(ctx: Pick<BoundedContextIR, "aggregates">): boolean {
  return ctx.aggregates.some(checked);
}
