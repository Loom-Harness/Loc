// What `OperationForm { <Api>.<write>(<given>) }` sends and asks for.
//
// One rule for every form of a routed write (D-FORM-BINDS-ACTION): the form
// shows the fields of the record the route sends, and a value given in the call
// is sent and not asked.  The fields are read off the route (`routedWriteOf`),
// never off the handler's body, so a handler that does more than one thing has
// the same form as one that does not.

import type { AggregateIR, BoundedContextIR, ExprIR, SystemIR } from "../types/loom-ir.js";
import { operationCallName, routeSlot } from "../util/api-surface.js";
import { handlerAction } from "../util/handler-action.js";
import { declaresMask } from "../util/mask-of.js";
import { maskedPatchParams } from "../util/op-gates.js";
import { commandOperation } from "../util/operation-shape.js";
import { responseMaskPlan } from "../util/response-wire.js";
import { routedWriteOf } from "./awaited-result.js";
import type { E2eOperation } from "./e2e-calls.js";

type Declared = Pick<SystemIR, "subdomains" | "apis">;
type PageApiCallExpr = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;

/** The write an `OperationForm`'s operand names, and what its form does with
 *  the write's fields. */
export interface FormWrite {
  readonly write: E2eOperation;
  /** The aggregate whose record the write names in its `id: X id`: the form
   *  prefills from the record of it the page holds. */
  readonly subject?: AggregateIR;
  /** Fields the form never prefills: a masked field of `subject`.  The record
   *  answers it `null` to a caller who may not read it, and a prefilled `null`
   *  sent back would overwrite the stored value unseen. */
  readonly unfilled: readonly string[];
  /** Fields the form leaves out: the masked keys of a merge-patch update, which
   *  the server keeps when they are absent.  Only where the handler is that one
   *  action. */
  readonly leftOut: readonly string[];
}

/** The form write `op` names; undefined when it is no routed write. */
export function formWriteOf(
  sys: Declared,
  op: PageApiCallExpr["pageApiOp"],
): FormWrite | undefined {
  const write = routedWriteOf(sys, op);
  if (!write) return undefined;
  const id = write.params.find((p) => p.name === "id")?.type;
  const target = id?.kind === "id" ? id.targetName : undefined;
  const subject = write.context.aggregates.find((a) => a.name === target);
  const action = write.routed && handlerAction(write.routed.handler, write.context);
  const patched = action?.kind === "operation" ? maskedPatchParams(action.operation) : new Set();
  return {
    write,
    ...(subject ? { subject } : {}),
    unfilled: subject ? maskedNames(write.context, subject) : [],
    leftOut: write.params.filter((p) => patched.has(p.name)).map((p) => p.name),
  };
}

/** The fields of `agg` a caller may be shown as `null`, each masked itself or
 *  holding a part with a masked field, as declared and as its response record
 *  names them. */
function maskedNames(ctx: BoundedContextIR, agg: AggregateIR): string[] {
  const plan = responseMaskPlan(ctx.payloads, agg, agg.parts);
  return [
    ...new Set([
      ...agg.fields.filter(declaresMask).map((f) => f.name),
      ...(plan?.fields ?? []).map((f) => f.name),
      ...(plan?.nested ?? []).map((n) => n.name),
    ]),
  ];
}

/** Whether the form of `call` takes its record from the page's `:id` though the
 *  call gives none: an aggregate's operation named with nothing given, served at
 *  that operation's own address.  What its handler's body holds does not decide
 *  it. */
export function takesPageId(sys: Declared, call: PageApiCallExpr): boolean {
  const op = call.pageApiOp;
  if (!op.bare || call.args.length > 0) return false;
  if (op.kind === "operation") return true;
  const write = routedWriteOf(sys, op);
  if (!write) return false;
  const { aggregates, repositories } = write.context;
  return aggregates.some((agg) =>
    agg.operations.some((o) => {
      const repo = repositories.find((r) => r.aggregateName === agg.name);
      const shape = commandOperation(agg, repo, o, undefined);
      return (
        !!shape &&
        (write.id === o.name || write.id === operationCallName(shape)) &&
        routeSlot(shape.method, shape.path) === routeSlot(write.method, write.path)
      );
    }),
  );
}
