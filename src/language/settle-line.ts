// `settle` in a `test e2e` body is a bare name statement; the validator and the
// lowerer both read it through this one predicate.

import {
  type Expression,
  isAssignOrCallStmt,
  isMemberSuffix,
  isNameRef,
  isParenExpr,
  isPostfixChain,
  type Statement,
  type TestStatement,
} from "./generated/ast.js";

/** A bare `settle` statement: no call parentheses, no assignment. */
export function isSettleLine(s: Statement | TestStatement): boolean {
  if (!isAssignOrCallStmt(s) || s.op) return false;
  const t = s.target;
  return t.head === "settle" && !t.thisRef && t.tail.length === 0 && !t.call;
}

/** True for \`settle.<member>()\`, the subject of \`expect(settle).<member>()\`. */
export function isSettleMatch(expr: Expression, member: string): boolean {
  if (!isPostfixChain(expr) || expr.suffixes.length !== 1) return false;
  const suffix = expr.suffixes[0]!;
  if (!isMemberSuffix(suffix) || !suffix.call || suffix.member !== member) return false;
  let head: Expression = expr.head;
  while (isParenExpr(head)) head = head.inner;
  return isNameRef(head) && head.name === "settle";
}
