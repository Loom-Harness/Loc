// ---------------------------------------------------------------------------
// A handler whose result is a union of success variants only passes a union on.
//
// An operation or a domain service tags the variant it returns, and a handler
// that answers that result carries the tag to the wire.  A value the handler
// builds itself has no tag: the caller could not tell the variants apart.  A
// result with an `error` variant is tagged by the entry point
// (`src/ir/util/entry-result.ts`) and is not this check's concern.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { variantTag } from "../../stdlib/unions.js";
import type { BoundedContextIR, ExprIR, TypeIR } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The values `e` may answer: each branch of a conditional, else `e`. */
function answers(e: ExprIR): ExprIR[] {
  if (e.kind === "paren") return answers(e.inner);
  if (e.kind === "ternary") return [...answers(e.then), ...answers(e.otherwise)];
  if (e.kind !== "match") return [e];
  return [
    ...e.arms.flatMap((a) => answers(a.value)),
    ...e.variantArms.flatMap((a) => answers(a.value)),
    ...(e.otherwise ? answers(e.otherwise) : []),
  ];
}

/** `e` already is a union: a bound result, or the call that answers it. */
function isUnionValue(e: ExprIR): boolean {
  const type = "type" in e ? e.type : "resultType" in e ? e.resultType : undefined;
  return type?.kind === "union";
}

const isError = (t: TypeIR): boolean => t.kind === "entity" && t.declKind === "error";

export function validateHandlerUnionAnswer(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  eachContextBody(ctx, {}, (b) => {
    if (b.form !== "expr" || b.kind !== "handler-answer") return;
    const h = b.decl;
    if (h.returnType?.kind !== "union" || h.returnType.variants.some(isError)) return;
    if (answers(b.expr).every(isUnionValue)) return;
    diags.push({
      severity: "error",
      code: "loom.union-position",
      message: diagMessage("loom.union-position#built-variant", {
        owner: `handler '${h.name}'`,
        union: h.returnType.variants.map(variantTag).join(" or "),
      }),
      source: `${ctx.name}/${h.name}`,
      ...(h.origin ? { origin: h.origin } : {}),
    });
  });
}
