// RAW-ORM-ROW wire canonicalisation — the `datetime` half.
//
// Most node read routes serialise through the owning repository's `toWire()`,
// which puts every `datetime` through `canonicalIsoExpr` (RS-4 + RS-38: a whole
// second carries NO fraction).  Three routes do not have a repository to go
// through — they hand a raw persistence row straight to `c.json(...)`:
//
//   * a folded projection's list / by-key routes (`http/projections.ts`),
//   * an observable workflow's instance list / by-id routes (`http/workflows.ts`),
//   * a query-time projection over a RAW table (`http/query-projections.ts`).
//
// A `datetime` column arrives on those rows as a JS `Date` from BOTH adapters
// (drizzle's `timestamp(...)` defaults to `mode: "date"`; MikroORM's `datetime`
// hydrates a `Date`), and `JSON.stringify` then calls `Date.prototype.toJSON` —
// i.e. a bare `toISOString()`, which pads the fraction to three digits.  So a
// projection row observed on an exact second shipped `…T15:48:23.000Z` while the
// same instant read through the aggregate's own route shipped `…T15:48:23Z`, and
// the other four backends shipped the trimmed form too.  Latent by nature: it
// only fires when the instant has no sub-second part.
//
// .NET fixed the same class with ONE `CanonicalInstant.Format` reachable from
// every raw-`DateTime` serialization (`src/generator/dotnet/emit/
// canonical-instant.ts`) rather than per-route patches.  This module is the node
// twin: one emitted helper, built from `canonicalIsoExpr` so the trim literal
// still lives in exactly one place in the compiler — a fourth raw read route
// cannot spell the instant a second way.

import { absenceProbe, isFlattenedValueObject } from "../../ir/plan/value-object-columns.js";
import type { EnrichedBoundedContextIR, TypeIR, WireField } from "../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { forApiRead } from "../../ir/util/wire-access.js";
import { nestedKey } from "../../util/naming.js";
import { ref } from "../_imports/symbol.js";
import { tsLocal } from "../_imports/ts.js";
import { canonicalIsoExpr, fileUrlExpr } from "./repository-wire-builder.js";

/** The emitted helper's name.  `__`-prefixed like `__intWire`, the other
 *  module-level helper the projection emitters write into generated files. */
export const RAW_INSTANT_FN = "__wireInstant";

/** A reference to the emitted helper: a file that calls it declares it. */
export const RAW_INSTANT = ref(tsLocal(RAW_INSTANT_FN));

/** Does a wire field of this type arrive off a raw persistence row as a JS
 *  `Date` (or an array of them)?  `optional` is unwrapped because a read-model
 *  column is nullable whether or not the field was declared `T?` — a fold writes
 *  only the fields its event carries, so a row is partial until every
 *  contributing event has landed. */
export function isInstantWireType(t: TypeIR): boolean {
  if (t.kind === "optional") return isInstantWireType(t.inner);
  if (t.kind === "array") return isInstantWireType(t.element);
  return t.kind === "primitive" && t.name === "datetime";
}

/** The raw-row prop names a read route over `shape` must canonicalise, in wire
 *  order.  Empty for a shape with no `datetime` — which is what keeps every
 *  datetime-free projection / workflow byte-identical.
 *
 *  `source: "id"` rows are skipped: the correlation token is already a string
 *  (the response DTO declares it `z.string()` for that reason). */
export function rawInstantFields(shape: readonly WireField[] | undefined): string[] {
  return (shape ?? [])
    .filter((f) => f.source !== "id" && isInstantWireType(f.type))
    .map((f) => f.name);
}

/** A plain `decimal` column: `numeric` arrives off a raw row as a string, and
 *  the wire carries a number (RS-24).  Money stays a string on the wire. */
function isDecimalWireType(t: TypeIR): boolean {
  if (t.kind === "optional") return isDecimalWireType(t.inner);
  if (t.kind === "array") return isDecimalWireType(t.element);
  return t.kind === "primitive" && t.name === "decimal";
}

/** The raw-row prop names a read route over `shape` must answer as numbers. */
export function rawDecimalFields(shape: readonly WireField[] | undefined): string[] {
  return (shape ?? [])
    .filter((f) => f.source !== "id" && isDecimalWireType(f.type))
    .map((f) => f.name);
}

function isFileWireType(t: TypeIR): boolean {
  if (t.kind === "optional") return isFileWireType(t.inner);
  if (t.kind === "array") return isFileWireType(t.element);
  return t.kind === "primitive" && t.name === "File";
}

/** The raw-row prop names a read route over `shape` answers as files. */
export function rawFileFields(shape: readonly WireField[] | undefined): string[] {
  return (shape ?? [])
    .filter((f) => f.source !== "id" && isFileWireType(f.type))
    .map((f) => f.name);
}

/** A file, or a list of them, off a raw row, each with the address its key gives. */
const fileWire = (read: string): string =>
  `((v: unknown) => { const at = (f: { key: string }) => ({ ...f, url: ${fileUrlExpr("f")} }); return v == null ? null : Array.isArray(v) ? v.map(at) : at(v as { key: string }); })(${read})`;

const decimalWire = (read: string): string =>
  `((v: unknown) => (v == null ? null : Array.isArray(v) ? v.map(Number) : Number(v)))(${read})`;

/** One wire field's value, read off a raw row.  A flattened VALUE OBJECT is
 *  rebuilt as the NESTED object its response DTO declares (its leaves live in
 *  separate props — see `ir/plan/value-object-columns.ts`); every other field is the prop itself,
 *  through the instant helper when it carries a `datetime`. */
function rawWireValue(
  rowExpr: string,
  name: string,
  t: TypeIR,
  ctx: EnrichedBoundedContextIR,
): string {
  if (isFlattenedValueObject(t, ctx)) return voWireExpr(rowExpr, name, t, ctx);
  if (isInstantWireType(t)) return `${RAW_INSTANT}(${rowExpr}.${name})`;
  if (isFileWireType(t)) return fileWire(`${rowExpr}.${name}`);
  return isDecimalWireType(t) ? decimalWire(`${rowExpr}.${name}`) : `${rowExpr}.${name}`;
}

/** A flattened value object, rebuilt from its leaf props.  Walks the value
 *  object's own DECLARATION rather than reconstructing it from the leaf list, so
 *  each level's optionality is read where it is declared.
 *
 *  A field DECLARED optional (`opt: Stamp?`) goes out as `null` when it was never
 *  written — the shape .NET publishes (`x.St is null ? null : new
 *  StampResponse(...)`) and what the DTO's `.nullish()` means.  A flat row has no
 *  object to test, so the probe is a leaf the value object itself REQUIRES: null
 *  there means the value object was never written.  A REQUIRED field is built
 *  unconditionally — its leaves reading null is the partial-read-model story
 *  every scalar column shares (a fold writes only the fields its event carries),
 *  not something to special-case for a value object. */
function voWireExpr(
  rowExpr: string,
  prop: string,
  t: TypeIR,
  ctx: EnrichedBoundedContextIR,
): string {
  const optional = t.kind === "optional";
  const inner = optional ? t.inner : t;
  if (inner.kind !== "valueobject") return `${rowExpr}.${prop}`;
  const vo = findValueObjectInScope(ctx, inner.name);
  if (!vo) return `${rowExpr}.${prop}`;
  const entries = forApiRead(vo.fields).map((f) => {
    const childProp = nestedKey(prop, f.name);
    const childType = f.optional && f.type.kind !== "optional" ? optionalOf(f.type) : f.type;
    return `${f.name}: ${rawWireValue(rowExpr, childProp, childType, ctx)}`;
  });
  const obj = `{ ${entries.join(", ")} }`;
  if (!optional) return obj;
  const probe = absenceProbe(prop, inner, ctx);
  return `${probe.map((l) => `${rowExpr}.${l.prop} == null`).join(" && ")} ? null : ${obj}`;
}

const optionalOf = (t: TypeIR): TypeIR => ({ kind: "optional", inner: t });

/** Does this read model's wire shape carry a flattened value object?  Such a
 *  shape cannot go out as `{ ...row }`: the row holds the LEAVES, so a spread
 *  would ship `stAtTime` / `stWho` and no `st` at all.  It needs the explicit
 *  per-field projection `rawRowWireObject` builds. */
export function needsWireProjection(
  shape: readonly WireField[] | undefined,
  ctx: EnrichedBoundedContextIR,
): boolean {
  return (shape ?? []).some((f) => f.source !== "id" && isFlattenedValueObject(f.type, ctx));
}

/** The FULL per-field wire object for a raw row — every wire field named
 *  explicitly, values read through `rawWireValue`.  Used when the shape carries
 *  a flattened value object; otherwise `rawRowWireExpr`'s cheaper spread keeps
 *  the emitted text it has always had. */
export function rawRowWireObject(
  rowExpr: string,
  shape: readonly WireField[],
  ctx: EnrichedBoundedContextIR,
): string {
  const entries = shape.map((f) =>
    f.source === "id"
      ? `${f.name}: ${rowExpr}.${f.name}`
      : `${f.name}: ${rawWireValue(rowExpr, f.name, f.optional && f.type.kind !== "optional" ? { kind: "optional", inner: f.type } : f.type, ctx)}`,
  );
  return `{ ${entries.join(", ")} }`;
}

/** `rowExpr`, re-spread with each named prop put through the emitted helper —
 *  or `rowExpr` VERBATIM when there is nothing to canonicalise, so the
 *  no-datetime route keeps the exact text it has always had. */
export function rawRowWireExpr(
  rowExpr: string,
  instants: readonly string[],
  decimals: readonly string[] = [],
  files: readonly string[] = [],
): string {
  if (instants.length === 0 && decimals.length === 0 && files.length === 0) return rowExpr;
  const conv = [
    ...instants.map((n) => `${n}: ${RAW_INSTANT}(${rowExpr}.${n})`),
    ...decimals.map((n) => `${n}: ${decimalWire(`${rowExpr}.${n}`)}`),
    ...files.map((n) => `${n}: ${fileWire(`${rowExpr}.${n}`)}`),
  ].join(", ");
  return `{ ...${rowExpr}, ${conv} }`;
}

/** The module-level helper itself, emitted once into any generated file whose
 *  body calls it.  `unknown` in / `unknown` out because the call sites already
 *  cast the whole row to its `z.infer<…>` response type — and because a partial
 *  read-model row legitimately holds `null` where the `Date` is not yet known.
 *
 *  The `Array.isArray` arm serves a `datetime[]` column (drizzle
 *  `timestamp(...).array()`); it is reached only for a field whose DECLARED type
 *  is datetime-ish, so it can never re-spell some other array's elements. */
export function renderRawInstantHelper(): string[] {
  return [
    "/** A raw persistence row's `datetime` → the CANONICAL wire string (RS-4 +",
    " *  RS-38): ISO-8601 UTC in milliseconds, with NO fraction at all on a whole",
    " *  second.  Both adapters hand back a JS `Date` here, and `JSON.stringify`",
    " *  would serialise it through `toJSON` — a bare `toISOString()`, which always",
    " *  pads the fraction to `.000`, the one spelling no other backend ships. */",
    `function ${RAW_INSTANT_FN}(v: unknown): unknown {`,
    `  if (v instanceof Date) return ${canonicalIsoExpr("v")};`,
    `  if (Array.isArray(v)) return v.map(${RAW_INSTANT_FN});`,
    "  return v;",
    "}",
  ];
}
