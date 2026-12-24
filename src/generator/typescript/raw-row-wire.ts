// A stored row's `datetime`s and files on their way out, for a route that spreads the row.
//
// A `datetime` column arrives off a row as a JS `Date` on both adapters, and
// `JSON.stringify` would write it through `toJSON`, which always pads the
// fraction to `.000`; the wire form carries no fraction on a whole second
// (RS-4 + RS-38).  A workflow's instance reads spread the row and rewrite those
// fields through the one helper here.  Every other read names its fields in a
// serializer (`instance-wire.ts`, `record-wire.ts`, `aggregate-wire.ts`).

import type { TypeIR, WireField } from "../../ir/types/loom-ir.js";
import { ref } from "../_imports/symbol.js";
import { tsLocal } from "../_imports/ts.js";
import { canonicalIsoExpr, fileUrlExpr } from "./repository-wire-builder.js";

/** The emitted helper's name.  `__`-prefixed like `__intWire`, the other
 *  module-level helper the projection emitters write into generated files. */
export const RAW_INSTANT_FN = "__wireInstant";

/** A reference to the emitted helper: a file that calls it declares it. */
const RAW_INSTANT = ref(tsLocal(RAW_INSTANT_FN));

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

/** `rowExpr`, re-spread with each named prop in its wire form, or `rowExpr`
 *  VERBATIM when the shape has none. */
export function rawRowWireExpr(
  rowExpr: string,
  instants: readonly string[],
  files: readonly string[],
): string {
  if (instants.length === 0 && files.length === 0) return rowExpr;
  const conv = [
    ...instants.map((n) => `${n}: ${RAW_INSTANT}(${rowExpr}.${n})`),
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
