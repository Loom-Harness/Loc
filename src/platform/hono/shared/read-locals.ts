// Which of its reads a handler body computes on, instead of only answering them whole.

import type {
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  QueryHandlerIR,
} from "../../../ir/types/loom-ir.js";
import { mergedFrom } from "../../../ir/util/merge-contexts.js";
import {
  walkExprDeep,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "../../../ir/util/walk.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

/** Whether a body reads the local `name` for anything but answering it whole. */
export function readsLocal(h: Handler, name: string): boolean {
  let read = false;
  const see = (e: { kind: string; name?: string }): void => {
    if (e.kind === "ref" && e.name === name) read = true;
  };
  for (const st of h.statements) walkWorkflowStmtExprsDeep(st, (e) => walkExprDeep(e, see));
  if (h.returnValue && h.returnValue.kind !== "ref") walkExprDeep(h.returnValue, see);
  return read;
}

/** The projections whose rows some handler body of `ctx` computes on. */
export function computedProjections(ctx: EnrichedBoundedContextIR): ReadonlySet<string> {
  const names = new Set<string>();
  for (const c of mergedFrom(ctx))
    for (const h of c.queryHandlers ?? [])
      for (const top of h.statements)
        walkWorkflowStmtsDeep(top, (st) => {
          if (st.kind === "projection-let" && readsLocal(h, st.name)) names.add(st.projectionName);
        });
  return names;
}
