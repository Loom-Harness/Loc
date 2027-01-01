// Repository hydrate family — row → domain `_rehydrate(...)` expression
// builders for the read paths of both node adapters: what the body of a
// `…FromRow` function (`row-functions.ts`) makes of a root's, a part's or a
// shared TPH row, and what its caller has to hand it.

import { sizeOf } from "../../ir/enrich/codec.js";
import { countsRowVersion } from "../../ir/enrich/version-check.js";
import { eventPayloadMasks } from "../../ir/plan/mask-points.js";
import { absenceProbe, isFlattenedValueObject } from "../../ir/plan/value-object-columns.js";
import type {
  BoundedContextIR,
  ContainmentIR,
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
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { numericEncode } from "../_numeric/target.js";
import { type PositionTable, renderAt, renderElementAt } from "../_type/position.js";
import { storedValueObject } from "./emit/value-objects.js";
import { TS_NUMERIC, tsExact } from "./numeric-codec.js";
import { OWN_CALLER } from "./open-repository.js";
import { type PartPlace, placesBelow, rowOwner } from "./part-rows.js";
import { tsProvSibling } from "./prov-names.js";
import {
  domainClass,
  domainClassType,
  domainTypeRef,
  renderModuleType,
} from "./render-module-expr.js";
import { storedLocal } from "./stored-local.js";
import { T } from "./ts-symbols.js";

/** How a repository module holds the rows it turns into instances. */
export interface RowStore {
  /** The type of a root's row. */
  readonly root: string;
  /** The type of a row of `part`. */
  part(part: EntityPartIR): string;
  /** The type of a row of a value-object list with a table of its own. */
  list(list: ValueCollectionIR): string;
  /** A list or a part of the root that its row itself holds, read off `row`; undefined for one
   *  that is loaded from rows of its own. */
  own(member: FieldIR | ContainmentIR, row: string): string | undefined;
  /** A list a loaded row of a part carries beside its columns, read off `row`.  A row kept for a
   *  save carries none, so it is handed in all the same. */
  beside?(list: FieldIR, row: string): string;
}

/** The parameters of a `…FromRow` function. */
export const ROW = "row";
export const REST = "rest";

/** What the caller of a `…FromRow` function hands in beside the row, by member: what is loaded
 *  from rows of its own, and a masked payload, which depends on who asks. */
export interface GivenMember {
  readonly name: string;
  readonly type: string;
  readonly from:
    | { readonly kind: "loaded"; readonly map: string; readonly none: string }
    | { readonly kind: "beside"; read(row: string): string }
    | { readonly kind: "payload"; readonly field: FieldIR };
}

const isList = (t: TypeIR): boolean => isRefCollectionType(t) || isValueCollectionType(t);

const isField = (m: FieldIR | ContainmentIR): m is FieldIR => "type" in m;

/** The members of `agg` its `…FromRow` function is handed. */
export function givenOfRoot(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  store: RowStore,
): GivenMember[] {
  return [...agg.fields, ...agg.contains].flatMap((m): GivenMember[] => {
    if (isField(m) && !isList(m.type))
      return asksWhoReads(agg, m, ctx)
        ? [
            {
              name: m.name,
              type: `${renderModuleType(m.type)}${m.optional ? " | null" : ""}`,
              from: { kind: "payload", field: m },
            },
          ]
        : [];
    if (store.own(m, ROW) !== undefined) return [];
    const map = `${storedLocal(m.name)}${isField(m) && isRefCollectionType(m.type) ? "ByOwner" : "ByParent"}`;
    return [
      isField(m)
        ? {
            name: m.name,
            type: renderModuleType(m.type),
            from: { kind: "loaded", map, none: "[]" },
          }
        : givenPart(agg, m, map),
    ];
  });
}

const givenPart = (agg: EnrichedAggregateIR, c: ContainmentIR, map: string): GivenMember => ({
  name: c.name,
  type: `${domainClassType(agg, { name: c.partName })}${c.collection ? "[]" : " | null"}`,
  from: { kind: "loaded", map, none: c.collection ? "[]" : "null" },
});

/** The members of the part at `place` its `…FromRow` function is handed. */
export function givenOfPart(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  store: RowStore,
  place: PartPlace,
): GivenMember[] {
  return [
    ...place.part.fields
      .filter((f) => isValueCollectionType(f.type))
      .map(
        (f): GivenMember => ({
          name: f.name,
          type: renderModuleType(f.type),
          from: store.beside
            ? { kind: "beside", read: (row) => store.beside!(f, row) }
            : { kind: "loaded", map: partValueCollectionMap(place, f), none: "[]" },
        }),
      ),
    ...placesBelow(agg, ctx, place).map(({ containment, local }) =>
      givenPart(agg, containment, `${local}ByParent`),
    ),
  ];
}

/** The instance of `agg` its `row` and the `rest` make, as the database holds it. */
export function rootOfRow(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  store: RowStore,
): string {
  // A TPH concrete reads from the shared table, where its own (non-base)
  // columns are nullable (only this `kind`'s rows populate them). The `kind`
  // filter on every read guarantees they're present, so assert non-null on
  // hydrate — otherwise `string | null` columns fail the domain `_create`
  // signature under strict tsc.
  const forceNonNull = isTphConcrete(agg, ctx.aggregates);
  const given = givenOfRoot(agg, ctx, store);
  const handed = new Set(given.map((g) => g.name));
  const instance = rehydrated(domainClass(agg), given, [
    `id: ${T.Ids}.${agg.name}Id(${ROW}.id)`,
    ...agg.fields
      .filter((f) => !handed.has(f.name))
      .map(
        (f) =>
          `${f.name}: ${(isList(f.type) ? store.own(f, ROW) : undefined) ?? hydrateFieldExpr(f, ROW, ctx, forceNonNull)}`,
      ),
    ...provHydrateEntries(agg.fields, ROW),
    ...agg.contains
      .filter((c) => !handed.has(c.name))
      .map((c) => `${c.name}: ${store.own(c, ROW)}`),
  ]);
  return atRowVersion(agg, instance, ROW);
}

/** `instance` with the version of the stored `row` it is made of. */
export const atRowVersion = (agg: EnrichedAggregateIR, instance: string, row: string): string =>
  countsRowVersion(agg) ? `${T.atVersion}(${instance}, ${row}.${ROW_VERSION_FIELD})` : instance;

const rehydrated = (
  cls: string,
  given: readonly GivenMember[],
  entries: readonly string[],
): string =>
  [
    `${cls}._rehydrate({`,
    ...[...entries, ...(given.length > 0 ? [`...${REST}`] : [])].map((e) => `    ${e},`),
    "  })",
  ].join("\n");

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

function provHydrateEntries(fields: FieldIR[], rowVar: string): string[] {
  return fields
    .filter((f) => f.provenanced)
    .map((f) => `${tsProvSibling(f.name)}: ${rowVar}.${tsProvSibling(f.name)} ?? null`);
}

/** The part its `row` at `place` and the `rest` make. */
export function partOfRow(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  store: RowStore,
  place: PartPlace,
): string {
  const { part } = place;
  const given = givenOfPart(agg, ctx, store, place);
  const handed = new Set(given.map((g) => g.name));
  return rehydrated(domainClass(agg, part), given, [
    `id: ${T.Ids}.${part.name}Id(${ROW}.id)`,
    // The parent's id is branded to the entity whose clause holds the row, a sibling
    // part's for a nested one, matching the key it was loaded through.
    `parentId: ${T.Ids}.${place.key.key.owner}Id(${rowOwner(place, ROW)})`,
    ...part.fields
      .filter((f) => !handed.has(f.name))
      .map((f) => `${f.name}: ${hydrateFieldExpr(f, ROW, ctx)}`),
    ...provHydrateEntries(part.fields, ROW),
  ]);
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

/** Whether what `f` shows depends on who asks: the payload of a stored event with masked
 *  fields. */
const asksWhoReads = (agg: EnrichedAggregateIR, f: FieldIR, ctx: BoundedContextIR): boolean =>
  storedEventField(agg) === f.name && eventPayloadMasks({ events: letterEvents(ctx) }).length > 0;

/** The payload `f` of `row`, a row of `agg`, as the caller of the repository may read it. */
export const payloadShown = (
  agg: EnrichedAggregateIR,
  f: FieldIR,
  row: string,
  ctx: BoundedContextIR,
): string =>
  `${T.payloadFor}(${hydrateFieldExpr(f, row, ctx, isTphConcrete(agg, ctx.aggregates))}, ${T.stampedBy}(${OWN_CALLER}).currentUser)`;

export { storedLocal };
