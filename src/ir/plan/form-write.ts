// What `OperationForm { <Api>.<write>(<given>) }` sends and asks for.
//
// One rule for every form of a routed write (D-FORM-BINDS-ACTION): the form
// shows the fields of the record the route sends, and a value given in the call
// is sent and not asked.  The fields are read off the route (`routedWriteOf`),
// never off the handler's body, so a handler that does more than one thing has
// the same form as one that does not.

import { variantTag } from "../stdlib/unions.js";
import type {
  ExprIR,
  PageApiFormSubject,
  PageApiOpIR,
  PageApiSent,
  SystemIR,
  TypeIR,
  UiIR,
} from "../types/loom-ir.js";
import { formOperandOf } from "../util/api-forms.js";
import { storedParams } from "../util/same-value-type.js";
import { walkExprDeep } from "../util/walk.js";
import { routedWriteOf, writeAnswersNothing } from "./awaited-result.js";
import type { E2eOperation } from "./e2e-calls.js";
import { isErrorVariant, variantLabel } from "./form-result.js";

type Declared = Pick<SystemIR, "subdomains" | "apis">;
type PageApiCallExpr = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;

/** The write an `OperationForm`'s operand names, and what its form does with
 *  the write's fields. */
export interface FormWrite {
  readonly write: E2eOperation;
  /** The fields that name the record the write changes: its `id: X id`, else the
   *  ids in its path.  The form prefills from the record they name, when the page
   *  holds it. */
  readonly subjects: readonly PageApiFormSubject[];
  /** The fields that change a stored field of that record, by name and type. */
  readonly stored: readonly string[];
  /** The request record the route sends. */
  readonly record?: string;
}

/** The form write `op` names; undefined when it is no routed write. */
export function formWriteOf(
  sys: Declared,
  op: PageApiCallExpr["pageApiOp"],
): FormWrite | undefined {
  const write = routedWriteOf(sys, op);
  if (!write) return undefined;
  const ids = write.params.flatMap((p) =>
    p.type.kind === "id" ? [{ param: p.name, aggregate: p.type.targetName, in: p.source }] : [],
  );
  const own = ids.filter((p) => p.param === "id");
  const subjects = (own.length > 0 ? own : ids.filter((p) => p.in === "path")).map(
    ({ param, aggregate }) => ({ param, aggregate }),
  );
  const named = new Set(subjects.map((s) => s.aggregate));
  const fields = write.context.aggregates.flatMap((a) => (named.has(a.name) ? a.fields : []));
  const binding = write.routed?.route.binding;
  return {
    write,
    subjects,
    stored: storedParams(fields, write.params),
    ...(binding?.kind === "send" ? { record: binding.record } : {}),
  };
}

/** How a create's answer names the record it created. */
export interface CreatedId {
  /** The variant that carries the id, when the write answers `T or E`. */
  readonly tag?: string;
}

/** The id of the new `aggregate` in what its create answers: `X id`, alone or as
 *  the one success of `X id or E`; undefined when the answer names no record. */
export function createdIdOf(
  sent: Pick<PageApiSent, "answer" | "idObject">,
  aggregate: string,
): CreatedId | undefined {
  const names = (t: TypeIR | undefined): boolean => t?.kind === "id" && t.targetName === aggregate;
  if (sent.answer?.kind !== "union") return sent.idObject && names(sent.answer) ? {} : undefined;
  const successes = sent.answer.variants.filter((v) => !isErrorVariant(v));
  const [id] = successes;
  return id && successes.length === 1 && names(id) ? { tag: variantTag(id) } : undefined;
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

/** One form of an api's write whose write answers `T or E` and that
 *  carries no `onResult:`: the error variants would be dropped.  A `CreateForm`
 *  drops none: it shows the refusal and keeps what was typed. */
export interface UnmatchedFormSite {
  readonly site: string;
  readonly form: string;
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
      if (e.kind !== "call" || e.name === "CreateForm" || !formOperandOf(e)) return;
      if ((e.argNames?.indexOf("onResult") ?? -1) >= 0) return;
      const op = formOperandOf(e)!.pageApiOp;
      if (op.bare !== true) return;
      const result =
        op.kind === "operation"
          ? operationResult(sys, op.aggregate, op.verb)
          : routedWriteOf(sys, op)?.answer.type;
      if (result?.kind !== "union") return;
      const names = result.variants.map(variantLabel);
      const errors = result.variants.filter(isErrorVariant).map(variantLabel);
      if (errors.length === 0) return;
      out.push({
        site,
        form: e.name,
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
