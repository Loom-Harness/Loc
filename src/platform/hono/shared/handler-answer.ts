// What a hand-routed handler answers, and the exits its route answers through.
//
// A handler's body ends in a SERIALIZED value: `answered` spells the serializer
// call for the declared result.  The body never writes a response, so it can run
// inside a transaction or as a `dispatch<Record>` entry unchanged; the route
// alone hands the value to `answer()`.
//
// Three results do not go through here: a workflow's instance rows, an audit
// trail and an event stream (`answersRaw`).

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoLogCall } from "../../../generator/_obs/render-hono.js";
import { partMaskPlan } from "../../../generator/typescript/aggregate-wire.js";
import {
  aggregateWireRef,
  partWireRef,
} from "../../../generator/typescript/aggregate-wire-names.js";
import { instanceWireName } from "../../../generator/typescript/instance-wire.js";
import { contextModules, NODE_MODULES } from "../../../generator/typescript/layout.js";
import {
  type AnswerEnv,
  answerArm,
  answerWire,
  memberWire,
  recordMembers,
} from "../../../generator/typescript/record-wire.js";
import { tsErrorVariantExt } from "../../../generator/typescript/wire-policy-ts.js";
import { isWorkflowSelfType } from "../../../ir/plan/index.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import type {
  BoundedContextIR,
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  QueryHandlerIR,
  TypeIR,
  WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import { isQueryTimeProjection } from "../../../ir/types/loom-ir.js";
import {
  type EntryResult,
  type EntryResultLeaf,
  entryErrorTags,
} from "../../../ir/util/entry-result.js";
import { collectReachableTypes } from "../../../ir/util/reachable-types.js";
import { responseWireFor } from "../../../ir/util/response-wire.js";
import { isWriteOnly } from "../../../ir/util/wire-access.js";
import { errorVariantResponse } from "../../../ir/util/wire-policy.js";
import { commandCreateResult, commandStarts } from "../../../ir/util/workflow-command-route.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { projectionWireName } from "./projection-builder.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

const kit = (name: string): string => ref(tsNamed(NODE_MODULES.wire, name));

/** The local holding the principal a mask is answered to. */
export const MASK_USER = "__maskUser";

function answerEnv(ctx: EnrichedBoundedContextIR, home = ctx.name): AnswerEnv {
  return {
    ctx,
    module: contextModules(home).recordWires,
    owned: (kind, name, expr) => {
      if (kind === "aggregate") {
        const agg = ctx.aggregates.find((a) => a.name === name);
        const masked = agg !== undefined && aggregateWireMasked(agg);
        return `${aggregateWireRef(name)}(${expr}${masked ? `, ${MASK_USER}` : ""})`;
      }
      if (kind === "part") {
        const home = partHome(name, ctx);
        if (home)
          return `${partWireRef(home.agg.name, name)}(${expr}${home.masked ? `, ${MASK_USER}` : ""})`;
      }
      if (kind === "projection") {
        const p = (ctx.projections ?? []).find((x) => x.name === name);
        // A query-time projection's reader answers serialized rows.
        return p && isQueryTimeProjection(p)
          ? expr
          : `${ref(tsNamed(NODE_MODULES.projections, projectionWireName({ name })))}(${expr})`;
      }
      if (kind === "workflow")
        return `${ref(tsNamed(NODE_MODULES.workflowWires, instanceWireName({ name })))}(${expr})`;
      throw new Error(`internal: a handler cannot answer ${kind} '${name}'`);
    },
    auditEntry: () => {
      throw new Error("internal: an audit trail is answered by its own reader");
    },
  };
}

/** Whether a handler's result leaves outside `answered`: the rows of a workflow
 *  instance read, or an audit trail's entries. */
export function answersRaw(h: Handler): boolean {
  const instance = h.statements.some(
    (st) =>
      st.kind === "instance-let" && h.returnValue?.kind === "ref" && h.returnValue.name === st.name,
  );
  let t = h.returnType;
  while (t?.kind === "array" || t?.kind === "optional")
    t = t.kind === "array" ? t.element : t.inner;
  return instance || (t?.kind === "primitive" && t.name === "AuditEntry");
}

/** The aggregate that contains the part `name`, and whether the part is masked. */
function partHome(name: string, ctx: EnrichedBoundedContextIR) {
  for (const agg of ctx.aggregates) {
    const part = agg.parts.find((p) => p.name === name);
    if (part) return { agg, masked: partMaskPlan(agg, part, ctx) !== undefined };
  }
  return undefined;
}

const HOLE = "__value";

/** `spell(value)` for the expression `value`: written in place when the
 *  serializer reads it once, else through the local `__value`. */
function inPlace(value: string, spell: (at: string) => string): { pre: string[]; value: string } {
  if (/^[A-Za-z_$][\w$]*$/.test(value)) return { pre: [], value: spell(value) };
  const text = spell(HOLE);
  const parts = text.split(HOLE);
  if (parts.length > 2) return { pre: [`const ${HOLE} = ${value};`], value: text };
  const [before = "", after = ""] = parts;
  // An operand keeps its parentheses; an argument, or the whole answer, needs none.
  const alone = /(^|\()$/.test(before) && /^([,)]|$)/.test(after);
  return {
    pre: [],
    value: `${before}${alone ? unwrapped(value) : `(${value})`}${after}`,
  };
}

/** `expr` without the parentheses around the whole of it. */
function unwrapped(expr: string): string {
  if (!expr.startsWith("(") || !expr.endsWith(")")) return expr;
  const text = blankTsLiterals(expr);
  let depth = 0;
  for (let i = 0; i < text.length - 1; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return expr;
  }
  return unwrapped(expr.slice(1, -1));
}

/** The serialized answer of a body whose result `value` has type `t`, and the
 *  line it needs ahead of it. */
export function answered(
  t: TypeIR,
  value: string,
  ctx: EnrichedBoundedContextIR,
  /** The context that declares the body, where `ctx` pools several. */
  home = ctx.name,
): { pre: string[]; value: string } {
  return inPlace(value, (at) => answerWire(t, at, answerEnv(ctx, home)));
}

/** One page of aggregate rows. */
export function answeredPage(
  aggregate: string,
  page: string,
  ctx: EnrichedBoundedContextIR,
): string {
  return `${kit("wirePage")}(${page}, (e) => ${answerEnv(ctx).owned("aggregate", aggregate, "e")})`;
}

/** Whether a handler that answers `t` redacts it for its caller. */
export function answersMasked(t: TypeIR | undefined, ctx: EnrichedBoundedContextIR): boolean {
  return (
    !!t &&
    !!answerNames(t, ctx).some((n) =>
      ctx.aggregates.some((a) => a.name === n)
        ? ctx.aggregates.some((a) => a.name === n && aggregateWireMasked(a))
        : (partHome(n, ctx)?.masked ?? false),
    )
  );
}

/** The entities an answer of type `t` hands out, by name. */
function answerNames(t: TypeIR, ctx: EnrichedBoundedContextIR): string[] {
  const text: string[] = [];
  const env = answerEnv(ctx);
  answerWire(t, "x", {
    ...env,
    owned: (_, name, expr) => {
      text.push(name);
      return expr;
    },
    auditEntry: (expr) => expr,
  });
  return text;
}

// ---------------------------------------------------------------------------
// The route's exits
// ---------------------------------------------------------------------------

/** `schema`, the 200 of an answer of type `t`, as a response holds it.  A value
 *  object's `secret` field is a member of the one component requests and
 *  responses share: `answers()` leaves it out of the response's type. */
export function answerSchema(
  schema: string,
  t: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
): string {
  return t && namesSecret(t, ctx)
    ? `${ref(tsNamed(NODE_MODULES.writeOnly, "answers"))}(${schema})`
    : schema;
}

/** Whether the schema of an answer of type `t` names a value object with a
 *  `secret` field. */
function namesSecret(t: TypeIR, ctx: EnrichedBoundedContextIR): boolean {
  const seeds = answerNames(t, ctx).flatMap((name) => {
    const agg = ctx.aggregates.find((a) => a.name === name) ?? partHome(name, ctx)?.agg;
    if (agg) return [agg, ...agg.parts].flatMap((e) => responseWireFor(ctx.payloads, e));
    return ctx.workflows.find((w) => w.name === name)?.instanceWireShape ?? [];
  });
  const { valueObjects } = collectReachableTypes(
    [...seeds.map((f) => f.type), ...answeredFieldTypes(t, ctx)],
    ctx.valueObjects,
  );
  return ctx.valueObjects.some((v) => valueObjects.has(v.name) && v.fields.some(isWriteOnly));
}

/** The field types of the records an answer of type `t` is made of, and `t`
 *  itself where it is no record: the types whose schemas its schema names. */
export function answeredFieldTypes(t: TypeIR, ctx: BoundedContextIR): TypeIR[] {
  switch (t.kind) {
    case "optional":
      return answeredFieldTypes(t.inner, ctx);
    case "array":
      return answeredFieldTypes(t.element, ctx);
    case "union":
      return t.variants.flatMap((v) => answeredFieldTypes(v, ctx));
    case "entity": {
      const rec = ctx.payloads.find((p) => p.name === t.name);
      return [...(rec?.fields.map((f) => f.type) ?? []), ...(rec?.variants ?? [])].flatMap((f) =>
        answeredFieldTypes(f, ctx),
      );
    }
    case "primitive":
    case "id":
    case "enum":
    case "valueobject":
    case "genericInstance":
    case "none":
    case "slot":
    case "action":
      return [t];
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** `return answer(httpCtx, <value>, <status>);`, preceded under `trace` by the
 *  `wire_out` line naming the answer's keys. */
export function answerLines(value: string, status: number, trace = false): string[] {
  if (!trace) return [`    return ${kit("answer")}(httpCtx, ${value}, ${status});`];
  return [
    `    const __wire = ${value};`,
    `    ${renderHonoLogCall("wireOut", "keys: Object.keys(__wire)", "httpCtx")}`,
    `    return ${kit("answer")}(httpCtx, __wire, ${status});`,
  ];
}

export const answerEmptyLine = (status: number): string =>
  `    return ${kit("answerEmpty")}(httpCtx, ${status});`;

/** A created row's `{ id }`. */
export const answeredId = (id: string): string => `${kit("wireId")}(${id})`;

// ---------------------------------------------------------------------------
// An expected failure (`T or E`)
// ---------------------------------------------------------------------------

/** The local a refusing body leaves its error in before it rolls back. */
export const REFUSED = "__refused";

/** The TypeScript type of the errors a handler can refuse with. */
export function refusalType(er: EntryResult, ctx: BoundedContextIR): string {
  return entryErrorTags(er)
    .map((tag) => {
      const fields = ctx.payloads.find((p) => p.name === tag && p.kind === "error")?.fields ?? [];
      return `{ ${[`type: ${JSON.stringify(tag)}`, ...recordMembers(fields, ctx)].join("; ")} }`;
    })
    .join(" | ");
}

/** The success arm an expected-failure body answers for `leaf`, whose value is
 *  `value`. */
export function answeredArm(
  leaf: EntryResultLeaf,
  h: Handler,
  value: string,
  ctx: EnrichedBoundedContextIR,
): { pre: string[]; value: string } {
  const variants = h.returnType?.kind === "union" ? h.returnType.variants : [];
  const variant = variants.find((v) => variantTag(v) === leaf.arm.tag);
  if (!variant) throw new Error(`internal: '${h.name}' declares no variant '${leaf.arm.tag}'`);
  return inPlace(value, (at) => answerArm(variant, at, answerEnv(ctx)));
}

/** The route's answer to a refusal: each error at its mapped status, its fields
 *  beside the standard problem members. */
export function refusalAnswers(er: EntryResult, ctx: BoundedContextIR, v: string): string[] {
  return entryErrorTags(er).flatMap((tag) => {
    const { status } = errorVariantResponse(tag, ctx.errorStatusOverrides);
    const { type, title, detail } = errorVariantResponse(tag);
    const declared = ctx.payloads.find((p) => p.name === tag && p.kind === "error")?.fields ?? [];
    const encoded = new Map(declared.map((f) => [f.name, memberWire(f, ctx, v)]));
    const members = [
      `type: ${JSON.stringify(type)}`,
      `title: ${JSON.stringify(title)}`,
      `detail: ${JSON.stringify(detail)}`,
      tsErrorVariantExt(ctx, tag, (f) => encoded.get(f)!),
      ...(encoded.size > 0
        ? [`fields: { ${[...encoded].map(([k, e]) => `${k}: ${e}`).join(", ")} }`]
        : []),
    ];
    return [
      `    if (${v}.type === ${JSON.stringify(tag)}) {`,
      `      return ${kit("answerProblem")}(httpCtx, ${status}, { ${members.join(", ")} });`,
      `    }`,
    ];
  });
}

// ---------------------------------------------------------------------------
// The records a context's handlers answer
// ---------------------------------------------------------------------------

/** The result types of `ctx`'s handlers that `answered` serializes: what the
 *  context's record serializers have to cover. */
export function handlerAnswers(ctx: EnrichedBoundedContextIR): TypeIR[] {
  return [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].flatMap((h) =>
    h.extern || !h.returnValue || !h.returnType || answersRaw(h) ? [] : [h.returnType],
  );
}

/** What the creates of `wf` answer, its named ones included. */
const createAnswers = (wf: WorkflowIR): TypeIR[] =>
  commandStarts(wf).flatMap((s) => commandCreateResult(s.wf)?.type ?? []);

/** The result types of `ctx`'s workflow creates. */
export function workflowAnswers(ctx: EnrichedBoundedContextIR): TypeIR[] {
  return ctx.workflows.flatMap(createAnswers);
}

/** Whether a create of `wf` answers the workflow itself, alone or as an arm. */
export function answersOwnInstance(wf: WorkflowIR): boolean {
  return createAnswers(wf)
    .flatMap((t) => (t.kind === "union" ? t.variants : [t]))
    .some((v) => isWorkflowSelfType(wf, v));
}

/** The contained parts `ctx`'s handlers and workflows answer by themselves. */
export function answeredParts(ctx: EnrichedBoundedContextIR): ReadonlySet<string> {
  const names = [...handlerAnswers(ctx), ...workflowAnswers(ctx)].flatMap((t) =>
    answerNames(t, ctx),
  );
  return new Set(names.filter((n) => !ctx.aggregates.some((a) => a.name === n)));
}
