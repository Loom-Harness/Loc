// The TypeScript spelling of the `wirePolicy` fact's sentences
// (`src/ir/util/wire-policy.ts`).  The fact owns the words; this module owns
// only how a node/Hono emitter interpolates a runtime subject into them, so
// every node site renders the same sentence the same way.

import { holdsLong } from "../../ir/plan/long-widening.js";
import { echoedParams } from "../../ir/plan/mask-points.js";
import type { BoundedContextIR, ExprIR, TypeIR } from "../../ir/types/loom-ir.js";
import {
  errorVariantCode,
  type WireRejectionClass,
  wireSentence,
} from "../../ir/util/wire-policy.js";
import { renderModuleExpr } from "./render-module-expr.js";
import { wireProjectionValue } from "./repository-wire-builder.js";
import { T, TT } from "./ts-symbols.js";
import { tsEntry } from "./ts-syntax.js";

/** A TypeScript template literal for a sentence detail, the subject given as
 *  template-literal CONTENT (`Order \${id}`):
 *  `tsSentence("not-found", "Order \${id}")` → `` `Order ${id} not found` ``. */
export function tsSentence(cls: WireRejectionClass, subject: string): string {
  const { prefix, suffix } = wireSentence(cls);
  const tail = suffix === "" ? "" : ` ${suffix}`;
  return `\`${prefix}${subject}${tail}\``;
}

/** `throw new AggregateNotFoundError(`<Agg> ${id} not found`);` — the by-id
 *  read's absence (RS-27).  `idExpr` is the TS expression holding the id. */
export function tsNotFoundThrow(aggName: string, idExpr: string): string {
  return `throw new ${T.AggregateNotFoundError}(${tsSentence("not-found", `${aggName} \${${idExpr}}`)});`;
}

/** The TS object literal carrying the VALUES of the identifiers `rule` reads
 *  (`echoedParams`) — a named rule's wire `params` — or undefined when it
 *  reads none.  `render` spells one reference at the throw site.
 *
 *  `owner` is the entity whose members the rule reads: a refusal is an answer
 *  like any other, so a value behind a `mask unless` rides only when the caller
 *  satisfies its predicate (`answerMayCarry`).  The key is absent for everyone else,
 *  whatever the value, and when there is no caller.  A refusal that leaves a block of
 *  another tenant or of a service principal carries none (`withoutParams`). */
export function tsRuleParams(
  rule: { expr: ExprIR; guard?: ExprIR },
  render: (e: ExprIR) => string,
  owner: Parameters<typeof echoedParams>[1],
  ctx: BoundedContextIR,
): string | undefined {
  const refs = echoedParams(rule, owner);
  if (refs.length === 0) return undefined;
  const entries = refs.flatMap(({ name, ref, seenWhen }) => {
    const value = problemValue(render(ref), ref.type, ctx);
    if (value === undefined) return [];
    const entry = tsEntry(name, value);
    if (!seenWhen) return [entry];
    const viewer = "__viewer";
    const holds = renderModuleExpr(seenWhen, { thisName: "this", principalExpr: viewer });
    return [`...(${T.answerMayCarry}((${viewer}: ${TT.User}) => ${holds}) ? { ${entry} } : {})`];
  });
  return entries.length === 0 ? undefined : `{ ${entries.join(", ")} }`;
}

/** `expr`, a value a rule read, as a refusal's `params` carries it: the types
 *  whose domain form is not a plain value go through the serializer's own
 *  encoder.  A `json` value has no type to hold it to, so it is left out. */
function problemValue(
  expr: string,
  t: TypeIR | undefined,
  ctx: BoundedContextIR,
): string | undefined {
  if (t === undefined) return expr;
  const inner = t.kind === "optional" ? t.inner : t;
  if (inner.kind === "valueobject" || (inner.kind === "array" && holdsLong(inner)))
    return wireProjectionValue(expr, t, ctx, t.kind === "optional");
  if (inner.kind !== "primitive") return expr;
  if (inner.name === "json") return undefined;
  if (["datetime", "money", "File", "long"].includes(inner.name))
    return wireProjectionValue(expr, t, ctx, t.kind === "optional");
  return expr;
}

/** The `code` / `params` extension members of a DECLARED error variant's
 *  problem body, as TS object-literal entries:
 *  `code: "<Ctx>.<Error>.message", params: { available: v.available }`.
 *  `fieldValue` spells one of the error record's fields; `params` is left out
 *  for a record with none. */
export function tsErrorVariantExt(
  ctx: Pick<BoundedContextIR, "name" | "payloads">,
  tag: string,
  fieldValue: (field: string) => string,
): string {
  const payload = ctx.payloads.find((p) => p.name === tag && p.kind === "error");
  const code = `code: ${JSON.stringify(errorVariantCode(ctx.name, tag))}`;
  const fields = payload?.fields ?? [];
  if (fields.length === 0) return code;
  const params = fields.map((f) => `${JSON.stringify(f.name)}: ${fieldValue(f.name)}`).join(", ");
  return `${code}, params: { ${params} }`;
}
