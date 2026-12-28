import { sizeOf } from "../../ir/enrich/codec.js";
import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EntityPartIR,
  ExprIR,
  PayloadIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import type { WireMaskPlan } from "../../ir/util/response-wire.js";
import { responseWireFor } from "../../ir/util/response-wire.js";
import { forApiRead } from "../../ir/util/wire-access.js";
import { lines } from "../../util/code-builder.js";
import { numericEncode } from "../_numeric/target.js";
import { provenancedEntries } from "../_payload/provenanced-wire.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import {
  aggregateShownRef,
  aggregateSnapshotRef,
  aggregateWireRef,
} from "./aggregate-wire-names.js";
import { tsInstantWire } from "./codec-spelling.js";
import { readOnlyRow } from "./gates-builder.js";
import { TS_NUMERIC, tsExact } from "./numeric-codec.js";
import { tsProvSibling } from "./prov-names.js";
import { recordsRow } from "./read-record.js";
import { renderModuleExpr } from "./render-module-expr.js";
import { T, TT } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

/** The repository's serializer methods are one-line calls to the aggregate's
 *  serializer module (`aggregate-wire.ts`), kept for the exits that still go
 *  through a repository.  Both answer `unknown`, which the kit's `answer()`
 *  refuses, so an exit that goes through the door cannot be fed by them. */
export function toWireMethod(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  const project = aggregateWireMasked(agg) ? aggregateSnapshotRef(agg.name) : shownRef(agg, ctx);
  return lines(
    `  toWire(aggregate: ${readOnlyRow(agg, ctx)}): unknown {`,
    `    return ${project}(aggregate);`,
    `  }`,
  );
}

/** The projection that records nothing: an observed aggregate's serializer needs
 *  the rows of an answer, and these methods answer none. */
const shownRef = (agg: AggregateIR, ctx: BoundedContextIR): string =>
  recordsRow(agg, ctx) ? aggregateShownRef(agg.name) : aggregateWireRef(agg.name);

/** `toWireMasked(aggregate, currentUser)`: the response serializer of an aggregate
 *  with `mask unless` fields.  A null `currentUser` reads every mask as refused. */
export function toWireMaskedMethod(agg: AggregateIR, ctx: BoundedContextIR): string {
  return lines(
    `  toWireMasked(aggregate: ${readOnlyRow(agg, ctx)}, currentUser: ${TT.User} | null): unknown {`,
    `    return ${shownRef(agg, ctx)}(aggregate, currentUser);`,
    `  }`,
  );
}

/** The statements nulling every masked member `plan` names on the wire object
 *  `target`, descending into each contained part (an element of a collection,
 *  or a single containment when present).  `toWire` builds fresh objects, so
 *  the redaction mutates them in place. */
export function redactWire(
  plan: WireMaskPlan,
  target: string,
  indent: string,
  counter: { n: number },
): string[] {
  const out: string[] = [];
  for (const f of plan.fields) {
    // `maskUnless` is a `currentUser`-only predicate; render it with the bare
    // `currentUser` param in scope.  Guard the null caller before evaluating.
    const pred = renderModuleExpr(f.pred, { thisName: "this", principalExpr: "currentUser" });
    out.push(`${indent}if (!(currentUser !== null && (${pred}))) ${target}.${f.name} = null;`);
  }
  for (const c of plan.nested) {
    const v = `__entry${counter.n++}`;
    const value = `${target}[${JSON.stringify(c.name)}]`;
    if (c.collection) {
      out.push(`${indent}for (const ${v} of (${value} ?? []) as Record<string, unknown>[]) {`);
    } else {
      out.push(
        `${indent}const ${v} = ${value} as Record<string, unknown> | null | undefined;`,
        `${indent}if (${v}) {`,
      );
    }
    out.push(...redactWire(c.plan, v, `${indent}  `, counter), `${indent}}`);
  }
  return out;
}

export interface ProjectionOptions {
  /** The masks to apply: a masked member reads `null` for a caller its predicate
   *  refuses, an unauthenticated one included.  `currentUser` is in scope. */
  readonly plan?: WireMaskPlan;
  /** Spells a part's class in a type position; its bare name by default. */
  readonly partType?: (name: string) => string;
}

/** `value`, or `null` for a caller the mask on `name` refuses. */
function maskedValue(name: string, value: string, plan: WireMaskPlan | undefined): string {
  const field = plan?.fields.find((f) => f.name === name);
  if (!field) return value;
  return `${maskPasses(field.pred)} ? ${value} : null`;
}

/** Whether the caller satisfies the mask `pred`, as a serializer asks it. */
export function maskPasses(pred: ExprIR): string {
  return `currentUser !== null && (${renderModuleExpr(pred, { thisName: "this", principalExpr: "currentUser" })})`;
}

export function wireProjectionEntity(
  ent: AggregateIR | EntityPartIR,
  varExpr: string,
  ctx: BoundedContextIR,
  opts: ProjectionOptions = {},
): string {
  const nested = (name: string): ProjectionOptions => {
    const inner = opts.plan?.nested.find((c) => c.name === name)?.plan;
    const { plan: _outer, ...rest } = opts;
    return inner ? { ...rest, plan: inner } : rest;
  };
  // The rows of the declared response record — the read contract the route's
  // response schema and every other backend's DTO render too.  Each row names
  // a readable member of `ent` (`loom.payload-response-field`), so projecting
  // its domain getter by name is always defined.
  const fields = responseWireFor(ctx.payloads, ent);
  const parts: string[] = [];
  for (const wf of fields) {
    if (wf.source === "id") {
      parts.push(`id: ${varExpr}.id as string`);
      continue;
    }
    if (wf.source === "containment") {
      const partName =
        wf.type.kind === "array" && wf.type.element.kind === "entity"
          ? wf.type.element.name
          : wf.type.kind === "entity"
            ? wf.type.name
            : "";
      const partIR = ctx.aggregates.flatMap((a) => a.parts).find((p) => p.name === partName);
      if (!partIR) continue;
      if (wf.type.kind === "array") {
        parts.push(
          `${wf.name}: ${varExpr}.${N.prop(wf.name)}.map((e: ${opts.partType?.(partIR.name) ?? partIR.name}) => (${wireProjectionEntity(partIR, "e", ctx, nested(wf.name))}))`,
        );
      } else if (wf.optional) {
        // Optional single containment — guard the null branch (matches the
        // `<field>?: ...` wire field and the response schema's `.nullable()`).
        parts.push(
          `${wf.name}: ${varExpr}.${N.prop(wf.name)} == null ? null : ${wireProjectionEntity(partIR, `${varExpr}.${N.prop(wf.name)}`, ctx, nested(wf.name))}`,
        );
      } else {
        // Required single containment is non-null on the wire (parity with the
        // .NET `= default!` owned entity).  The domain getter is typed
        // `Part | null`, so assert before projecting to satisfy strict tsc.
        parts.push(
          `${wf.name}: ${wireProjectionEntity(partIR, `${varExpr}.${N.prop(wf.name)}!`, ctx, nested(wf.name))}`,
        );
      }
      continue;
    }
    // property or derived — both reach the value via the same getter
    // on the domain class.
    parts.push(
      `${wf.name}: ${maskedValue(wf.name, wireProjectionValue(`${varExpr}.${N.prop(wf.name)}`, wf.type, ctx, wf.optional), opts.plan)}`,
    );
  }
  // (M-T6.12) No trailing `<field>_provenance` key any more: the lineage rides
  // inside the provenanced field's own value as the `Provenanced<T>` carrier,
  // folded by `wireProjectionValue`'s carrier branch below.
  return `{ ${parts.join(", ")} }`;
}

/** A `Date` expression → the CANONICAL `datetime` wire string (RS-4 + RS-38,
 *  docs/conformance-semantics.md): ISO-8601 UTC in MILLISECONDS — exactly three
 *  fractional digits when the instant has a sub-second part (`…T10:20:30.120Z`),
 *  and no fraction at all on a whole second (`…T10:20:30Z`, RS-4's form).
 *
 *  `Date.toISOString()` already emits exactly three digits, and a JS `Date` is
 *  millisecond-resolution by construction, so the only rewrite left is the
 *  all-zero fraction.  The trim used to be `/\.?0+Z$/`, which stripped EVERY
 *  trailing zero — `.120` spelled `.12Z`, the same instant as java's `.120Z` and
 *  python's `.120000Z` in a third spelling (ledger `F2-W-06`,
 *  D-ABSENT-JOIN-DATETIME-WIRE).  Only the whole `.000` group is dropped now. */
export function canonicalIsoExpr(dateExpr: string): string {
  return tsInstantWire(dateExpr);
}

/** The address of the stored file `expr` names, as a JS expression. */
export const fileUrlExpr = (expr: string): string => `${T.fileAddress}(${expr}.key)`;

/** Render one DOMAIN value to its wire form.  Exported because the query-time
 *  projection route emitter must serialise a `select`ed domain value EXACTLY as
 *  the aggregate's own `toWire` does — money's fixed RS-12 scale in particular
 *  (`.toFixed(4)`, not `String(...)`, which decimal.js renders as `"10"`), or a
 *  projection row and an aggregate read disagree on the same column's format. */
export function wireProjectionValue(
  expr: string,
  t: TypeIR,
  ctx: BoundedContextIR,
  optional: boolean,
): string {
  if (t.kind === "optional") {
    // The guard lives HERE, so the inner value renders as non-optional —
    // passing `optional: true` down made the datetime / money / value-object
    // arms re-emit the same `== null ? null :` guard inside this one.
    return `(${expr} == null ? null : ${wireProjectionValue(expr, t.inner, ctx, false)})`;
  }
  if (t.kind === "primitive") {
    if (t.name === "datetime")
      return optional
        ? `(${expr} == null ? null : ${canonicalIsoExpr(`(${expr} as Date)`)})`
        : canonicalIsoExpr(`(${expr} as Date)`);
    // money carries a FIXED wire scale (RS-12): decimal.js `.toJSON()`
    // normalizes trailing zeros (`"12.50"` → `"12.5"`), so serialize with the
    // canonical scale (4, matching money's NUMERIC(19,4) storage) instead — the
    // wire value is byte-consistent with the other backends' 4-dp money.
    if (t.name === "money")
      return optional
        ? `(${expr} == null ? null : ${tsExact(sizeOf(t), "dto-map", expr)})`
        : tsExact(sizeOf(t), "dto-map", expr);
    if (t.name === "long") {
      const digits = numericEncode(TS_NUMERIC, "long", "dto-map", expr);
      return optional ? `(${expr} == null ? null : ${digits})` : digits;
    }
    // A file's address follows from its key: the one a row stores may come from
    // a client, or from before the routes moved.
    if (t.name === "File") {
      const file = `{ ...${expr}, url: ${fileUrlExpr(expr)} }`;
      return optional ? `(${expr} == null ? null : ${file})` : file;
    }
    // decimal: JSON number — .NET serializes decimal the same way, so
    // both backends round-trip identically.  Every other primitive is held in
    // its wire form.
    return expr;
  }
  if (t.kind === "id") return `${expr} as string`;
  // An enum is its text already; its own type is what the response schema checks.
  if (t.kind === "enum") return expr;
  if (t.kind === "valueobject") {
    const vo = findValueObjectInScope(ctx, t.name);
    if (!vo) throw unserializable(`value object '${t.name}', which is not in scope`);
    const fields = forApiRead(vo.fields)
      .map(
        (vf) =>
          `${vf.name}: ${wireProjectionValue(`${expr}.${N.prop(vf.name)}`, vf.type, ctx, false)}`,
      )
      .join(", ");
    if (optional) {
      return `(${expr} == null ? null : { ${fields} })`;
    }
    return `{ ${fields} }`;
  }
  if (t.kind === "array") {
    // Lambda param is contextually typed by `.map` over the element
    // type; an explicit annotation would fight strict-mode inference
    // for branded `T id` element arrays.
    return `${expr}.map((a) => (${wireProjectionValue("a", t.element, ctx, false)}))`;
  }
  if (t.kind === "entity") {
    // A DERIVED entity-typed member (`derived byPriceDesc: LineItem[] =
    // lines.sortBy(…)`) is a domain instance, exactly like a containment
    // element — so it crosses the wire through the part's own projection.
    // Returning the instance itself put the private-field class on the wire
    // (every `sku` read `undefined`; wave C3 D1).
    const record = recordOf(t, ctx);
    if (record) {
      const members = record.fields
        .map(
          (f) =>
            `${f.name}: ${wireProjectionValue(`${expr}.${f.name}`, f.type, ctx, !!f.optional)}`,
        )
        .join(", ");
      return optional ? `(${expr} == null ? null : { ${members} })` : `{ ${members} }`;
    }
    const part = ctx.aggregates.flatMap((a) => a.parts).find((p) => p.name === t.name);
    if (!part) throw unserializable(`${t.declKind} '${t.name}'`);
    const projected = wireProjectionEntity(part, expr, ctx);
    return optional ? `(${expr} == null ? null : ${projected})` : projected;
  }
  if (t.kind === "genericInstance" && t.ctor === "provenanced") {
    // Fold the domain's split pair into the one wire carrier: the value's own
    // projection plus the co-located lineage getter the entity emitter
    // declared.  `?? null` because a never-written provenanced field has no
    // lineage yet and the response schema says nullable, not optional.
    const members = provenancedEntries(
      wireProjectionValue(expr, t.arg, ctx, optional),
      `${tsProvSibling(expr)} ?? null`,
    )
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ");
    return `{ ${members} }`;
  }
  switch (t.kind) {
    case "genericInstance":
    case "union":
    case "none":
    case "slot":
    case "action":
      throw unserializable(t.kind === "genericInstance" ? t.ctor : t.kind);
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** A field whose value would leave as it is held in memory: no serializer may
 *  write one. */
function unserializable(what: string): Error {
  return new Error(`internal: a serializer cannot write ${what}`);
}

/** The payload record `t` names; an aggregate, a part or an error has none. */
function recordOf(
  t: Extract<TypeIR, { kind: "entity" }>,
  ctx: Pick<BoundedContextIR, "payloads">,
): PayloadIR | undefined {
  if (t.declKind === "aggregate" || t.declKind === "part") return undefined;
  return ctx.payloads.find((p) => p.name === t.name);
}
