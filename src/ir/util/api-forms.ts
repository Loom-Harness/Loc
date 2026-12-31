// A form written on an api's operation (`CreateForm { SalesApi.createOrder }`,
// `DestroyForm { SalesApi.destroyOrder(id: id) }`) is the form of that operation's
// aggregate.  Lowering states the aggregate as the form's `of:`, so every form
// consumer reads one shape; the operand stays as the form's positional argument,
// which is how a validator tells the api spelling from a hand-written `of:`.

import type { ExprIR } from "../types/loom-ir.js";
import { walkExprDeep } from "./walk.js";

/** The operation kind each form takes as its operand. */
export const FORM_OPERAND_KIND: Readonly<Record<string, "create" | "destroy">> = {
  CreateForm: "create",
  DestroyForm: "destroy",
};

type PageApiCallExpr = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;

/** What a form's operand names: the aggregate of a create or destroy, the
 *  workflow a start route runs; undefined when the operation is not the form's.
 *  A command of the author's at the create's or the destroy's route is that
 *  aggregate's, whatever its handler does. */
export function formTarget(form: string, op: PageApiCallExpr["pageApiOp"]): string | undefined {
  if (form === "WorkflowForm") return op.startsWorkflow;
  if (form === "CreateForm" && op.creates) return op.creates;
  if (form === "DestroyForm" && op.destroys) return op.destroys;
  return op.kind === FORM_OPERAND_KIND[form] ? op.aggregate : undefined;
}

/** The api call a form names as its operand and sends through the routes module:
 *  an `OperationForm`'s write, or the author's command in a `CreateForm` or a
 *  `DestroyForm`. */
export function formOperandOf(form: ExprIR): PageApiCallExpr | undefined {
  if (form.kind !== "call") return undefined;
  if (form.name === "OperationForm") return apiOperandOf(form);
  return FORM_OPERAND_KIND[form.name] ? authoredOperandOf(form) : undefined;
}

/** The author's command a `CreateForm` or a `DestroyForm` sends. */
export function authoredOperandOf(
  form: Extract<ExprIR, { kind: "call" }>,
): PageApiCallExpr | undefined {
  const operand = apiOperandOf(form);
  return operand?.pageApiOp.kind === "route" && formTarget(form.name, operand.pageApiOp)
    ? operand
    : undefined;
}

function apiOperandOf(form: Extract<ExprIR, { kind: "call" }>): PageApiCallExpr | undefined {
  const operand = form.args.find((_, i) => !form.argNames?.[i]);
  return operand?.kind === "call" && operand.callKind === "page-api-op" ? operand : undefined;
}

/** Mark the api operand of a form as named, not sent: the form sends it, with
 *  the values the call gives (`OperationForm { SalesApi.shipOrder(id: id) }`) and
 *  the ones it asks for.  A `CreateForm` asks for everything, so a call that gives
 *  it a value stays a call, which is refused. */
function nameFormOperands(e: ExprIR): void {
  if (e.kind !== "call") return;
  const operand = apiOperandOf(e);
  if (!operand) return;
  const named =
    e.name === "OperationForm" ||
    (e.name === "DestroyForm" && formTarget(e.name, operand.pageApiOp) !== undefined) ||
    (e.name === "CreateForm" && !!operand.pageApiOp.creates && operand.args.length === 0);
  if (named) operand.pageApiOp.bare = true;
}

/** Add `of: <Agg>` (or `runs: <Workflow>`) to every form in `body` whose operand
 *  is an api operation. */
export function deriveApiFormOf(body: ExprIR | undefined): void {
  if (!body) return;
  walkExprDeep(body, (e) => {
    nameFormOperands(e);
    if (e.kind !== "call" || e.callKind !== "free") return;
    const kind = FORM_OPERAND_KIND[e.name];
    if (!kind && e.name !== "WorkflowForm") return;
    const names = e.argNames ?? [];
    const slot = kind ? "of" : "runs";
    if (names.includes(slot)) return;
    const operand = e.args.find((_, i) => !names[i]);
    if (operand?.kind !== "call" || operand.callKind !== "page-api-op") return;
    const target = formTarget(e.name, operand.pageApiOp);
    if (!operand.pageApiOp.bare || target === undefined) return;
    e.argNames = [...e.args.map((_, i) => names[i]), slot];
    e.args.push({ kind: "ref", name: target, refKind: "unknown" });
  });
}
