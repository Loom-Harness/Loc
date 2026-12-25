// The TypeScript spelling of the `wirePolicy` fact's sentences
// (`src/ir/util/wire-policy.ts`).  The fact owns the words; this module owns
// only how a node/Hono emitter interpolates a runtime subject into them, so
// every node site renders the same sentence the same way.

import { echoedParams } from "../../ir/plan/mask-points.js";
import type { BoundedContextIR, ExprIR } from "../../ir/types/loom-ir.js";
import {
  errorVariantCode,
  type WireRejectionClass,
  wireSentence,
} from "../../ir/util/wire-policy.js";
import { renderTsExpr } from "./render-expr.js";
import { T, TT } from "./ts-symbols.js";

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
 *  like any other, so a value behind a `mask unless` rides only when whoever the
 *  answer goes to satisfies its predicate (`answerMayCarry`) — the caller of the
 *  request, also where the rule broke in a `with` block that runs as another
 *  principal.  The key is absent for everyone else, whatever the value, and when
 *  there is no caller. */
export function tsRuleParams(
  rule: { expr: ExprIR; guard?: ExprIR },
  render: (e: ExprIR) => string,
  owner?: Parameters<typeof echoedParams>[1],
): string | undefined {
  const refs = echoedParams(rule, owner);
  if (refs.length === 0) return undefined;
  const entries = refs.map(({ name, ref, maskUnless }) => {
    const entry = `${JSON.stringify(name)}: ${render(ref)}`;
    if (!maskUnless) return entry;
    const viewer = "__viewer";
    const holds = renderTsExpr(maskUnless, { thisName: "this", principalExpr: viewer });
    return `...(${T.answerMayCarry}((${viewer}: ${TT.User}) => ${holds}) ? { ${entry} } : {})`;
  });
  return `{ ${entries.join(", ")} }`;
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
