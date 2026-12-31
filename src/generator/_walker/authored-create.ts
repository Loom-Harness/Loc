// The author's command at an aggregate's create route, as a `CreateForm` sends it.

import type { ExprIR, FieldIR } from "../../ir/types/loom-ir.js";
import { authoredOperandOf } from "../../ir/util/api-forms.js";
import type { WalkContext } from "./walker-core.js";

export interface AuthoredCreate {
  readonly operationId: string;
  /** The fields of its record, defaults included. */
  readonly fields: readonly FieldIR[];
  /** It answers the id of the record it creates, so the form can open it. */
  readonly answersId: boolean;
}

/** What the `CreateForm` `form` sends in place of the aggregate's own create. */
export function authoredCreateOf(
  ctx: WalkContext,
  form: Extract<ExprIR, { kind: "call" }>,
  aggregate: string,
): AuthoredCreate | undefined {
  const op = authoredOperandOf(form)?.pageApiOp;
  const sent = op?.sent;
  if (!op || !sent) return undefined;
  const home = ctx.model.homes.find((h) => h.name === sent.context);
  const record = home && sent.form?.record ? ctx.model.requestFields(home, sent.form.record) : [];
  const { answer } = sent;
  return {
    operationId: op.operationId,
    // Two contexts may declare a record of one name; the client holds one of them.
    fields:
      record.length > 0
        ? record
        : sent.params.map((p) => ({ ...p, optional: p.type.kind === "optional" })),
    answersId: sent.idObject === true && answer?.kind === "id" && answer.targetName === aggregate,
  };
}
