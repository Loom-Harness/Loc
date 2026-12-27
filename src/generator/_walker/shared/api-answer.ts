// An element that shows what an api read answers, rendered once the read has
// answered:
//
//   Text { order.data.status }
//   For { each: SalesApi.listOrders(), o => … }
//
//   <>{ order.data !== undefined && ( <p>{order.data.status}</p> ) }</>
//
// The binding of the answer (a page's rows, every row for a grid, the row type)
// is the one `QueryView` makes, so the element is that view's `data:` arm.  What
// differs is the condition: a list with no rows is an answer, so a table keeps
// its headers and a `For` its `empty:` arm.  Loading and failure show nothing
// here; a page that wants to say so uses `QueryView`, or tests the handle
// (`order.isLoading`, `order.data == null`) and reads the rest null-safely.
//
// React only: the frozen frameworks refuse a call on an api.

import {
  type AnswerUse,
  type ApiRead,
  answerUsesOf,
  readKey,
  readNullTest,
  readPart,
  replaceNodes,
} from "../../../ir/plan/api-answers.js";
import { isOrgSwitchCall } from "../../../ir/plan/org-switch.js";
import { PAGED_META_MEMBERS } from "../../../ir/stdlib/generics.js";
import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { standIn } from "../../../ir/util/stand-in.js";
import { WALKER_SUB_PRIMITIVES } from "../../../util/walker-primitive-names.js";
import { queryShape } from "../paged-query.js";
import type { WalkContext } from "../walker-core.js";
import { choosesElements, isElement } from "./cell-body.js";

type Call = Extract<ExprIR, { kind: "call" }>;

/** The `QueryView` whose `data:` arm is `expr` over the first answer it waits
 *  for, or undefined when it waits for none. */
export function viewOverAnswer(
  expr: ExprIR,
  ctx: WalkContext,
): { view: Call; deferred: boolean } | undefined {
  if (ctx.target.framework !== "react") return undefined;
  const { uses, tested } = answerUsesOf(ownValues(expr, ctx), (e) => rendersItself(e, ctx));
  const first = uses.find((u) => !tested.has(readKey(u.read)));
  if (!first) return undefined;
  const mine = uses.filter((u) => readKey(u.read) === readKey(first.read));
  // A `$` cannot stand in a `.ddd` name, so the binding shadows nothing; the
  // number keeps two answers in one element apart.
  const param = `$answer${ctx.lambdaParams.size}`;
  const body = replaceNodes(expr, new Set(mine.map((u: AnswerUse) => u.node)), (node) =>
    standIn(param, node),
  );
  const args: ExprIR[] = [first.read, { kind: "lambda", param, body }];
  const argNames = ["of", "data"];
  if (queryShape(first.read, ctx).single) {
    args.push({ kind: "literal", lit: "bool", value: "true" });
    argNames.push("single");
  }
  return {
    view: { kind: "call", callKind: "free", name: "QueryView", args, argNames },
    deferred: mine.some((u) => u.deferred),
  };
}

/** The values `expr` itself renders or tests: what an element is configured
 *  with, or the condition that chooses between elements. */
function ownValues(expr: ExprIR, ctx: WalkContext): readonly ExprIR[] {
  if (isElement(expr, ctx)) {
    const call = expr as Call;
    if (isOrgSwitchCall(call)) return [];
    return call.args.filter((a, i) => !namesARead(call, call.argNames?.[i], a));
  }
  if (!choosesElements(expr, ctx)) return [expr];
  if (expr.kind === "ternary") return [expr.cond];
  if (expr.kind === "match")
    return [...(expr.subject ? [expr.subject] : []), ...expr.arms.map((a) => a.cond)];
  return [];
}

/** A slot that takes the read itself: `of:`, and a link's `href:`. */
function namesARead(call: Call, slot: string | undefined, arg: ExprIR): boolean {
  if (slot === "href") return true;
  return slot === "of" && (call.name === "QueryView" || readPart(arg) === undefined);
}

/** Is `e` walked as markup of its own, where it waits for itself?  A `Column`
 *  or a `Tab` is read by the element it stands in. */
function rendersItself(e: ExprIR, ctx: WalkContext): boolean {
  if (isElement(e, ctx)) return !WALKER_SUB_PRIMITIVES.has((e as Call).name);
  return choosesElements(e, ctx);
}

/** `<read>.<part>` where the page tests the read itself, so the answer may be
 *  missing: `order.data?.status`, `(rows.data?.items ?? [])`. */
export function readPartValue(
  expr: ExprIR,
  ctx: WalkContext,
  emit: (e: ExprIR) => string,
): string | undefined {
  if (ctx.target.framework !== "react") return undefined;
  const nullTest = readNullTest(expr);
  if (nullTest) {
    const op = (expr as { op: string }).op;
    return `(${emit(nullTest.receiver)}.${nullTest.member} ${op} null)`;
  }
  if (expr.kind !== "member") return undefined;
  const own = readPart(expr);
  if (own?.part === "error") return `${emit(own.read)}.error?.message`;
  if (own?.part === "data") return list(own.read, ctx, emit);
  const on = readPart(expr.receiver);
  if (on?.part !== "data") return undefined;
  // `rows.data.count` is a collection's; `rows.data.total` the page's.
  if (!queryShape(on.read, ctx).single && !PAGED_META_MEMBERS.has(expr.member)) return undefined;
  return `${emit(on.read)}.data?.${expr.member}`;
}

function list(read: ApiRead, ctx: WalkContext, emit: (e: ExprIR) => string): string {
  const shape = queryShape(read, ctx);
  const data = `${emit(read)}.data`;
  if (shape.paged) return `(${data}?.items ?? [])`;
  return shape.single ? data : `(${data} ?? [])`;
}
