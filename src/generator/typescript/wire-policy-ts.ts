// The TypeScript spelling of the `wirePolicy` fact's sentences
// (`src/ir/util/wire-policy.ts`).  The fact owns the words; this module owns
// only how a node/Hono emitter interpolates a runtime subject into them, so
// every node site renders the same sentence the same way.

import { linksFile } from "../../ir/plan/file-links.js";
import { holdsLong } from "../../ir/plan/long-widening.js";
import { echoedParams } from "../../ir/plan/mask-points.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  MessageIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { walkStmtsDeep } from "../../ir/util/walk.js";
import {
  errorVariantCode,
  type WireRejectionClass,
  wireSentence,
} from "../../ir/util/wire-policy.js";
import { domainFloorCode } from "../_i18n/domain-floor.js";
import { renderModuleExpr } from "./render-module-expr.js";
import { wireProjectionValue } from "./repository-wire-builder.js";
import { T, TT } from "./ts-symbols.js";
import { tsEntry } from "./ts-syntax.js";

type Owner = NonNullable<Parameters<typeof echoedParams>[1]>;
type Rule = Parameters<typeof echoedParams>[0] & { readonly message?: MessageIR };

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

/** A refusal's `params`, as a TS object literal. */
export interface RefusalParams {
  readonly object: string;
  /** It reads `VIEWER`: some value depends on who is asking. */
  readonly guarded: boolean;
}

/** The local a guarded value's predicate reads. */
const VIEWER = "__viewer";

/** `new DomainError(…)`, spelled by `refusal` over its last argument, carrying `params`.
 *  A guarded one is completed by the function that ran the act (`refusedTo`,
 *  `gates-builder.ts`): the aggregate knows no caller. */
export function refusalWith(
  params: RefusalParams | undefined,
  refusal: (params: string) => string,
): string {
  if (params === undefined) return refusal("");
  if (!params.guarded) return refusal(`, ${params.object}`);
  return `${T.guardedParams}(${refusal("")}, (${VIEWER}: ${TT.User} | null) => (${params.object}))`;
}

/** Whether a rule of `agg` answers a value some callers may not read, so that whoever
 *  runs one of its acts says who is asking. */
export function refusalsAskViewer(agg: AggregateIR, ctx: BoundedContextIR): boolean {
  const asks = (rule: Rule, owner: Owner): boolean =>
    domainFloorCode(rule.message) !== undefined &&
    echoedParams(rule, owner).some(
      (p) => p.seenWhen !== undefined || (p.ref.type !== undefined && linksFile(p.ref.type, ctx)),
    );
  return [agg, ...agg.parts].some((owner) => {
    const bodies = [
      ...owner.operations.map((o) => o.statements),
      ...("creates" in owner ? (owner.creates ?? []).map((c) => c.statements) : []),
    ];
    let found = owner.invariants.some((inv) => asks(inv, owner));
    for (const s of bodies.flat())
      walkStmtsDeep(s, (x) => {
        if (x.kind === "precondition" && asks(x, owner)) found = true;
      });
    return found;
  });
}

/** The TS object literal carrying the VALUES of the identifiers `rule` reads
 *  (`echoedParams`) — a named rule's wire `params` — or undefined when it
 *  reads none.  `render` spells one reference at the throw site.
 *
 *  `owner` is the entity whose members the rule reads: a refusal is an answer
 *  like any other, so a value behind a `mask unless` rides only when the caller
 *  satisfies its predicate (`refusalWith`).  The key is absent for everyone else,
 *  whatever the value, and when there is no caller.  A refusal that leaves a block of
 *  another tenant or of a service principal carries none (`withoutParams`). */
export function tsRuleParams(
  rule: { expr: ExprIR; guard?: ExprIR },
  render: (e: ExprIR) => string,
  owner: Parameters<typeof echoedParams>[1],
  ctx: BoundedContextIR,
  /** The principal a refusal goes to, where the body that throws it has one. */
  caller?: string,
): RefusalParams | undefined {
  const refs = echoedParams(rule, owner);
  if (refs.length === 0) return undefined;
  let guarded = false;
  const entries = refs.flatMap(({ name, ref, seenWhen }) => {
    const value = problemValue(render(ref), ref.type, ctx, caller ?? VIEWER);
    if (value === undefined) return [];
    const entry = tsEntry(name, value);
    if (!seenWhen) {
      if (caller === undefined && ref.type && linksFile(ref.type, ctx)) guarded = true;
      return [entry];
    }
    guarded = true;
    const holds = renderModuleExpr(seenWhen, { thisName: "this", principalExpr: VIEWER });
    return [`...(${VIEWER} !== null && (${holds}) ? { ${entry} } : {})`];
  });
  return entries.length === 0 ? undefined : { object: `{ ${entries.join(", ")} }`, guarded };
}

/** `expr`, a value a rule read, as a refusal's `params` carries it: the types
 *  whose domain form is not a plain value go through the serializer's own
 *  encoder.  `to` is who a file's address is written for.  A
 *  `json` value has no type to hold it to, so it is left out. */
function problemValue(
  expr: string,
  t: TypeIR | undefined,
  ctx: BoundedContextIR,
  to: string,
): string | undefined {
  if (t === undefined) return expr;
  const inner = t.kind === "optional" ? t.inner : t;
  if (inner.kind === "valueobject" || (inner.kind === "array" && holdsLong(inner)))
    return wireProjectionValue(expr, t, ctx, t.kind === "optional", to);
  if (inner.kind !== "primitive") return expr;
  if (inner.name === "json") return undefined;
  if (["datetime", "money", "File", "long"].includes(inner.name))
    return wireProjectionValue(expr, t, ctx, t.kind === "optional", to);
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
