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

/** Add `of: <Agg>` to every form in `body` whose operand is an api operation. */
export function deriveApiFormOf(body: ExprIR | undefined): void {
  if (!body) return;
  walkExprDeep(body, (e) => {
    if (e.kind !== "call" || e.callKind !== "free") return;
    const kind = FORM_OPERAND_KIND[e.name];
    if (!kind) return;
    const names = e.argNames ?? [];
    if (names.includes("of")) return;
    const operand = e.args.find((_, i) => !names[i]);
    if (operand?.kind !== "call" || operand.callKind !== "page-api-op") return;
    if (!operand.pageApiOp.bare || operand.pageApiOp.kind !== kind) return;
    e.argNames = [...e.args.map((_, i) => names[i]), "of"];
    e.args.push({
      kind: "ref",
      name: operand.pageApiOp.aggregate,
      refKind: "unknown",
    });
  });
}
