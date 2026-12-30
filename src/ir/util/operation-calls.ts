// The calls of a sibling operation (`lift(q)`, `this.lift(q)`) or of an operation of a part
// (`l.change(q)`) in the body of an operation or a `create`.

import type { AggregateIR, ExprIR, OperationIR, StmtIR } from "../types/loom-ir.js";
import { exprUsesCurrentUser } from "../types/queries.js";
import { operationBodyUsesCurrentUser, operationGates } from "./op-gates.js";
import { walkExprChildren, walkExprDeep, walkStmtChildren, walkStmtsDeep } from "./walk.js";

export type CallStmt = Extract<StmtIR, { kind: "call" }>;
export type CallExpr = Extract<
  ExprIR,
  { kind: "call"; callKind: "private-operation" | "part-operation" }
>;
export type OpCall = CallStmt | CallExpr;

export const isOpCallStmt = (s: StmtIR): s is CallStmt =>
  s.kind === "call" && s.target === "private-operation";
export const isOpCallExpr = (e: ExprIR): e is CallExpr =>
  e.kind === "call" && (e.callKind === "private-operation" || e.callKind === "part-operation");

/** What a called operation is known by among the bodies of its aggregate: `change`, or
 *  `Line.change` for one a part declares. */
export const calledKey = ({ part, name }: { part?: string | undefined; name: string }): string =>
  part === undefined ? name : `${part}.${name}`;

/** Whether evaluating `e` runs an operation, which may put another part where one stood. */
export function runsOperation(e: ExprIR): boolean {
  let runs = false;
  walkExprDeep(e, (n) => {
    runs ||= isOpCallExpr(n);
  });
  return runs;
}

/** The operation calls of `s`, each with whether it runs whenever `s` does. */
export function callsOf(s: StmtIR): { call: OpCall; always: boolean }[] {
  const out: { call: OpCall; always: boolean }[] = [];
  const inExpr = (e: ExprIR, always: boolean): void => {
    if (isOpCallExpr(e)) out.push({ call: e, always });
    const choice =
      e.kind === "ternary" ||
      e.kind === "match" ||
      e.kind === "coalesce" ||
      e.kind === "lambda" ||
      (e.kind === "binary" && (e.op === "&&" || e.op === "||"));
    walkExprChildren(e, {
      expr: (c) => inExpr(c, always && !choice),
      stmt: (n) => inStmt(n, false),
    });
  };
  const inStmt = (n: StmtIR, always: boolean): void => {
    if (isOpCallStmt(n)) out.push({ call: n, always });
    // The iterable, the condition and the subject of a nested body run as the statement does.
    walkStmtChildren(
      n,
      (e) => inExpr(e, always),
      (inner) => inStmt(inner, false),
    );
  };
  inStmt(s, true);
  return out;
}

/** Whether `s` may end the body it stands in. */
export function mayEnd(s: StmtIR): boolean {
  let ends = false;
  walkStmtsDeep(s, (n) => {
    if (n.kind === "return") ends = true;
  });
  return ends;
}

/** Whether `op` of `agg` is handed the caller: its body reads them, or it is hand-written and
 *  may call another operation whose `requires` does. */
export const operationTakesCaller = (
  op: OperationIR,
  agg: Pick<AggregateIR, "operations">,
): boolean =>
  operationBodyUsesCurrentUser(op) ||
  (op.extern &&
    agg.operations.some(
      (o) => o.name !== op.name && operationGates(o).some((g) => exprUsesCurrentUser(g.expr)),
    ));
