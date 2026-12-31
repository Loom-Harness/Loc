// `loom.handler-foreign-answer` — an entry point whose result is a row of
// another context's aggregate.
//
// A row is answered as its response record (`<Aggregate>Response`), which is
// declared in the aggregate's own context and internal to it.  An entry point of
// another context has no record to answer with, also where the row came from a
// `send`.  It declares a record of its own with the fields it hands on.

import { diagMessage } from "../../../diagnostics/messages.js";
import type { BoundedContextIR, TypeIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The aggregate or part of another context `t` is, lists or may be. */
function foreignRow(
  t: TypeIR | undefined,
  ctx: BoundedContextIR,
): { name: string; context: string } | undefined {
  if (t?.kind === "optional") return foreignRow(t.inner, ctx);
  if (t?.kind === "array") return foreignRow(t.element, ctx);
  if (t?.kind === "genericInstance") return foreignRow(t.arg, ctx);
  if (t?.kind === "union")
    return t.variants.map((v) => foreignRow(v, ctx)).find((r) => r !== undefined);
  if (t?.kind !== "entity" || t.context === undefined || t.context === ctx.name) return undefined;
  return t.declKind === "aggregate" || t.declKind === "part"
    ? { name: t.name, context: t.context }
    : undefined;
}

export function validateForeignAnswers(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const check = (name: string, returnType: TypeIR | undefined): void => {
    const row = foreignRow(returnType, ctx);
    if (!row) return;
    diags.push({
      severity: "error",
      code: "loom.handler-foreign-answer",
      message: diagMessage("loom.handler-foreign-answer", {
        name,
        row: row.name,
        home: row.context,
        context: ctx.name,
      }),
      source: `${ctx.name}/${name}`,
    });
  };
  for (const h of [...ctx.commandHandlers, ...ctx.queryHandlers]) check(h.name, h.returnType);
  for (const wf of ctx.workflows) for (const c of wf.creates) check(wf.name, c.returnType);
}
