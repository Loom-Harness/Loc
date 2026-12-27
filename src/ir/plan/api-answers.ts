// Where a page, component or store uses what an api read answers.
//
//   use order = SalesApi.getOrderById(id: id)
//   Text { order.data.status }                    the answer, through the handle
//   For { each: SalesApi.listOrders(), o => … }   the answer, straight from the read
//   order.isLoading, order.data == null           a test of the read itself
//
// The language types a read as its answer.  The frontend holds a query, which
// has no answer until the server has replied, so every use of one needs a place
// that waits: an element of a body does (the renderer shows it once the read has
// answered), a `derived`, a page title, a `state` default and an `action` do not
// (`loom.api-answer-out-of-place`).

import type { ExprIR } from "../types/loom-ir.js";
import { mapExprChildren, walkExprChildren } from "../util/walk.js";

/** An api read a ui makes. */
export type ApiRead = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;
type Member = Extract<ExprIR, { kind: "member" }>;

/** The parts of a handle that speak of the read and not of its answer. */
const READ_STATE: ReadonlySet<string> = new Set(["isLoading", "isError", "error"]);

/** Is `e` a read whose answer a page can show?  A permission probe
 *  (`can SalesApi.shipOrder(…)`) answers "no" until it has replied, so its
 *  uses wait for nothing. */
export function isApiRead(e: ExprIR): e is ApiRead {
  return (
    e.kind === "call" &&
    e.callKind === "page-api-op" &&
    !e.pageApiOp.bare &&
    e.pageApiOp.kind !== "gateProbe" &&
    e.pageApiOp.method.toUpperCase() === "GET"
  );
}

/** `<read>.<part>` of a handle. */
export function readPart(e: ExprIR): { read: ApiRead; part: string } | undefined {
  if (e.kind === "paren") return readPart(e.inner);
  if (e.kind !== "member" || !isApiRead(e.receiver)) return undefined;
  return e.member === "data" || READ_STATE.has(e.member)
    ? { read: e.receiver, part: e.member }
    : undefined;
}

/** `<read>.data == null`, `<read>.error != null`: the part that is tested. */
export function readNullTest(e: ExprIR): Member | undefined {
  if (e.kind !== "binary" || (e.op !== "==" && e.op !== "!=")) return undefined;
  const isNull = (x: ExprIR) => x.kind === "literal" && x.lit === "null";
  const tested = isNull(e.right) ? e.left : isNull(e.left) ? e.right : undefined;
  const part = tested?.kind === "paren" ? tested.inner : tested;
  return part?.kind === "member" && readPart(part) ? part : undefined;
}

/** One place an answer is used. */
export interface AnswerUse {
  readonly read: ApiRead;
  /** The expression that stands for the answer: `<read>.data`, or the read. */
  readonly node: ExprIR;
  /** It stands in a lambda or an action's arguments, which run later. */
  readonly deferred: boolean;
}

/** The answers `roots` use, and the reads whose state they test themselves.
 *  `skip` leaves a subtree out. */
export function answerUsesOf(
  roots: readonly ExprIR[],
  skip: (e: ExprIR) => boolean = () => false,
): { uses: AnswerUse[]; tested: ReadonlySet<string> } {
  const uses: AnswerUse[] = [];
  const tested = new Set<string>();
  const visit = (e: ExprIR, deferred: boolean): void => {
    if (skip(e)) return;
    const nullTested = readNullTest(e);
    if (nullTested) {
      tested.add(readKey((nullTested as { receiver: ApiRead }).receiver));
      return;
    }
    const part = e.kind === "member" ? readPart(e) : undefined;
    if (part && part.part !== "data") {
      tested.add(readKey(part.read));
      return;
    }
    if (part || isApiRead(e)) {
      uses.push({ read: part?.read ?? (e as ApiRead), node: e, deferred });
      return;
    }
    const later = deferred || e.kind === "lambda" || e.kind === "action-ref";
    if (e.kind === "action-ref") for (const a of e.callArgs ?? []) visit(a, later);
    walkExprChildren(e, { expr: (c) => visit(c, later) });
  };
  for (const r of roots) visit(r, false);
  return { uses, tested };
}

/** Two reads of one operation with the same arguments are one read. */
export function readKey(read: ApiRead): string {
  return JSON.stringify([read.pageApiOp.apiName, read.pageApiOp.operationId, read.args], (k, v) =>
    k === "origin" ? undefined : v,
  );
}

/** `e` with each expression in `nodes` replaced by `by(node)`. */
export function replaceNodes(
  e: ExprIR,
  nodes: ReadonlySet<ExprIR>,
  by: (node: ExprIR) => ExprIR,
): ExprIR {
  if (nodes.has(e)) return by(e);
  const next = (c: ExprIR) => replaceNodes(c, nodes, by);
  if (e.kind === "action-ref" && e.callArgs) return { ...e, callArgs: e.callArgs.map(next) };
  return mapExprChildren(e, next);
}
