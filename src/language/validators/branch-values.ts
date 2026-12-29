// What a branching expression can answer, judged against the type it has to fit.
//
// A `match`, `?:` or `??` has ONE type to the typing pass — the join of its
// branches, or one of them when they share no supertype — so asking whether
// that type fits says nothing about the other branches.  Every gate that
// compares a value with an expected type asks `misfit` instead, which judges
// each branch on its own as well as the whole.

import type { AstNode } from "langium";
import {
  type Expression,
  isBinaryChain,
  isMatchExpr,
  isParenExpr,
  isTernaryExpr,
} from "../generated/ast.js";
import { type Env, envForNode, type Ty, typeOf } from "../type-system.js";
import { type EndedNullTest, endedNullTest } from "../typing/elaborate.js";

/** One value an expression can answer.  `branch` is the source text of the
 *  branch that answers it (absent when the expression does not branch), and
 *  `nonNull` marks the left of `??`, which answers only when it is present. */
interface Answer {
  value: Expression;
  branch?: string;
  nonNull: boolean;
}

const sourceText = (node: AstNode): string =>
  (node.$cstNode?.text ?? "").replace(/\s+/g, " ").trim();

function answers(e: Expression, branch: string | undefined, nonNull: boolean): Answer[] {
  if (isParenExpr(e)) return answers(e.inner, branch, nonNull);
  const through = (v: Expression, label: string, present = nonNull): Answer[] =>
    answers(v, label, present);
  if (isTernaryExpr(e)) {
    return [e.thenExpr, e.elseExpr].flatMap((v) => through(v, sourceText(v)));
  }
  if (isMatchExpr(e)) {
    return [
      ...[...e.arms, ...e.varArms].flatMap((arm) => through(arm.value, sourceText(arm))),
      ...(e.elseExpr ? through(e.elseExpr, `else => ${sourceText(e.elseExpr)}`) : []),
    ];
  }
  if (isBinaryChain(e) && e.ops.length > 0 && e.ops.every((op) => op === "??")) {
    const operands = [e.head, ...e.rest];
    return operands.flatMap((v, i) =>
      through(v, sourceText(v), nonNull || i < operands.length - 1),
    );
  }
  return [{ value: e, ...(branch !== undefined ? { branch, nonNull } : { nonNull }) }];
}

/** The branch as written, where it is one, and the null test the value outlived. */
interface MisfitTail {
  branch?: string;
  ended?: EndedNullTest;
}

export interface Misfit {
  /** The expression that does not fit: a branch's value, or the whole. */
  node: Expression;
  type: Ty;
  /** What the message says beside the types (`misfitBranch`); absent when there is nothing. */
  branch?: MisfitTail;
}

/** Types an expression whose type depends on the declaration it is spliced
 *  into (a context-level precondition, typed once per aggregate). */
type TypeAt = (e: Expression) => Ty;

const typerOf = (value: Expression | undefined, env: Env | TypeAt): TypeAt =>
  typeof env === "function" ? env : (e) => typeOf(e, e === value ? env : envForNode(e));

/** The first way `value` fails `fits`: a branch that does not, else the value
 *  as a whole.  A type that did not resolve is skipped, since its own site
 *  reports it.  `env` types the whole; a branch is typed where it stands, so a
 *  variant arm's binding is in scope. */
export function misfit(
  value: Expression | undefined,
  env: Env | TypeAt,
  fits: (type: Ty, value: Expression) => boolean,
): Misfit | undefined {
  const typeAt = typerOf(value, env);
  // A value that never parsed is the parser's to report.
  if (!value) return undefined;
  const judge = (node: Expression, type: Ty): boolean =>
    type.kind !== "unknown" && !fits(type, node);
  /** A value that fits but for its null, read where a test of it no longer holds. */
  const tail = (node: Expression, type: Ty, branch?: string): Pick<Misfit, "branch"> => {
    const ended =
      type.kind === "optional" && fits(type.inner, node) ? endedNullTest(node) : undefined;
    if (branch === undefined && !ended) return {};
    return { branch: { ...(branch !== undefined ? { branch } : {}), ...(ended ? { ended } : {}) } };
  };
  for (const a of answers(value, undefined, false)) {
    if (a.branch === undefined) continue;
    let type = typeAt(a.value);
    if (a.nonNull && type.kind === "optional") type = type.inner;
    if (judge(a.value, type)) return { node: a.value, type, ...tail(a.value, type, a.branch) };
  }
  const type = typeAt(value);
  return judge(value, type) ? { node: value, type, ...tail(value, type) } : undefined;
}

const isBool = (t: Ty): boolean => t.kind === "primitive" && t.name === "bool";

/** {@link misfit} for a condition: every branch has to be a `bool`, and so does
 *  the whole — a condition that did not type gates nothing. */
export function notBool(value: Expression, env: Env | TypeAt): Misfit | undefined {
  const bad = misfit(value, env, isBool);
  if (bad) return bad;
  const type = typerOf(value, env)(value);
  return isBool(type) ? undefined : { node: value, type };
}
