// Which columns a field occupies.
//
// ```ddd
// valueObject Offer { price: Money }
// aggregate Order { offer: Offer  total: int provenanced }
// ```
//
//   offer → offer_price_amount    numeric(19,4)
//           offer_price_currency  text
//   total → total                 integer
//           total_provenance      jsonb, nullable   (`lineageColumn`)
//
// The migration creates these columns and each ORM mapping of the live backend
// declares them again, so a name, a type, a nullability or a sibling that two of
// them derive differently is a query of a column nobody made.  All of them
// render the list this module answers.  Keys, constraints, defaults and the
// spelling of a type in an ORM stay with the reader.
//
// `test/system/stored-columns-census.test.ts` compares the tables both node
// mappings declare with the `MigrationsIR` of the same corpus models.
//
// Not covered: a document-shaped aggregate and an event stream, whose rows hold
// no column per field.

import type { TypeIR } from "../types/loom-ir.js";
import type { ColumnType } from "../types/migrations-ir.js";
import { idColumn, primitiveCodec } from "../util/codec.js";
import { type ColumnField, columnOf, valueColumn } from "../util/column-name.js";
import { isRefCollectionType } from "../util/ref-collection.js";
import { isValueCollectionType } from "../util/value-collections.js";
import { type ValueObjectScope, voLeaves } from "./value-object-columns.js";

/** One column a field is stored in. */
export interface StoredColumn {
  /** The key of the value in a flat row: the field, or the joined chain of
   *  fields below it (`offerPriceAmount`). */
  readonly prop: string;
  readonly column: string;
  /** The members from the field down to the value; empty when the column holds
   *  the field itself. */
  readonly path: readonly string[];
  /** The model type of the stored value, with `optional` unwrapped. */
  readonly type: TypeIR;
  /** The context an id in `type` is of when it names none (`VoLeaf.home`). */
  readonly home?: string;
  readonly columnType: ColumnType;
  readonly nullable: boolean;
}

/** A field as far as its columns depend on it. */
export interface StoredField extends ColumnField {
  readonly optional?: boolean;
}

/** Where a row keeps its lists.
 *
 *  - `tables`: beside the row.  `X id[]` is a join table and a list of value
 *    objects a child table (`elementColumns`), so neither takes a column.
 *  - `state`: the row of a workflow or a fold.  It has no join tables, so
 *    `X id[]` is one json column; a list of value objects is not stored.
 *  - `row`: `shape: embedded`.  Both are a column. */
export type ListPlace = "tables" | "state" | "row";

/** The columns of `field`, in the order the table declares them. */
export function storedColumns(
  field: StoredField,
  scope: ValueObjectScope,
  lists: ListPlace,
): StoredColumn[] {
  const type = field.type.kind === "optional" ? field.type.inner : field.type;
  const nullable = !!field.optional || field.type.kind === "optional";
  const own = (columnType: ColumnType): StoredColumn[] => [
    { prop: field.name, column: columnOf(field), path: [], type, columnType, nullable },
  ];
  if (isRefCollectionType(type)) return lists === "tables" ? [] : own({ kind: "json" });
  if (isValueCollectionType(type)) return lists === "row" ? own(columnTypeOf(type)) : [];
  const leaves = leafColumns(field.name, { type, nullable }, scope);
  return leaves.length > 0 ? leaves : own(columnTypeOf(type));
}

/** The columns one element of a list of `valueObject` takes in the list's child
 *  table, after the owner's key and the ordinal. */
export function elementColumns(valueObject: string, scope: ValueObjectScope): StoredColumn[] {
  return leafColumns(
    "",
    { type: { kind: "valueobject", name: valueObject }, nullable: false },
    scope,
  );
}

function leafColumns(
  prop: string,
  of: { readonly type: TypeIR; readonly nullable: boolean },
  scope: ValueObjectScope,
): StoredColumn[] {
  return voLeaves(prop, of.type, scope).map((l) => ({
    prop: l.prop,
    column: l.column,
    path: l.path,
    type: l.type,
    ...(l.home !== undefined ? { home: l.home } : {}),
    columnType: columnTypeOf(l.type),
    nullable: l.nullable || of.nullable,
  }));
}

/** The column beside a `provenanced` field that holds the lineage of its current
 *  value.  Every table lists them after the columns of its fields. */
export function lineageColumn(field: {
  readonly name: string;
  readonly provenanced?: boolean;
}):
  | { readonly column: string; readonly columnType: ColumnType; readonly nullable: true }
  | undefined {
  if (!field.provenanced) return undefined;
  return {
    column: `${valueColumn(field.name)}_provenance`,
    columnType: { kind: "json" },
    nullable: true,
  };
}

/** The neutral type of a column holding a value of model type `t`. */
export function columnTypeOf(t: TypeIR): ColumnType {
  switch (t.kind) {
    case "primitive":
      return primitiveCodec(t).column;
    case "id":
      return idColumn();
    case "enum":
      return { kind: "text" };
    case "valueobject":
    case "entity":
      return { kind: "json" };
    case "array":
      return { kind: "array", inner: columnTypeOf(t.element) };
    case "optional":
      return columnTypeOf(t.inner);
    case "action":
    case "slot":
    case "genericInstance":
    case "union":
    case "none":
      throw new Error(`internal: a '${t.kind}' is never stored`);
  }
}
