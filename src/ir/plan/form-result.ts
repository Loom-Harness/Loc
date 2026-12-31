// How an `OperationForm` handles the result of its write:
//
//   OperationForm { SalesApi.shipOrder(id: id), onResult: r => match r {
//     Order o    => toast("Shipped")
//     Rejected e => toast(e.reason)
//   } }
//
// The arms run inside the form, so the effects they may name are the form's own: `toast(<text>)`.
// The dialog closes after a success arm; an error arm leaves it open.  An arm that names page state, or any other call, is refused by the checks; the
// emitters read this plan and render only what it admits.

import type { ExprIR, PageApiOpIR, TypeIR, UiIR } from "../types/loom-ir.js";
import { walkExprDeep } from "../util/walk.js";

/** What an arm does in the form. */
export type FormResultEffect = { readonly kind: "toast"; readonly message: ExprIR };

/** One arm of the `match` over the write's result. */
export interface FormResultArm {
  /** The variant the arm names: what the write answers on success, an error record otherwise. */
  readonly variant: string;
  readonly type: TypeIR;
  /** An id or a scalar, which crosses the result union as `{ type, value }`. */
  readonly carried: boolean;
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

/** A write fails with a declared `error`; anything else it answers is its success. */
export const isErrorVariant = (t: TypeIR): boolean => t.kind === "entity" && t.declKind === "error";

/** A variant as the model spells it. */
export const variantLabel = (t: TypeIR): string =>
  t.kind === "id" ? `${t.targetName} id` : "name" in t ? String(t.name) : t.kind;

/** The plan of an `onResult:` lambda, or undefined when it is not `r => match r { … }`. */
export function formResultPlanOf(onResult: ExprIR): FormResultPlan | undefined {
  if (onResult.kind !== "lambda" || onResult.body?.kind !== "match") return undefined;
  const match = onResult.body;
  if (match.subject?.kind !== "ref" || match.subject.name !== onResult.param) return undefined;
  const arms: FormResultArm[] = match.variantArms.map((arm) => {
    const effect = formEffectOf(arm.value);
    return {
      variant: arm.ok ? "Ok" : variantLabel(arm.varType),
      type: arm.varType,
      carried: arm.varType.kind !== "entity" && arm.varType.kind !== "valueobject",
      isError: !arm.ok && isErrorVariant(arm.varType),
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
  /** The form's operand names an api operation (`OperationForm { SalesApi.shipOrder(id: id), … }`). */
  readonly bareOperand: boolean;
  /** The write that operand names. */
  readonly write?: PageApiOpIR;
  readonly onResult: ExprIR;
  /** Absent when the lambda is not `r => match r { … }`. */
  readonly plan?: FormResultPlan;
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
