// The writes a page calls on a record it names (`SalesApi.shipOrder(id: …)`).  A page body, its
// actions and its derived values are the places a call stands; the react api module reads this
// to emit the hook that takes the record at invocation.

import type { ExprIR, UiIR } from "../types/loom-ir.js";
import { walkExprDeep, walkStmtExprsDeep } from "./walk.js";

/** The writes `uis` call with an explicit `id:`, as `<Aggregate>.<operation>`. */
export function namedInstanceWritesOf(uis: readonly UiIR[]): ReadonlySet<string> {
  const out = new Set<string>();
  const visit = (e: ExprIR): void => {
    if (e.kind !== "call" || e.callKind !== "page-api-op") return;
    const op = e.pageApiOp;
    if (op.bare || op.kind !== "operation") return;
    if (e.argNames?.includes("id")) out.add(`${op.aggregate}.${op.verb}`);
  };
  for (const ui of uis) {
    for (const host of [...ui.pages, ...ui.components]) {
      if (host.body) walkExprDeep(host.body, visit);
      for (const d of host.derived) walkExprDeep(d.expr, visit);
    }
    for (const host of [...ui.pages, ...ui.components, ...ui.stores])
      for (const a of host.actions) for (const st of a.body) walkStmtExprsDeep(st, visit);
  }
  return out;
}
