// Whether a predicate asks who the caller is, in its own words or through the
// rows an `exists` in it looks at.
//
// `exists Pass as p where p.topic == this.title` names no caller.  Its subquery
// sees only the rows its caller may read, so over a tenant-owned `Pass` it runs
// with a caller or not at all.

import { existsScopePredicates } from "../enrich/read-scope.js";
import type { BoundedContextIR, ExprIR } from "../types/loom-ir.js";
import { exprUsesCurrentUser } from "../types/loom-ir.js";
import { quantifiedKey } from "../util/home-of.js";
import { walkExprDeep } from "../util/walk.js";
import { rowScopeWriteGuard } from "./row-scope.js";

/** `e`, written in `ctx`, needs a caller.  `named` finds the context an `exists`
 *  names where that is another one. */
export function needsCaller(
  e: ExprIR | undefined,
  ctx: BoundedContextIR,
  named: (context: string) => BoundedContextIR | undefined,
  seen: Set<string> = new Set(),
): boolean {
  if (exprUsesCurrentUser(e)) return true;
  let asks = false;
  walkExprDeep(e, (x) => {
    if (asks || x.kind !== "exists") return;
    const key = `${quantifiedKey(x, ctx.name)}${x.forWrite ? " for write" : ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    const home = x.context === undefined || x.context === ctx.name ? ctx : named(x.context);
    const agg = home?.aggregates.find((a) => a.name === x.aggregate);
    if (!home || !agg) return;
    const write = x.forWrite ? rowScopeWriteGuard(agg)?.predicate : undefined;
    asks = [
      ...existsScopePredicates(x.aggregate, home.aggregates, x.ignoring),
      ...(write ? [write] : []),
    ].some((p) => needsCaller(p, home, named, seen));
  });
  return asks;
}
