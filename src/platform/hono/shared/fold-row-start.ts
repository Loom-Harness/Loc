// What a fold row starts from, and how a folded value is stored: the TypeScript of
// `foldRowSeeds` (`src/ir/plan/projection-fold.ts`), for the folds that write a
// row and for the store that reads shared fields no event has filled.

import { isLong } from "../../../generator/_expr/js-long.js";
import { numericEncode } from "../../../generator/_numeric/target.js";
import { TS_NUMERIC, tsExact } from "../../../generator/typescript/numeric-codec.js";
import { renderModuleExpr } from "../../../generator/typescript/render-module-expr.js";
import { sizeOf } from "../../../ir/enrich/codec.js";
import { type FoldRowSeed, foldRowSeeds } from "../../../ir/plan/index.js";
import { isFlattenedValueObject, voLeaves } from "../../../ir/plan/value-object-columns.js";
import type { EnrichedBoundedContextIR, ProjectionIR, TypeIR } from "../../../ir/types/loom-ir.js";

/** The entries of a fresh row's object literal, one item per started field, with
 *  the lines each needs ahead of it.  A value-object default is bound once and
 *  spread over its leaf columns, exactly as a fold write of the same field
 *  stores it. */
export function foldSeedLines(
  p: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
): { pre: string[]; entries: string[] }[] {
  return foldRowSeeds(p).map((sd) => {
    if (sd.kind === "default" && isFlattenedValueObject(sd.field.type, ctx)) {
      const tmp = `__seed_${sd.field.name}`;
      return {
        pre: [`  const ${tmp} = ${renderModuleExpr(sd.expr, { thisName: "state" })};`],
        entries: voLeafValues(sd.field.name, sd.field.type, ctx, tmp).map(
          (l) => `${l.prop}: ${l.value}`,
        ),
      };
    }
    return { pre: [], entries: [`${sd.field.name}: ${tsRowSeed(sd)}`] };
  });
}

/** Every non-key column a row of `p` has, by its property name. */
export function foldRowProps(p: ProjectionIR, ctx: EnrichedBoundedContextIR): string[] {
  return p.stateFields
    .filter((f) => f.name !== p.correlationField)
    .flatMap((f) =>
      isFlattenedValueObject(f.type, ctx)
        ? voLeaves(f.name, f.type, ctx).map((l) => l.prop)
        : [f.name],
    );
}

/** A fresh row's starting value for one column, in the column's stored
 *  representation (decimal and money columns hold strings). */
function tsRowSeed(sd: FoldRowSeed): string {
  if (sd.kind === "default") {
    return toColumn(sd.field.type, renderModuleExpr(sd.expr, { thisName: "state" }));
  }
  switch (sd.zero) {
    case "int":
      return isLong(sd.field.type) ? "0n" : "0";
    case "decimal":
    case "money":
      return `"0"`;
    case "bool":
      return "false";
    case "string":
      return `""`;
    case "list":
      return "[]";
    default: {
      const _exhaustive: never = sd.zero;
      return _exhaustive;
    }
  }
}

/** The leaf columns of a flattened value-object `field` read off the bound
 *  domain value `tmp`, each in its column representation — what a fold write
 *  and a fresh row's seed both store, so the two can never flatten apart. */
export function voLeafValues(
  field: string,
  type: TypeIR,
  voFields: EnrichedBoundedContextIR,
  tmp: string,
): { prop: string; value: string }[] {
  return voLeaves(field, type, voFields).map((l) => {
    // A leaf under an OPTIONAL ancestor hops with `?.` the whole way (an
    // absent ancestor makes every descendant absent, not just the first);
    // a leaf that is merely optional itself sits on a present object and
    // reads with a plain `.`.
    const read = `${tmp}${l.path.map((seg) => (l.viaOptional ? `?.${seg}` : `.${seg}`)).join("")}`;
    const stored = toColumn(l.type, read);
    // An absent value is stored as `null`, never `undefined`: both ORMs leave an
    // `undefined` column out of the upsert, so the row would keep the old one.
    // The conversion runs on a present value only (`(v).toString()` throws).
    const value =
      stored !== read
        ? l.nullable
          ? `${read} == null ? null : ${stored}`
          : stored
        : l.viaOptional
          ? `${read} ?? null`
          : stored;
    return { prop: l.prop, value };
  });
}

/** The read-model COLUMN representation of a folded domain value.
 *
 *  A projection state field is a real column and takes the same shape the
 *  aggregate save projection writes (`repository-save-builder.ts`): drizzle
 *  maps `money` to `numeric(19,4)` and `decimal` to `numeric`, and BOTH infer
 *  as `string`, while the domain/event value is a decimal.js `Decimal` (money)
 *  or a `number` (decimal).  The fold used to assign the domain value straight
 *  to the column — TS2322, a generated project that does not compile, on any
 *  projection carrying a money column.  Every other type stores as-is and
 *  renders byte-identically. */
export function toColumn(t: TypeIR | undefined, value: string): string {
  // An absent optional stays absent; a list converts element by element.
  if (value === "null") return value;
  if (t?.kind === "optional") {
    const stored = toColumn(t.inner, value);
    return stored === value ? value : `${value} == null ? null : ${stored}`;
  }
  if (t?.kind === "array") {
    const element = toColumn(t.element, "__v");
    return element === "__v" ? value : `(${value}).map((__v) => ${element})`;
  }
  const p = t;
  if (p?.kind !== "primitive") return value;
  if (p.name === "money") return tsExact(sizeOf(p), "repo-write", value);
  if (p.name === "decimal") return numericEncode(TS_NUMERIC, "decimal", "repo-write", value);
  return value;
}

/** The type under `T?`. */
export function unwrapOptional(t: TypeIR | undefined): TypeIR | undefined {
  return t?.kind === "optional" ? t.inner : t;
}
