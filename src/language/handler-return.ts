// Where a `commandHandler` / `queryHandler` body may `return`.
//
// A handler answers its value once, after the body has run, so a `return` is
// the last top-level statement — with one more shape, the single-row read:
//
//   if let o = Orders.find(OrdersByCode(code)) {
//     return o
//   } else {
//     notFound
//   }
//
// as the body's last statement — and one that answers from every branch of a
// last `if let … else` or `match` (`terminalReturns`).  The `else` cannot fall through (it ends in
// `notFound` or `fail`), so the shape is a guard: the lookup binds `o` or
// answers the 404 (the declared error), and the handler then answers `o`.  Lowering reads it exactly that way
// (`lowerHandlerBody`), and the validator refuses every other placement
// (`loom.handler-return-not-last`) — a `return` anywhere else would not stop
// the statements after it.
//
// A `fail` does stop them: it rolls the body back, so it may stand in any
// block (`isEarlyFail`).  Only a `fail` in one of the positions above is the
// body's own answer.

import type { AstNode } from "langium";
import { hasEmptyEnumElse } from "./enum-match.js";
import {
  type IfLetStmt,
  isCommandHandler,
  isIfLetStmt,
  isLambda,
  isMatchStmt,
  isNotFoundStmt,
  isQueryHandler,
  isReturnStmt,
  isWorkflowCreateDecl,
  type MatchStmt,
  type ReturnStmt,
  type Statement,
} from "./generated/ast.js";

/** A `fail <Error>` / `fail v` statement: a `ReturnStmt` answering a declared
 *  error. */
function isFail(s: AstNode | undefined): s is ReturnStmt {
  return isReturnStmt(s) && s.fail;
}

/** The body of the workflow `create` or handler `node` sits in. */
function entryBodyOf(node: AstNode): readonly Statement[] | undefined {
  for (let c = node.$container; c; c = c.$container) {
    if (isWorkflowCreateDecl(c) || isCommandHandler(c) || isQueryHandler(c)) return c.body;
    if (isLambda(c)) return undefined;
  }
  return undefined;
}

/** True for a `fail` that ends the body ahead of the body's own answer: any
 *  one that is neither the body's last statement nor the tail of a terminal
 *  `match` arm (`terminalReturns`). */
export function isEarlyFail(s: Statement): boolean {
  if (!isFail(s)) return false;
  const body = entryBodyOf(s);
  if (!body || body.at(-1) === s) return false;
  return !terminalReturns(body)?.returns.includes(s);
}

/** The guard a handler body ends in, when it does: its last statement is an
 *  `if let` whose then-branch is exactly `return <expr>` and whose `else` ends
 *  in `notFound` or `fail`. */
export function handlerReturnGuard(
  body: readonly Statement[],
): { ifLet: IfLetStmt; ret: ReturnStmt } | undefined {
  const last = body[body.length - 1];
  if (!isIfLetStmt(last)) return undefined;
  const ret = last.thenBody[0];
  if (last.thenBody.length !== 1 || !isReturnStmt(ret)) return undefined;
  const elseLast = last.elseBody[last.elseBody.length - 1];
  if (!isNotFoundStmt(elseLast) && !isFail(elseLast)) return undefined;
  return { ifLet: last, ret };
}

/** The `return` / `fail` statements a handler body may answer with: its last
 *  top-level statement, or the return of a trailing {@link handlerReturnGuard}. */
export function allowedHandlerReturns(body: readonly Statement[]): Set<ReturnStmt> {
  const out = new Set<ReturnStmt>();
  const last = body[body.length - 1];
  if (isReturnStmt(last)) out.add(last);
  const guard = handlerReturnGuard(body);
  if (guard) out.add(guard.ret);
  return out;
}

/** True when `node` sits inside a statement `match` (an arm or its `else`)
 *  of its own body — a block-bodied lambda between the two starts a body of
 *  its own.  A `return` there is refused with the `#match-arm` wording: an arm
 *  runs statements, and the body answers once, after the `match`. */
export function inMatchArm(node: AstNode): boolean {
  for (let c = node.$container; c; c = c.$container) {
    if (isMatchStmt(c)) return true;
    if (isLambda(c)) return false;
  }
  return false;
}

/** The last statement of a body that answers from its branches: a statement
 *  `match` whose every arm (and `else`, when present) ends in `return <expr>`
 *  or `notFound`, or an `if let … else` whose branches each end in `return`,
 *  `notFound` or `fail`, one of them at least in `return`:
 *
 *    if let old = Order.findBy(key: key) { return old.id }
 *    else { let made = Order.create(key: key)  return made.id }
 *
 *  Each `return` reads its own branch's lets, by ordinary scoping.  The body
 *  answers once, after the statement: lowering keeps the branches' statements
 *  and answers a value `match` over the same subject whose arms are the
 *  returned values.  `returns` are the branches' trailing returns. */
export type TerminalReturns =
  | { kind: "match"; match: MatchStmt; returns: ReturnStmt[] }
  | {
      kind: "if-let";
      ifLet: IfLetStmt;
      /** The then-branch's return, absent when the branch ends the body. */
      hit?: ReturnStmt;
      /** The `else`'s. */
      miss?: ReturnStmt;
      returns: ReturnStmt[];
    };

export function terminalReturns(body: readonly Statement[]): TerminalReturns | undefined {
  const last = body[body.length - 1];
  if (isIfLetStmt(last)) {
    const ends = (b: readonly Statement[]): boolean =>
      isReturnStmt(b.at(-1)) || isNotFoundStmt(b.at(-1));
    const answer = (b: readonly Statement[]): ReturnStmt | undefined => {
      const tail = b.at(-1);
      return isReturnStmt(tail) && !tail.fail ? tail : undefined;
    };
    if (!ends(last.thenBody) || !ends(last.elseBody)) return undefined;
    const hit = answer(last.thenBody);
    const miss = answer(last.elseBody);
    const returns = [hit, miss].filter((r) => r !== undefined);
    return returns.length > 0
      ? {
          kind: "if-let",
          ifLet: last,
          ...(hit ? { hit } : {}),
          ...(miss ? { miss } : {}),
          returns,
        }
      : undefined;
  }
  if (!isMatchStmt(last) || last.varArms.length === 0) return undefined;
  const branches = [
    ...last.varArms.map((a) => a.body),
    ...(last.elseBody.length > 0 || hasEmptyEnumElse(last) ? [last.elseBody] : []),
  ];
  const returns: ReturnStmt[] = [];
  for (const b of branches) {
    const tail = b[b.length - 1];
    if (isReturnStmt(tail)) returns.push(tail);
    else if (!isNotFoundStmt(tail)) return undefined;
  }
  return returns.length > 0 ? { kind: "match", match: last, returns } : undefined;
}
