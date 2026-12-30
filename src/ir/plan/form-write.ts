// What `OperationForm { <Api>.<write>(<given>) }` sends and asks for.
//
// One rule for every form of a routed write (D-FORM-BINDS-ACTION): the form
// shows the fields of the record the route sends, and a value given in the call
// is sent and not asked.  The fields are read off the route (`routedWriteOf`),
// never off the handler's body, so a handler that does more than one thing has
// the same form as one that does not.

import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  PageApiOpIR,
  SystemIR,
  TypeIR,
  UiIR,
} from "../types/loom-ir.js";
import { operationCallName, routeSlot } from "../util/api-surface.js";
import { declaresMask } from "../util/mask-of.js";
import { commandOperation } from "../util/operation-shape.js";
import { responseMaskPlan } from "../util/response-wire.js";
import { walkExprDeep } from "../util/walk.js";
import { routedWriteOf, writeAnswersNothing } from "./awaited-result.js";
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
   *  sent back would overwrite the stored value unseen.  It is asked for: a
   *  record's own route requires every field, and only the update an aggregate's
   *  module has a hook for keeps a field its body leaves out. */
  readonly unfilled: readonly string[];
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
  return {
    write,
    ...(subject ? { subject } : {}),
    unfilled: subject ? maskedNames(write.context, subject) : [],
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

/** Whether the write a form sends answers nothing, so its `onResult:` matches
 *  the outcome (`Ok`). */
export function formAnswersNothing(
  sys: Pick<SystemIR, "subdomains" | "apis">,
  op: PageApiOpIR,
): boolean {
  if (op.kind === "operation") return writeAnswersNothing(sys, op.aggregate, op.verb);
  return routedWriteOf(sys, op)?.answer.body === "none";
}

/** One `OperationForm { <Api>.<write> }` whose write answers `T or E` and that
 *  carries no `onResult:`: the error variants would be dropped. */
export interface UnmatchedFormSite {
  readonly site: string;
  readonly api: string;
  readonly operation: string;
  /** The written result union (`Order or Rejected`). */
  readonly result: string;
  /** The error variants left unmatched. */
  readonly errors: readonly string[];
}

/** Every api-write form of `ui` whose result has error variants and no `onResult:`. */
export function unmatchedApiFormsOf(
  ui: UiIR,
  sys: Pick<SystemIR, "subdomains" | "apis">,
): readonly UnmatchedFormSite[] {
  const out: UnmatchedFormSite[] = [];
  const scan = (site: string, body: ExprIR | undefined): void => {
    if (!body) return;
    walkExprDeep(body, (e) => {
      if (e.kind !== "call" || e.name !== "OperationForm") return;
      if ((e.argNames?.indexOf("onResult") ?? -1) >= 0) return;
      const operand = e.args.find((_, i) => !e.argNames?.[i]);
      if (operand?.kind !== "call" || operand.callKind !== "page-api-op") return;
      const op = operand.pageApiOp;
      if (op.bare !== true) return;
      const result =
        op.kind === "operation"
          ? operationResult(sys, op.aggregate, op.verb)
          : routedWriteOf(sys, op)?.answer.type;
      if (result?.kind !== "union") return;
      const names = result.variants.map(variantLabel);
      const errors = result.variants
        .filter((v) => !(v.kind === "entity" && v.declKind === "aggregate"))
        .map(variantLabel);
      if (errors.length === 0) return;
      out.push({
        site,
        api: op.apiName,
        operation: op.operationId,
        result: names.join(" or "),
        errors,
      });
    });
  };
  for (const p of ui.pages)
    scan(p.route ? `page ${p.name} (${p.route})` : `page ${p.name}`, p.body);
  for (const c of ui.components) scan(`component ${c.name}`, c.body);
  return out;
}

function operationResult(
  sys: Pick<SystemIR, "subdomains">,
  aggregate: string,
  operation: string,
): TypeIR | undefined {
  for (const sd of sys.subdomains)
    for (const c of sd.contexts)
      for (const a of c.aggregates)
        if (a.name === aggregate) return a.operations.find((o) => o.name === operation)?.returnType;
  return undefined;
}

function variantLabel(t: TypeIR): string {
  return "name" in t ? String(t.name) : t.kind;
}
