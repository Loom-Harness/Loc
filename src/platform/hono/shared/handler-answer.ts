// What a hand-routed handler answers, and the exits its route answers through.
//
// A handler's body ends in a SERIALIZED value: `answered` spells the serializer
// call for the declared result.  The body never writes a response, so it can run
// inside a transaction or as a `dispatch<Record>` entry unchanged; the route
// alone hands the value to `answer()`.
//
// An event stream is no handler result: its own route answers it.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoLogCall } from "../../../generator/_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { partAsksCaller } from "../../../generator/typescript/aggregate-wire.js";
import {
  aggregateWireRef,
  partWireRef,
} from "../../../generator/typescript/aggregate-wire-names.js";
import { contextModules, NODE_MODULES } from "../../../generator/typescript/layout.js";
import {
  namesServedRows,
  recordedAnswer,
  recordsPart,
  recordsRow,
  servedArg,
  servedParam,
  servedStateLines,
} from "../../../generator/typescript/read-record.js";
import {
  type AnswerEnv,
  answerArm,
  answerWire,
  CALLER_PARAM,
  memberWire,
  recordMembers,
  renderRecordWires,
  type ServedLines,
} from "../../../generator/typescript/record-wire.js";
import { renderModuleExpr } from "../../../generator/typescript/render-module-expr.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { tsErrorVariantExt } from "../../../generator/typescript/wire-policy-ts.js";
import { fieldsLinkFile, linksFile, wireAsksCaller } from "../../../ir/plan/file-links.js";
import { isWorkflowSelfType } from "../../../ir/plan/index.js";
import { holdsLong } from "../../../ir/plan/long-widening.js";
import { projectionRowMasks } from "../../../ir/plan/mask-points.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import type {
  BoundedContextIR,
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  ExprIR,
  ProjectionIR,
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
import { declarerIn } from "../../../ir/util/merge-contexts.js";
import { collectReachableTypes, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { responseWireFor } from "../../../ir/util/response-wire.js";
import { isWriteOnly } from "../../../ir/util/wire-access.js";
import { errorVariantResponse } from "../../../ir/util/wire-policy.js";
import { commandCreateResult, commandStarts } from "../../../ir/util/workflow-command-route.js";
import { lines } from "../../../util/code-builder.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { WORK } from "./body-frame.js";
import {
  instanceAnswer,
  instanceAsksCaller,
  instanceRecord,
  instanceRecordOf,
  servedInstance,
  servedInstanceReads,
} from "./instance-answer.js";
import { projectionRowWire, recordsProjection } from "./projection-builder.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

const kit = (name: string): string => ref(tsNamed(NODE_MODULES.wire, name));

/** The local holding the principal an answer that depends on its caller is written for. */
export const MASK_USER = "__maskUser";

/** Who wrote the body a value comes from: the model, or a person (`extern`).  A
 *  hand-written body builds a projection's row itself, in domain values, where a
 *  generated one read it from its store. */
type BodyKind = "modelled" | "written";

function answerEnv(
  ctx: EnrichedBoundedContextIR,
  home = ctx.name,
  body: BodyKind = "modelled",
): AnswerEnv {
  return {
    ctx,
    module: contextModules(home).recordWires,
    owned: (kind, name, expr) => {
      if (kind === "aggregate") {
        const agg = ctx.aggregates.find((a) => a.name === name);
        const asks = agg !== undefined && wireAsksCaller(agg, ctx);
        const recorded = agg !== undefined && recordsRow(agg, declarerIn(ctx, "aggregates", agg));
        return `${aggregateWireRef(name)}(${expr}${asks ? `, ${MASK_USER}` : ""}${recorded ? servedArg : ""})`;
      }
      if (kind === "part") {
        const home = partHome(name, ctx);
        if (home)
          return `${partWireRef(home.agg.name, name)}(${expr}${home.asksCaller ? `, ${MASK_USER}` : ""}${home.recorded ? servedArg : ""})`;
      }
      if (kind === "projection") {
        const p = (ctx.projections ?? []).find((x) => x.name === name);
        if (p && body === "written")
          return `${ref(tsNamed(contextModules(home).recordWires, writtenRowName(p)))}(${expr}${writtenRowAsksCaller(p, ctx) ? `, ${MASK_USER}` : ""}${servedWrittenRow(p, ctx) ? servedArg : ""})`;
        // A query-time projection's reader answers serialized rows.
        return p && isQueryTimeProjection(p)
          ? expr
          : projectionRowWire(
              p ?? { name, stateFields: [] },
              expr,
              recordsProjection({ name }, ctx) ? "recorded" : "answered",
              ctx,
            );
      }
      const wf = kind === "workflow" && ctx.workflows.find((w) => w.name === name);
      if (wf) return instanceAnswer(expr, wf, ctx, home, MASK_USER);
      throw new Error(`internal: a handler cannot answer ${kind} '${name}'`);
    },
    caller: MASK_USER,
    // The history reader's entries are serialized (`history-query.ts`).
    auditEntry: (expr) => expr,
    // Whether, not how: the tenant the lines name is the serializer's own business.
    servedArg: (record) => (servedRecord(record, ctx) ? servedArg : ""),
  };
}

/** How the serializer of the record `name` names the instance it answers, where it is a
 *  workflow's and its reads are recorded. */
function servedRecord(name: string, ctx: EnrichedBoundedContextIR): ServedLines | undefined {
  const of = instanceRecordOf(name, ctx);
  return of && servedInstance(of.wf, ctx, of.fields);
}

/** The aggregate that contains the part `name`, and whether the part is masked
 *  and recorded. */
function partHome(name: string, ctx: EnrichedBoundedContextIR) {
  for (const agg of ctx.aggregates) {
    const part = agg.parts.find((p) => p.name === name);
    if (part)
      return {
        agg,
        asksCaller: partAsksCaller(agg, part, ctx),
        recorded: recordsPart(part, agg, declarerIn(ctx, "aggregates", agg)),
      };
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
  /** The handler the answer is read by. */
  read: string,
  /** The context that declares the body, where `ctx` pools several. */
  home = ctx.name,
  body: BodyKind = "modelled",
): { pre: string[]; value: string } {
  const { pre, value: wire } = serialized(t, value, ctx, home, body);
  return { pre, value: recordedAnswer(wire, read, WORK) };
}

/** One row of a page, serialized.  It names what is recorded of it, and the route
 *  that answers the page records them. */
export const answeredRow = (t: TypeIR, row: string, ctx: EnrichedBoundedContextIR): string =>
  serialized(t, row, ctx, ctx.name, "modelled").value;

const serialized = (
  t: TypeIR,
  value: string,
  ctx: EnrichedBoundedContextIR,
  home: string,
  body: BodyKind,
): { pre: string[]; value: string } =>
  inPlace(value, (at) => answerWire(t, at, answerEnv(ctx, home, body)));

const HELD = "__held";

/** The answer of a command whose body leaves its result in the local `result`, for a
 *  body that runs in a transaction.
 *
 *  Where the answer is recorded, its entries belong to that transaction: it is
 *  serialized there, by `inTx`, the last statement before the commit, into a local
 *  `before` declares.  Undefined where nothing is recorded: the caller then
 *  serializes after the commit. */
export function answeredInTransaction(
  t: TypeIR,
  result: string,
  ctx: EnrichedBoundedContextIR,
  name: string,
  /** The errors `result` may hold, refused before the answer. */
  errors: readonly string[],
  home = ctx.name,
  body: BodyKind = "modelled",
): { readonly before: string[]; readonly inTx: string[]; readonly value: string } | undefined {
  // Not `result` itself: a parameter of its name could not be typed by it.
  const plain = serialized(t, HELD, ctx, home, body).value;
  if (!namesServedRows(plain)) return undefined;
  const type =
    errors.length === 0
      ? `typeof ${result}`
      : `Exclude<typeof ${result}, { type: ${errors.map((e) => JSON.stringify(e)).join(" | ")} }>`;
  return {
    before: [
      `const __serialize = (${HELD}: ${type}${servedParam()}) => ${plain};`,
      `let __response!: ReturnType<typeof __serialize>;`,
    ],
    inTx: [
      // A callback does not keep that the errors are refused; a constant does.
      `const ${HELD} = ${result};`,
      `__response = ${recordedAnswer(`__serialize(${HELD}${servedArg})`, name, WORK)};`,
    ],
    value: "__response",
  };
}

/** One page of aggregate rows. */
export function answeredPage(
  aggregate: string,
  page: string,
  ctx: EnrichedBoundedContextIR,
  /** The handler the answer is read by. */
  read: string,
): string {
  const rows = `${kit("wirePage")}(${page}, (__e) => ${answerEnv(ctx).owned("aggregate", aggregate, "__e")})`;
  return recordedAnswer(rows, read, WORK);
}

/** Whether what a handler answers as `t` depends on its caller. */
export function answerAsksCaller(
  t: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
  body: BodyKind = "modelled",
): boolean {
  if (!t) return false;
  if (linksFile(t, ctx)) return true;
  return answerNames(t, ctx).some((n) => {
    const wf = ctx.workflows.find((w) => w.name === n);
    if (wf) return instanceAsksCaller(wf, ctx);
    const row = ctx.projections.find((p) => p.name === n);
    // A generated body's rows were redacted as they were read.
    if (row) return body === "written" && writtenRowAsksCaller(row, ctx);
    const agg = ctx.aggregates.find((a) => a.name === n);
    return agg ? wireAsksCaller(agg, ctx) : (partHome(n, ctx)?.asksCaller ?? false);
  });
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
 *  responses share: `answers()` leaves it out of the response's type.  A
 *  `long` in one is a `bigint` a request reads and text a response holds. */
export function answerSchema(
  schema: string,
  t: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
): string {
  return t && namesRequestForm(t, ctx)
    ? `${ref(tsNamed(NODE_MODULES.writeOnly, "answers"))}(${schema})`
    : schema;
}

/** Whether the schema of an answer of type `t` names a value object with a
 *  `secret` field or a `long`. */
function namesRequestForm(t: TypeIR, ctx: EnrichedBoundedContextIR): boolean {
  const seeds = answerNames(t, ctx).flatMap((name) => {
    const agg = ctx.aggregates.find((a) => a.name === name) ?? partHome(name, ctx)?.agg;
    if (agg) return [agg, ...agg.parts].flatMap((e) => responseWireFor(ctx.payloads, e));
    return (
      ctx.projections.find((p) => p.name === name)?.wireShape ??
      ctx.workflows.find((w) => w.name === name)?.instanceWireShape ??
      []
    );
  });
  const pool = valueObjectPool(ctx);
  const { valueObjects } = collectReachableTypes(
    [...seeds.map((f) => f.type), ...answeredFieldTypes(t, ctx)],
    pool,
  );
  return pool.some(
    (v) => valueObjects.has(v.name) && v.fields.some((f) => isWriteOnly(f) || holdsLong(f.type)),
  );
}

/** The field types of the records an answer of type `t` is made of, and `t`
 *  itself where it is no record: the types whose schemas its schema names. */
function answeredFieldTypes(t: TypeIR, ctx: BoundedContextIR): TypeIR[] {
  switch (t.kind) {
    case "optional":
      return answeredFieldTypes(t.inner, ctx);
    case "array":
      return answeredFieldTypes(t.element, ctx);
    case "genericInstance":
      return t.ctor === "paged" ? answeredFieldTypes(t.arg, ctx) : [t];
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

/** `return answer(__c, <value>, <status>);`, preceded under `trace` by the
 *  `wire_out` line naming the answer's keys. */
export function answerLines(
  value: string,
  status: number,
  /** What the trace lists the keys of: a record, or one that may be absent. */
  trace?: "record" | "optional",
): string[] {
  if (!trace) return [`    return ${kit("answer")}(__c, ${value}, ${status});`];
  return [
    `    const __wire = ${value};`,
    `    ${renderHonoLogCall("wireOut", `keys: Object.keys(${trace === "optional" ? "__wire ?? {}" : "__wire"})`, "__c")}`,
    `    return ${kit("answer")}(__c, __wire, ${status});`,
  ];
}

export const answerEmptyLine = (status: number): string =>
  `    return ${kit("answerEmpty")}(__c, ${status});`;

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
  // An expected-failure body answers inside its own transaction.
  const { pre, value: wire } = inPlace(value, (at) => answerArm(variant, at, answerEnv(ctx)));
  return { pre, value: recordedAnswer(wire, h.name, WORK) };
}

/** The route's answer to a refusal: each error at its mapped status, its fields
 *  beside the standard problem members. */
export function refusalAnswers(
  er: EntryResult,
  ctx: BoundedContextIR,
  v: string,
  /** The context of the entry, where `ctx` stands for several: an error's `code`
   *  names it. */
  home = ctx.name,
): string[] {
  return entryErrorTags(er).flatMap((tag) => {
    const { status } = errorVariantResponse(tag, ctx.errorStatusOverrides);
    const { type, title, detail } = errorVariantResponse(tag);
    const declared = ctx.payloads.find((p) => p.name === tag && p.kind === "error")?.fields ?? [];
    const encoded = new Map(
      declared.map((f) => [
        f.name,
        memberWire(f, ctx, `${T.requestWork}(__c).caller.user ?? null`, v),
      ]),
    );
    const members = [
      `type: ${JSON.stringify(type)}`,
      `title: ${JSON.stringify(title)}`,
      `detail: ${JSON.stringify(detail)}`,
      tsErrorVariantExt({ name: home, payloads: ctx.payloads }, tag, (f) => encoded.get(f)!),
      ...(encoded.size > 0
        ? [`fields: { ${[...encoded].map(([k, e]) => `${k}: ${e}`).join(", ")} }`]
        : []),
    ];
    return [
      `    if (${v}.type === ${JSON.stringify(tag)}) {`,
      `      return ${kit("answerProblem")}(__c, ${status}, { ${members.join(", ")} });`,
      `    }`,
    ];
  });
}

// ---------------------------------------------------------------------------
// The records a context's handlers answer
// ---------------------------------------------------------------------------

/** The result types of `ctx`'s handlers that `answered` serializes: what the
 *  context's record serializers have to cover. */
function handlerAnswers(ctx: EnrichedBoundedContextIR): TypeIR[] {
  return [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].flatMap((h) =>
    (h.extern || h.returnValue) && h.returnType ? [h.returnType] : [],
  );
}

const writtenRowAsksCaller = (p: ProjectionIR, ctx: EnrichedBoundedContextIR): boolean =>
  projectionRowMasks(p).length > 0 || fieldsLinkFile(p.wireShape ?? [], ctx);

const writtenRowName = (p: { name: string }): string => `${DOMAIN_NAMES.ts.stem(p.name)}RowWire`;

/** `<context>/record-wires.ts`: the serializers of the records `ctx`'s bodies
 *  answer, and of the projection rows its hand-written ones do. */
export function contextRecordWires(ctx: EnrichedBoundedContextIR): string | null {
  const written = [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].flatMap((h) =>
    h.extern && h.returnType ? answerNames(h.returnType, ctx) : [],
  );
  const parts = [
    renderRecordWires([...handlerAnswers(ctx), ...workflowAnswers(ctx)], ctx, (name) =>
      servedRecord(name, ctx),
    ),
    ...ctx.projections.filter((p) => written.includes(p.name)).map((p) => writtenRowWire(p, ctx)),
  ].filter((x) => x !== null);
  return parts.length > 0 ? parts.join("\n") : null;
}

/** How the serializer of a projection row a hand-written body built names it.  Only a
 *  folded row has a key; a query-time one is refused where its reads are recorded
 *  (`loom.disclosure-unnamed#written`). */
function servedWrittenRow(p: ProjectionIR, ctx: EnrichedBoundedContextIR): ServedLines | undefined {
  if (!p.correlationField || isQueryTimeProjection(p) || !recordsProjection(p, ctx))
    return undefined;
  const masks = new Map(projectionRowMasks(p).map((m) => [m.name, m.pred] as const));
  return {
    param: servedParam(),
    lines: servedStateLines(
      { kind: "projection", name: p.name },
      declarerIn(ctx, "projections", p),
      {
        row: "r",
        key: p.correlationField,
        fields: (p.wireShape ?? []).map((f) => f.name),
        passes: (f) => {
          const mask = masks.get(f);
          return mask && writtenMaskPasses(mask);
        },
      },
    ),
  };
}

const writtenMaskPasses = (mask: ExprIR): string =>
  `currentUser !== null && (${renderModuleExpr(mask, { thisName: "this", principalExpr: "currentUser" })})`;

/** The serializer of a projection row a hand-written body built: its values are in
 *  domain form, and a masked one is null unless the caller satisfies its
 *  predicate. */
function writtenRowWire(p: ProjectionIR, ctx: EnrichedBoundedContextIR): string {
  const fields = p.wireShape ?? [];
  const masks = new Map(projectionRowMasks(p).map((m) => [m.name, m.pred] as const));
  const entries = fields.map((f) => {
    const value = memberWire(f, ctx, "currentUser");
    const mask = masks.get(f.name);
    return mask ? `${f.name}: ${writtenMaskPasses(mask)} ? ${value} : null` : `${f.name}: ${value}`;
  });
  const served = servedWrittenRow(p, ctx);
  return lines(
    `export function ${writtenRowName(p)}(r: { ${recordMembers(fields, ctx).join("; ")} }${writtenRowAsksCaller(p, ctx) ? CALLER_PARAM : ""}${served?.param ?? ""}) {`,
    ...(served?.lines ?? []),
    `  return ${kit("wire")}({ ${entries.join(", ")} });`,
    "}",
    "",
  );
}

/** What the creates of `wf` answer, its named ones included. */
const createAnswers = (wf: WorkflowIR): TypeIR[] =>
  commandStarts(wf).flatMap((s) => commandCreateResult(s.wf)?.type ?? []);

/** What `ctx`'s workflows answer by their own routes: the results of their creates, and
 *  the record an instance of one is answered as. */
function workflowAnswers(ctx: EnrichedBoundedContextIR): TypeIR[] {
  return ctx.workflows.flatMap((wf) => {
    const record = answersInstance(wf, ctx) ? instanceRecord(wf, ctx) : undefined;
    return [...createAnswers(wf), ...(record ? [record] : [])];
  });
}

/** Whether a route of `wf`'s own answers an instance of it. */
export function answersInstance(wf: WorkflowIR, ctx: BoundedContextIR): boolean {
  const reads = servedInstanceReads(wf, ctx);
  return reads.list || reads.byId || answersOwnInstance(wf);
}

/** Whether a create of `wf` answers the workflow itself, alone or as an arm. */
function answersOwnInstance(wf: WorkflowIR): boolean {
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
