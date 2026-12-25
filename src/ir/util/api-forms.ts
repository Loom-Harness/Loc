// A form written on an api's operation (`CreateForm { SalesApi.createOrder }`,
// `DestroyForm { SalesApi.destroyOrder }`) is the form of that operation's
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

/** What a form's operand names: the aggregate of a create or destroy, the
 *  workflow a start route runs; undefined when the operation is not the form's. */
export function formTarget(
  form: string,
  op: Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>["pageApiOp"],
): string | undefined {
  if (form === "WorkflowForm") return op.startsWorkflow;
  return op.kind === FORM_OPERAND_KIND[form] ? op.aggregate : undefined;
}

/** Add `of: <Agg>` (or `runs: <Workflow>`) to every form in `body` whose operand
 *  is an api operation. */
export function deriveApiFormOf(body: ExprIR | undefined): void {
  if (!body) return;
  walkExprDeep(body, (e) => {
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
