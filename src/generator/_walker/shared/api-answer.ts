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
// its headers and a `For` its `empty:` arm.  While the read loads the element
// shows nothing.  A failed read behind a `use` handle shows its message in the
// page's place.  A page that wants to say more uses `QueryView`, or tests the
// handle (`order.isLoading`, `order.data == null`) and reads the rest null-safely.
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
import { noteFailureTest, noteWait } from "../data-access.js";
import { queryShape } from "../paged-query.js";
import { readFillingForm } from "../primitives/forms.js";
import type { WalkContext } from "../walker-core.js";
import { choosesElements, isElement } from "./cell-body.js";
import { bindWholeList } from "./whole-list.js";

type Call = Extract<ExprIR, { kind: "call" }>;

/** The `QueryView` whose `data:` arm is `expr` over the first answer it waits
 *  for, or undefined when it waits for none. */
export function viewOverAnswer(
  expr: ExprIR,
  ctx: WalkContext,
): { view: Call; deferred: boolean; handle: boolean } | undefined {
  if (ctx.target.framework !== "react") return undefined;
  const { uses, tested } = answerUsesOf(ownValues(expr, ctx), (e) => rendersItself(e, ctx));
  const first = uses.find((u) => !tested.has(readKey(u.read)));
  if (!first) {
    const record = readFillingForm(expr, ctx);
    return record && { view: viewOf(record, expr, ctx), deferred: false, handle: true };
  }
  const mine = uses.filter((u) => readKey(u.read) === readKey(first.read));
  const param = answerParam(ctx);
  const body = replaceNodes(expr, new Set(mine.map((u: AnswerUse) => u.node)), (node) =>
    standIn(param, node),
  );
  return {
    view: viewOf(first.read, body, ctx),
    deferred: mine.some((u) => u.deferred),
    handle: mine.some((u) => u.node !== u.read),
  };
}

/** The name an element binds the answer to.  A `$` cannot stand in a `.ddd` name, so it
 *  shadows nothing; the number keeps two answers in one element apart. */
const answerParam = (ctx: WalkContext): string => `$answer${ctx.lambdaParams.size}`;

/** The `QueryView` that shows `body` over what `read` answers. */
function viewOf(read: ApiRead, body: ExprIR, ctx: WalkContext): Call {
  const args: ExprIR[] = [read, { kind: "lambda", param: answerParam(ctx), body }];
  const argNames = ["of", "data"];
  if (queryShape(read, ctx).single) {
    args.push({ kind: "literal", lit: "bool", value: "true" });
    argNames.push("single");
  }
  return { kind: "call", callKind: "free", name: "QueryView", args, argNames };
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

const EVERY_ROW: ExprIR = {
  kind: "lambda",
  param: "$rows",
  body: { kind: "ref", name: "$rows", refKind: "lambda" },
};

/** `<read>.<part>` where no element waits for the answer.  Where the page tests
 *  the read itself the answer may be missing: `order.data?.status`,
 *  `(rows.data?.items ?? [])`.  In an action it is there, because the page waits. */
export function readPartValue(
  expr: ExprIR,
  ctx: WalkContext,
  emit: (e: ExprIR) => string,
): string | undefined {
  if (ctx.target.framework !== "react") return undefined;
  // The state of a list read whole is that of the request which walks its pages.
  const nameOf = (read: ApiRead): string =>
    (ctx.wholeReads?.has(readKey(read)) && queryShape(read, ctx).paged
      ? bindWholeList(read, EVERY_ROW, ctx)
      : undefined) ?? emit(read);
  const nullTest = readNullTest(expr);
  if (nullTest) {
    const read = nameOf((nullTest as { receiver: ApiRead }).receiver);
    if (nullTest.member === "error") noteFailureTest(ctx, read);
    return `(${read}.${nullTest.member} ${(expr as { op: string }).op} null)`;
  }
  if (expr.kind !== "member") return undefined;
  const own = readPart(expr);
  if (own && own.part !== "data") {
    const read = nameOf(own.read);
    if (own.part !== "isLoading") noteFailureTest(ctx, read);
    return own.part === "error" ? `${read}.error?.message` : `${read}.${own.part}`;
  }
  const read = own?.read ?? dataOf(expr.receiver);
  if (!read) return undefined;
  const there = ctx.actionTests !== undefined && !ctx.actionTests.has(readKey(read));
  const name = emit(read);
  if (there) noteWait(ctx, name, "answer");
  const shape = queryShape(read, ctx);
  if (own) {
    if (shape.paged) return there ? `${name}.data.items` : `(${name}.data?.items ?? [])`;
    return shape.single || there ? `${name}.data` : `(${name}.data ?? [])`;
  }
  // `rows.data.count` is a collection's; `rows.data.total` the page's.
  if (!shape.single && !PAGED_META_MEMBERS.has(expr.member)) return undefined;
  return `${name}.data${there ? "" : "?"}.${expr.member}`;
}

function dataOf(e: ExprIR): ApiRead | undefined {
  const part = readPart(e);
  return part?.part === "data" ? part.read : undefined;
}
