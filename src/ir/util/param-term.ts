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
import { nullComparison } from "./comparison-operands.js";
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

/** A chain of one operator, cut at its first null test of a parameter. */
export interface GuardedChain {
  readonly op: "&&" | "||";
  /** What stands ahead of the test, in order. */
  readonly before: readonly ExprIR[];
  /** `text == null` in an `or`, `text != null` in an `and`. */
  readonly test: ExprIR;
  /** What follows it.  Reached only where the parameter is present. */
  readonly rest: ExprIR;
}

/** The chain `e` as the condition that guards an absent parameter, or undefined
 *  when it holds none.  A query's operands are built in the host language, so an
 *  operand behind the test (`text.toLower()`) is built only where the test lets it
 *  be read: a renderer writes `test ? … : rest`, not two operands. */
export function guardedChain(e: ExprIR): GuardedChain | undefined {
  const inner = unwrapped(e);
  if (inner.kind !== "binary" || (inner.op !== "&&" && inner.op !== "||")) return undefined;
  const { op } = inner;
  const terms: ExprIR[] = [];
  const visit = (n: ExprIR): void => {
    const x = unwrapped(n);
    if (x.kind === "binary" && x.op === op) {
      visit(x.left);
      visit(x.right);
    } else terms.push(x);
  };
  visit(inner);
  const guards = (t: ExprIR): boolean =>
    t.kind === "binary" &&
    isParamTerm(t) &&
    nullComparison(t.op, t.left, t.right)?.negated === (op === "&&");
  const at = terms.slice(0, -1).findIndex(guards);
  if (at < 0) return undefined;
  const join = (left: ExprIR, right: ExprIR): ExprIR => ({ ...inner, left, right });
  return {
    op,
    before: terms.slice(0, at),
    test: terms[at]!,
    rest: terms.slice(at + 1).reduce(join),
  };
}
