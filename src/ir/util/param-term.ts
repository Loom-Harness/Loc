// A query-predicate leaf that reads no column: it compares parameters,
// literals and enum values (`type == null`), or is a `bool` parameter on its
// own.  Its truth is fixed for one call, so a renderer decides it in the host
// language and the query takes a constant TRUE or FALSE — which is what lets
// one `where` make a filter optional:
//
//   (type == null || this.type == type)
//
// One definition, read by the queryability gate, both node query renderers and
// the frozen-target refusal.

import type { ExprIR } from "../types/loom-ir.js";
import { walkExprDeep } from "./walk.js";

const COMPARE_OPS: ReadonlySet<string> = new Set(["==", "!=", "<", "<=", ">", ">="]);
const VALUE_REFS: ReadonlySet<string> = new Set(["param", "let", "enum-value"]);
const VALUE_KINDS: ReadonlySet<ExprIR["kind"]> = new Set(["literal", "paren", "ref"]);

const unwrapped = (e: ExprIR): ExprIR => (e.kind === "paren" ? unwrapped(e.inner) : e);

/** `e` is built of literals and value refs only, and how many are parameters. */
function parameterReads(e: ExprIR): { onlyValues: boolean; params: number } {
  let onlyValues = true;
  let params = 0;
  walkExprDeep(e, (n) => {
    if (!VALUE_KINDS.has(n.kind)) onlyValues = false;
    else if (n.kind === "ref") {
      if (!VALUE_REFS.has(n.refKind)) onlyValues = false;
      else if (n.refKind === "param") params++;
    }
  });
  return { onlyValues, params };
}

/** Is `e` a predicate leaf decided by the parameters alone? */
export function isParamTerm(e: ExprIR): boolean {
  const inner = unwrapped(e);
  if (inner.kind === "ref") {
    const type = inner.type?.kind === "optional" ? inner.type.inner : inner.type;
    return inner.refKind === "param" && type?.kind === "primitive" && type.name === "bool";
  }
  if (inner.kind !== "binary" || !COMPARE_OPS.has(inner.op)) return false;
  const left = parameterReads(inner.left);
  const right = parameterReads(inner.right);
  return left.onlyValues && right.onlyValues && left.params + right.params > 0;
}

/** Does any leaf of the predicate `e` read the parameters alone?  Only
 *  predicate positions are leaves: the `d` of `this.open == d` is an operand
 *  of a column comparison, not a condition of its own. */
export function hasParamTerm(e: ExprIR): boolean {
  if (isParamTerm(e)) return true;
  if (e.kind === "paren") return hasParamTerm(e.inner);
  if (e.kind === "unary") return e.op === "!" && hasParamTerm(e.operand);
  if (e.kind === "exists") return hasParamTerm(e.where);
  if (e.kind !== "binary" || (e.op !== "&&" && e.op !== "||")) return false;
  return hasParamTerm(e.left) || hasParamTerm(e.right);
}
