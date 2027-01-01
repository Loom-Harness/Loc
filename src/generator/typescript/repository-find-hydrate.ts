// Repository hydrate family — row → domain `_rehydrate(...)` expression
// builders for the Hono/Drizzle read paths.  Extracted from
// repository-find-builder.ts: these turn a Drizzle row (root, contained
// entity part, or shared TPH row) into the domain constructor call the
// find methods splice into their emitted bodies.  Pure leaf — the find
// method builders depend on these, never the other way around.

import { sizeOf } from "../../ir/enrich/codec.js";
import { eventPayloadMasks } from "../../ir/plan/mask-points.js";
import { absenceProbe, isFlattenedValueObject } from "../../ir/plan/value-object-columns.js";
import type {
  BoundedContextIR,
  EnrichedAggregateIR,
  EntityPartIR,
  FieldIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { isTphConcrete } from "../../ir/util/inheritance.js";
import { letterEvents } from "../../ir/util/letter-events.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../ir/util/ref-collection.js";
import {
  isValueCollectionType,
  type ValueCollectionIR,
  valueCollectionsFor,
} from "../../ir/util/value-collections.js";
import { idTypeName } from "../../ir/util/view-names.js";
import { storedEventField } from "../../util/builtin-aggregates.js";
import { nestedKey } from "../../util/naming.js";
import { numericEncode } from "../_numeric/target.js";
import { type PositionTable, renderAt, renderElementAt } from "../_type/position.js";
import { asRead, keepLoadedLine, keepsRowsBelow } from "./child-rows.js";
import { storedValueObject } from "./emit/value-objects.js";
import { markLoaded } from "./marked-rows.js";
import { TS_NUMERIC, tsExact } from "./numeric-codec.js";
import { OWN_CALLER } from "./open-repository.js";
import { type PartPlace, placesBelow, rowOwner } from "./part-rows.js";
import { tsProvSibling } from "./prov-names.js";
import { domainClass, domainTypeRef, renderModuleType } from "./render-module-expr.js";
import { storedLocal } from "./stored-local.js";
import { T } from "./ts-symbols.js";

/** `name` in the state a read hands on: `lines`, or `rows: rows2`. */
const storedEntry = (name: string): string =>
  storedLocal(name) === name ? name : `${name}: ${storedLocal(name)}`;

/** What `hydrateRootExpr` needs to know: the repository's own work and the row's version. */
const readFrom = (row: string) => ({ work: "this.#work", xmin: `${row}.xmin` });

/** The aggregate a load made of `rowVar`, marked as loaded.  The row comes with its `xmin`
 *  where the aggregate has a part or a list (`savesAsRead`). */
export const hydrateRootExpr = (
  agg: EnrichedAggregateIR,
  rowVar: string,
  ctx: BoundedContextIR,
): string =>
  markLoaded(agg, ctx, asRead(agg, ctx, rehydratedRoot(agg, rowVar, ctx), readFrom(rowVar)));

/** The same for a read whose rows nobody saves: it answers them as the abstract base. */
export const hydrateReadOnlyRoot = (
  agg: EnrichedAggregateIR,
  rowVar: string,
  ctx: BoundedContextIR,
): string => markLoaded(agg, ctx, rehydratedRoot(agg, rowVar, ctx));

/** Binds the aggregate a by-id load answers to `loaded`.  Where the load keeps the rows below
 *  the root for the save, they are listed first: a body that has changed the row already is
 *  answered its changed copy, and those rows are not stored yet. */
export function loadedRootLines(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: { readonly indent: string; readonly row: string; readonly work: string },
): string[] {
  const { indent, row, work } = at;
  if (!keepsRowsBelow(agg)) return [`${indent}const loaded = ${hydrateRootExpr(agg, row, ctx)};`];
  const read = "__read__0";
  return [
    `${indent}const ${read} = ${asRead(agg, ctx, rehydratedRoot(agg, row, ctx), { work, xmin: `${row}.xmin` })};`,
    keepLoadedLine(agg, ctx, { indent, work, xmin: `${row}.xmin`, read }),
    `${indent}const loaded = ${markLoaded(agg, ctx, read)};`,
  ];
}

/** The aggregate its rows make, as the database holds it. */
function rehydratedRoot(agg: EnrichedAggregateIR, rowVar: string, ctx: BoundedContextIR): string {
  // A TPH concrete reads from the shared table, where its own (non-base)
  // columns are nullable (only this `kind`'s rows populate them). The `kind`
  // filter on every read guarantees they're present, so assert non-null on
  // hydrate — otherwise `string | null` columns fail the domain `_create`
  // signature under strict tsc.
  const forceNonNull = isTphConcrete(agg, ctx.aggregates);
  const fields: string[] = [];
  fields.push(`id: ${T.Ids}.${agg.name}Id(${rowVar}.id)`);
  for (const f of agg.fields) {
    if (isRefCollectionType(f.type) || isValueCollectionType(f.type)) {
      // Loaded into a local const from its join / child table (see
      // findByIdMethod): a reference collection from the join table, a
      // value-object collection from its id-less child table.
      fields.push(storedEntry(f.name));
    } else {
      fields.push(
        `${f.name}: ${shownPayload(agg, f, ctx, hydrateFieldExpr(f, rowVar, ctx, forceNonNull))}`,
      );
    }
  }
  fields.push(...provHydrateEntries(agg.fields, rowVar));
  for (const c of agg.contains) {
    fields.push(storedEntry(c.name));
  }
  return `${domainClass(agg)}._rehydrate({ ${fields.join(", ")} })`;
}

/** Construct one value object from a child-collection row.  Each VO field
 *  reads its own column off the row via `hydrateValueExpr` (decimal→Number,
 *  nested VO → its flattened columns), matching the child table the schema
 *  emitter laid down.  Exported so the find-method builder can splice it
 *  into the per-collection load loops. */
export function valueCollectionElementExpr(
  vc: ValueCollectionIR,
  rowVar: string,
  ctx: BoundedContextIR,
): string {
  const vo = findValueObjectInScope(ctx, vc.voName);
  const args = (vo?.fields ?? [])
    .map((vf) => hydrateValueExpr(vf.name, vf.type, rowVar, ctx, vf.optional))
    .join(", ");
  return storedValueObject(vo, domainTypeRef(vc.voName), args);
}

/** Hydrate a TPH concrete directly from a shared-table row — used by the
 *  polymorphic base reader (`PartyRepository`), which scans the shared table
 *  and dispatches on `kind`.  Reads scalar / value-object / enum / id columns
 *  with the non-null assertion (the row is known to be this concrete's
 *  `kind`).  Contained parts and `X id[]` reference collections aren't eagerly
 *  loaded by the base read (the per-concrete repository loads those fully) —
 *  they default to empty/null here so the `_create` stays strictly typed;
 *  v1 TPH concretes are expected to be flat (aggregate-inheritance.md). */
export function hydrateConcreteFromSharedRow(
  agg: EnrichedAggregateIR,
  rowVar: string,
  ctx: BoundedContextIR,
): string {
  const fields: string[] = [`id: ${T.Ids}.${agg.name}Id(${rowVar}.id)`];
  for (const f of agg.fields) {
    if (isRefCollectionType(f.type)) {
      fields.push(`${f.name}: []`);
    } else {
      fields.push(`${f.name}: ${hydrateFieldExpr(f, rowVar, ctx, true)}`);
    }
  }
  fields.push(...provHydrateEntries(agg.fields, rowVar));
  for (const c of agg.contains) {
    fields.push(`${c.name}: ${c.collection ? "[]" : "null"}`);
  }
  return markLoaded(agg, ctx, `${domainClass(agg)}._rehydrate({ ${fields.join(", ")} })`);
}

function provHydrateEntries(fields: FieldIR[], rowVar: string): string[] {
  return fields
    .filter((f) => f.provenanced)
    .map((f) => `${tsProvSibling(f.name)}: ${rowVar}.${tsProvSibling(f.name)} ?? null`);
}

export function hydrateEntityExpr(
  part: EntityPartIR,
  rowVar: string,
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  place: PartPlace,
  /** Opt-in override for a COLLECTION (array-typed) part field, `undefined`
   *  for the default read.  MikroORM reads a part's value-object collection as
   *  one aggregated json value and supplies its deserialisation here. */
  opts?: { collectionField?: (f: FieldIR, rowVar: string) => string | undefined },
): string {
  const fields: string[] = [];
  fields.push(`id: ${T.Ids}.${part.name}Id(${rowVar}.id)`);
  // The parent's id is branded to the entity whose clause holds the row, a sibling
  // part's for a nested one, matching the key it was loaded through.
  fields.push(`parentId: ${T.Ids}.${place.key.key.owner}Id(${rowOwner(place, rowVar)})`);
  for (const f of part.fields) {
    const arr = f.type.kind === "optional" ? f.type.inner : f.type;
    const override = arr.kind === "array" ? opts?.collectionField?.(f, rowVar) : undefined;
    if (override !== undefined) {
      fields.push(`${f.name}: ${override}`);
      continue;
    }
    if (isValueCollectionType(f.type)) {
      // Loaded from the part's id-less child table into a per-part-row map
      // just before this hydrate (see `partValueCollectionLoads`).
      fields.push(`${f.name}: ${partValueCollectionMap(place, f)}.get(${rowVar}.id) ?? []`);
      continue;
    }
    fields.push(`${f.name}: ${hydrateFieldExpr(f, rowVar, ctx)}`);
  }
  fields.push(...provHydrateEntries(part.fields, rowVar));
  // Nested containments: reference the per-direct-parent maps the caller loaded
  // just before this hydrate (`<name>ByParent`, keyed by this part row's id).
  for (const { containment, local } of placesBelow(agg, ctx, place)) {
    fields.push(
      `${containment.name}: ${local}ByParent.get(${rowVar}.id) ?? ${containment.collection ? "[]" : "null"}`,
    );
  }
  return `${domainClass(agg, part)}._rehydrate({ ${fields.join(", ")} })`;
}

/** The local `Map<partRowId, Vo[]>` a part's value-object collection field is
 *  loaded into — named for its child table, so two parts' `tags` never clash. */
export function partValueCollectionMap({ part, suffix }: PartPlace, f: FieldIR): string {
  const vc = valueCollectionsFor({ name: part.name, fields: [f] })[0];
  return `${vc ? vc.tableConst : f.name}ByPart${suffix}`;
}

/** Whether a column of type `t` hands back another form than its domain value:
 *  `numeric` is text, and a value object is several columns. */
export function storedUnlikeDomain(t: TypeIR, ctx: BoundedContextIR): boolean {
  if (t.kind === "optional") return storedUnlikeDomain(t.inner, ctx);
  const scalar = t.kind === "array" ? t.element : t;
  if (scalar.kind === "primitive") return scalar.name === "money" || scalar.name === "decimal";
  return isFlattenedValueObject(t, ctx);
}

/** A stored field's domain value, read off its row's columns. */
export function hydrateFieldExpr(
  f: FieldIR,
  rowVar: string,
  ctx: BoundedContextIR,
  forceNonNull = false,
): string {
  return hydrateValueExpr(f.name, f.type, rowVar, ctx, f.optional, forceNonNull);
}

/** A value-object field rebuilt from the leaf columns `row` holds for it, for a
 *  reader outside a repository (a projection fold). */
export function hydrateValueObjectColumns(
  field: string,
  type: TypeIR,
  row: string,
  ctx: BoundedContextIR,
): string {
  return hydrateValueExpr(field, type, row, ctx, type.kind === "optional", true);
}

/** Where a stored value is read back from. */
interface ColumnRead {
  fieldName: string;
  rowVar: string;
  /** The column expression, asserted present where the schema cannot say so. */
  col: string;
  ctx: BoundedContextIR;
  optional: boolean;
  forceNonNull: boolean;
  voSubfield: boolean;
}

/** The domain value of a field stored under `fieldName`, read off its row's columns. */
export function hydrateValueExpr(
  fieldName: string,
  t: TypeIR,
  rowVar: string,
  ctx: BoundedContextIR,
  optional: boolean,
  forceNonNull = false,
  voSubfield = false,
): string {
  // For a TPH concrete's required column (nullable in the shared table, but
  // guaranteed present by the `kind` filter), assert non-null on read.
  // Optional fields keep their own `== null` guard, so no bang there.
  const bang = forceNonNull && !optional ? "!" : "";
  const col = `${rowVar}.${fieldName}${bang}`;
  return renderAt("columnRead", COLUMN_READ, t, {
    fieldName,
    rowVar,
    col,
    ctx,
    optional,
    forceNonNull,
    voSubfield,
  });
}

const asColumn = (_t: TypeIR, cx: ColumnRead): string => cx.col;
/** Drizzle hands the element back in its domain form already. */
const sameElement = (): null => null;

/** How a stored field's column becomes its domain value.  An `element` entry is
 *  the conversion of ONE item of a list column, or null where the two forms
 *  agree: a scalar list is a native Postgres ARRAY, and drizzle hands back the
 *  ELEMENT column's own runtime type per item. */
const COLUMN_READ: PositionTable<"columnRead", ColumnRead, string, ((v: string) => string) | null> =
  {
    value: {
      string: asColumn,
      int: asColumn,
      long: asColumn,
      bool: asColumn,
      date: asColumn,
      datetime: asColumn,
      guid: asColumn,
      json: asColumn,
      // A `numeric` column reads back as a string.  `decimal` hydrates lossy
      // through JS `number`; `money` does NOT, which is why it exists.
      decimal: (_t, cx) => numericEncode(TS_NUMERIC, "decimal", "repo-read", cx.col),
      money: (t, cx) => tsExact(sizeOf(t), "repo-read", cx.col),
      // A JSONB column, which drizzle types `unknown`.
      File: (t, cx) => `(${cx.col} as ${renderModuleType(t)})`,
      id: (t, cx) => `${T.Ids}.${idTypeName(t)}Id(${cx.col})`,
      // A VO subfield's pgEnum column already carries the literal-union type,
      // and repositories don't import enum names for VO subfields — casting
      // would reference an unimported type name (tsc TS2304).
      enum: (t, cx) => (cx.voSubfield ? cx.col : `${cx.col} as ${renderModuleType(t)}`),
      valueobject: (t, cx) => hydrateValueObject(t.name, cx),
    },
    element: {
      string: sameElement,
      int: sameElement,
      long: sameElement,
      bool: sameElement,
      date: sameElement,
      datetime: sameElement,
      guid: sameElement,
      json: sameElement,
      decimal: () => (v) => numericEncode(TS_NUMERIC, "decimal", "repo-read", v),
      money: (t) => (v) => tsExact(sizeOf(t), "repo-read", v),
      // `jsonb().array()`: each item is `unknown`, as the plain column is.
      File: (t) => (v) => `${v} as ${renderModuleType(t)}`,
      // A list column of ids is `text().array()`: its items are plain strings.
      id: (t) => (v) => `${T.Ids}.${idTypeName(t)}Id(${v})`,
      enum: sameElement,
      valueobject: sameElement,
    },
    // A value object has NO column of its own — it flattens to leaf columns
    // (`billing` → `billing_street`, `billing_city`), so probing `row.<field>`
    // would always read absent.  Its own arm guards on its leaf columns.
    optional: (inner, cx) =>
      inner.kind === "valueobject"
        ? hydrateValueExpr(
            cx.fieldName,
            inner,
            cx.rowVar,
            cx.ctx,
            true,
            cx.forceNonNull,
            cx.voSubfield,
          )
        : `(${cx.rowVar}.${cx.fieldName} == null ? null : ${hydrateValueExpr(cx.fieldName, inner, cx.rowVar, cx.ctx, true, cx.forceNonNull, cx.voSubfield)})`,
    list: (element, cx) => {
      const convert = renderElementAt("columnRead", COLUMN_READ, element, cx);
      return convert ? `(${cx.col} ?? []).map((__v) => ${convert("__v")})` : cx.col;
    },
  };

/** A value object rebuilt from its flattened columns. */
function hydrateValueObject(name: string, cx: ColumnRead): string {
  const { fieldName, rowVar, ctx, optional } = cx;
  // Recurse per subfield: a VO-TYPED subfield flattens to doubly-prefixed
  // columns (`offer_price_amount`), so its value reconstructs via a nested
  // `new <Vo>(...)`, as the schema, save, and wire sides do.
  const vo = findValueObjectInScope(ctx, name);
  // An OPTIONAL VO field makes EVERY one of its flattened leaf columns
  // nullable in the schema, but the `== null` guard below can only narrow the
  // ONE column it probes — so the remaining leaves stay `string | null`
  // against a constructor wanting `string` (TS2345, once per subfield per read
  // path).  Inside the guard's else-branch the whole VO is known present, so
  // the other leaves carry the same non-null assertion the TPH concrete's
  // required column already uses.  A subfield that is optional IN THE VO keeps
  // its own null (the `optional` recursion clears `bang`), which is correct —
  // that one really can be null with the VO present.
  const args = (vo?.fields ?? [])
    .map((f) =>
      hydrateValueExpr(
        nestedKey(fieldName, f.name),
        f.type,
        rowVar,
        ctx,
        false,
        cx.forceNonNull || optional,
        true,
      ),
    )
    .join(", ");
  if (optional) {
    const probe = absenceProbe(fieldName, { kind: "valueobject", name }, ctx);
    const absent =
      probe.length === 0
        ? `${rowVar}.${fieldName} == null`
        : probe.map((l) => `${rowVar}.${l.prop} == null`).join(" && ");
    return `(${absent} ? null : ${storedValueObject(vo, domainTypeRef(name), args)})`;
  }
  return storedValueObject(vo, domainTypeRef(name), args);
}

/** `value`, the column of `f`, as the caller of the repository may read it: the payload
 *  of a stored event with masked fields asks who that is. */
function shownPayload(
  agg: EnrichedAggregateIR,
  f: FieldIR,
  ctx: BoundedContextIR,
  value: string,
): string {
  if (
    storedEventField(agg) !== f.name ||
    eventPayloadMasks({ events: letterEvents(ctx) }).length === 0
  )
    return value;
  return `${T.payloadFor}(${value}, ${T.stampedBy}(${OWN_CALLER}).currentUser)`;
}

/** Variant of `hydrateRootExpr` where ALL containments
 * (collections + singulars) are pre-loaded into per-parent maps.
 * Used by the array-returning find path to fully hydrate every root
 * in one batched read.  Singular containments default to `null` if
 * the parent had no row in the bulk join. */
export function hydrateRootForFindAllExpr(
  agg: EnrichedAggregateIR,
  rowVar: string,
  ctx: BoundedContextIR,
): string {
  // See hydrateRootExpr: TPH concrete own columns are nullable in the shared
  // table but present for this `kind`, so assert non-null on read.
  const forceNonNull = isTphConcrete(agg, ctx.aggregates);
  const fields: string[] = [];
  fields.push(`id: ${T.Ids}.${agg.name}Id(${rowVar}.id)`);
  for (const f of agg.fields) {
    if (isRefCollectionType(f.type)) {
      fields.push(`${f.name}: ${storedLocal(f.name)}ByOwner.get(${rowVar}.id) ?? []`);
    } else if (isValueCollectionType(f.type)) {
      fields.push(`${f.name}: ${storedLocal(f.name)}ByParent.get(${rowVar}.id) ?? []`);
    } else {
      fields.push(
        `${f.name}: ${shownPayload(agg, f, ctx, hydrateFieldExpr(f, rowVar, ctx, forceNonNull))}`,
      );
    }
  }
  fields.push(...provHydrateEntries(agg.fields, rowVar));
  for (const c of agg.contains) {
    if (c.collection) {
      fields.push(`${c.name}: ${storedLocal(c.name)}ByParent.get(${rowVar}.id) ?? []`);
    } else {
      fields.push(`${c.name}: ${storedLocal(c.name)}ByParent.get(${rowVar}.id) ?? null`);
    }
  }
  const instance = `${domainClass(agg)}._rehydrate({ ${fields.join(", ")} })`;
  return markLoaded(agg, ctx, asRead(agg, ctx, instance, readFrom(rowVar)));
}

export { storedLocal };
