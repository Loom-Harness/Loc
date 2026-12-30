// How an `OperationForm` handles the result of its write:
//
//   OperationForm { SalesApi.shipOrder, onResult: r => match r {
//     Order o    => toast("Shipped")
//     Rejected e => toast(e.reason)
//   } }
//
// The arms run inside the form, so the effects they may name are the form's own: `toast(<text>)`.
// The dialog closes after a success arm; an error arm leaves it open.  An arm that names page state, or any other call, is refused by the checks; the
// emitters read this plan and render only what it admits.

import type { ExprIR, PageApiOpIR, SystemIR, TypeIR, UiIR } from "../types/loom-ir.js";
import { walkExprDeep } from "../util/walk.js";
import { routedWriteOf, writeAnswersNothing } from "./awaited-result.js";

/** What an arm does in the form. */
export type FormResultEffect = { readonly kind: "toast"; readonly message: ExprIR };

/** One arm of the `match` over the write's result. */
export interface FormResultArm {
  /** The variant the arm names: the operation's own record on success, an error record otherwise. */
  readonly variant: string;
  readonly isError: boolean;
  /** The `Ok` arm: success of an operation that answers nothing. */
  readonly ok?: true;
  readonly binding?: string;
  readonly value: ExprIR;
  /** The arm's effect; absent when the arm does something a form cannot do. */
  readonly effect?: FormResultEffect;
}

export interface FormResultPlan {
  /** The lambda's parameter, the result the `match` discriminates. */
  readonly param: string;
  readonly arms: readonly FormResultArm[];
  /** The `else` arm. */
  readonly otherwise?: { readonly value: ExprIR; readonly effect?: FormResultEffect };
}

/** The effect an arm value names, or undefined when it is not one a form can run. */
function formEffectOf(value: ExprIR): FormResultEffect | undefined {
  if (value.kind !== "call" || value.callKind !== "free") return undefined;
  if (value.name === "toast" && value.args.length === 1) {
    return { kind: "toast", message: value.args[0]! };
  }
  return undefined;
}

/** The names `arm`'s message reads that the form cannot see.  The effect runs in
 *  the form's own dialog, where only the arm's binding is in scope: page state,
 *  derived values, parameters and the signed-in user are not. */
export function formArmForeignReads(arm: Pick<FormResultArm, "effect">): string[] {
  const out = new Set<string>();
  if (!arm.effect) return [];
  walkExprDeep(arm.effect.message, (e) => {
    if (e.kind !== "ref") return;
    if (e.refKind === "match-binding" || e.refKind === "lambda" || e.refKind === "enum-value")
      return;
    out.add(e.name);
  });
  return [...out];
}

/** The plan of an `onResult:` lambda, or undefined when it is not `r => match r { … }`. */
export function formResultPlanOf(onResult: ExprIR): FormResultPlan | undefined {
  if (onResult.kind !== "lambda" || onResult.body?.kind !== "match") return undefined;
  const match = onResult.body;
  if (match.subject?.kind !== "ref" || match.subject.name !== onResult.param) return undefined;
  const arms: FormResultArm[] = match.variantArms.map((arm) => {
    const effect = formEffectOf(arm.value);
    return {
      variant: arm.ok ? "Ok" : "name" in arm.varType ? String(arm.varType.name) : "",
      // A page has no context in scope, so lowering leaves `isError` unset; the success variant
      // is the aggregate the operation returns, every other variant is an error record.
      isError:
        !arm.ok &&
        (arm.isError === true ||
          !(arm.varType.kind === "entity" && arm.varType.declKind === "aggregate")),
      ...(arm.binding !== undefined ? { binding: arm.binding } : {}),
      value: arm.value,
      ...(arm.ok ? { ok: true as const } : {}),
      ...(effect ? { effect } : {}),
    };
  });
  const otherwiseEffect = match.otherwise ? formEffectOf(match.otherwise) : undefined;
  return {
    param: onResult.param,
    arms,
    ...(match.otherwise
      ? {
          otherwise: {
            value: match.otherwise,
            ...(otherwiseEffect ? { effect: otherwiseEffect } : {}),
          },
        }
      : {}),
  };
}

/** One `OperationForm { …, onResult: … }` a page or component carries. */
export interface FormResultSite {
  readonly site: string;
  /** The form's operand names an api operation (`OperationForm { SalesApi.shipOrder, … }`). */
  readonly bareOperand: boolean;
  /** The write that operand names. */
  readonly write?: PageApiOpIR;
  readonly onResult: ExprIR;
  /** Absent when the lambda is not `r => match r { … }`. */
  readonly plan?: FormResultPlan;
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

/** Every `OperationForm` of `ui` that carries an `onResult:`. */
export function formResultSitesOf(ui: UiIR): readonly FormResultSite[] {
  const out: FormResultSite[] = [];
  const scan = (site: string, body: ExprIR | undefined): void => {
    if (!body) return;
    walkExprDeep(body, (e) => {
      if (e.kind !== "call" || e.name !== "OperationForm") return;
      const at = e.argNames?.indexOf("onResult") ?? -1;
      if (at < 0) return;
      const operand = e.args.find((_, i) => !e.argNames?.[i]);
      const plan = formResultPlanOf(e.args[at]!);
      out.push({
        site,
        bareOperand:
          operand?.kind === "call" &&
          operand.callKind === "page-api-op" &&
          operand.pageApiOp.bare === true,
        ...(operand?.kind === "call" && operand.callKind === "page-api-op"
          ? { write: operand.pageApiOp }
          : {}),
        onResult: e.args[at]!,
        ...(plan ? { plan } : {}),
      });
    });
  };
  for (const p of ui.pages)
    scan(p.route ? `page ${p.name} (${p.route})` : `page ${p.name}`, p.body);
  for (const c of ui.components) scan(`component ${c.name}`, c.body);
  return out;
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
