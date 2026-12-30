import type { AggregateIR, ExprIR } from "../types/loom-ir.js";
import { walkExprDeep, walkStmtExprsDeep } from "./walk.js";

/** Visit every expression `e` evaluates on `agg`: its own, and those inside the
 *  `function`s and `derived` fields of `agg` it uses, each followed once.  In a
 *  function's body a `param` ref is the function's own parameter; what the caller
 *  passes for it is in `e`. */
export function walkReachedExprs(
  e: ExprIR,
  agg: Pick<AggregateIR, "functions" | "derived">,
  visit: (e: ExprIR) => void,
): void {
  const followed = new Set<unknown>();
  const enter = (x: ExprIR): void => {
    visit(x);
    if (x.kind === "call" && x.callKind === "function") {
      const fn = agg.functions.find((f) => f.name === x.name);
      if (!fn || followed.has(fn)) return;
      followed.add(fn);
      if ("expr" in fn.body) walkExprDeep(fn.body.expr, enter);
      else for (const s of fn.body.stmts) walkStmtExprsDeep(s, enter);
    }
    if (x.kind === "ref" && x.refKind === "this-derived") {
      const derived = agg.derived.find((d) => d.name === x.name);
      if (!derived || followed.has(derived)) return;
      followed.add(derived);
      walkExprDeep(derived.expr, enter);
    }
  };
  walkExprDeep(e, enter);
}
