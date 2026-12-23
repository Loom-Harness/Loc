// The `ignoring …` clause of a query-time projection.
//
// The clause follows the `where` expression, and a postfix chain
// (`MemberStatus.active`, `a.b.c`, `Money.of(1)`) admits a trailing
// `ignoring` of its own, so the parser hands the clause to the LAST chain of
// the `where` slot whenever that slot ends in one.  A `where` slot reads no
// repository, so such a clause can only be the projection's.  Lowering and
// the placement validator both ask here, so what one accepts the other reads.

import {
  type Expression,
  isBinaryChain,
  isExistsExpr,
  isPostfixChain,
  isTernaryExpr,
  isUnaryExpr,
  type PostfixChain,
  type Projection,
} from "./generated/ast.js";

interface BypassClause {
  readonly bypassAll?: boolean;
  readonly bypass?: string[];
}

function carries(clause: BypassClause): boolean {
  return clause.bypassAll === true || (clause.bypass?.length ?? 0) > 0;
}

/** The chain `expr` ends in, when that chain took an `ignoring` clause.  Only
 *  forms with no closing token are descended: a chain inside `( … )` is not at
 *  the end of the slot, and its clause stays misplaced. */
function trailingBypassChain(expr: Expression | undefined): PostfixChain | undefined {
  if (!expr) return undefined;
  if (isPostfixChain(expr)) return carries(expr) ? expr : undefined;
  if (isBinaryChain(expr)) return trailingBypassChain(expr.rest.at(-1));
  if (isUnaryExpr(expr)) return trailingBypassChain(expr.operand);
  if (isTernaryExpr(expr)) return trailingBypassChain(expr.elseExpr);
  if (isExistsExpr(expr)) return trailingBypassChain(expr.where);
  return undefined;
}

/** The chain holding this projection's own clause, if the parser gave it to
 *  one.  A projection that also writes the clause in its own slot keeps that
 *  one, and the chain's stays misplaced. */
export function projectionBypassCarrier(p: Projection): PostfixChain | undefined {
  return carries(p) ? undefined : trailingBypassChain(p.filter);
}

/** The projection's `ignoring` clause, wherever the parser attached it. */
export function projectionBypass(p: Projection): BypassClause {
  return projectionBypassCarrier(p) ?? p;
}
