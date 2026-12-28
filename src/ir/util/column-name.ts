// The one spelling of a field's SQL column.
//
// A column is created by the migration chain and named again by every statement
// that reaches it: the ORM schemas, the raw SQL of the stores, projections and
// jobs, the index suggestions, the leak sweep.  Two spellings of one field are a
// read of a column that does not exist, so the name is decided here and each of
// them asks for it.  `test/system/column-names-census.test.ts` refuses a column
// spelled by hand (`snake(field.name)`) on the live path; the frozen emitters
// spell their own.
//
// A caller passes the FIELD, with its type, not only its name: whether a column
// refers to another row is a fact of the type.  A caller that holds a name and
// the declaration it belongs to asks `columnNamed`; one whose name cannot be a
// reference (a containment, a collection, a sorted text) says so with
// `valueColumn`.
//
// A reference column is `<name>_id` in a schema a live backend owns.  A frozen
// backend keeps the names its emitters spell, the field's alone, so which rule
// holds is a fact of the deployable that owns the tables (`columnNamingOf`).
// The shared helpers both kinds call (`voLeaves`, `uniqueKeyIndex`, …) do not
// carry it: whoever derives a schema or emits a project opens a scope
// (`withColumnNaming`), and a column asked for outside one is an error, not a
// guess.  `column-names-census.test.ts` lists the places that open it.

import { factsFor } from "../../platform/metadata.js";
import { snake } from "../../util/naming.js";
import type { TypeIR } from "../types/loom-ir.js";
import type { ColumnType } from "../types/migrations-ir.js";
import { idColumn } from "./codec.js";

/** A stored field as far as its column's name depends on it. */
export interface ColumnField {
  readonly name: string;
  readonly type: TypeIR;
}

/** How the tables of one owner name a reference: `<name>_id`, or after the
 *  field alone. */
export type ColumnNaming = "reference-id" | "field-name";

/** The naming of the tables `owner` creates.  Without an owner (a module no
 *  backend stores yet) a schema is derived as a live backend's. */
export function columnNamingOf(owner: { readonly platform: string } | undefined): ColumnNaming {
  return owner && factsFor(owner.platform)?.frozen === true ? "field-name" : "reference-id";
}

let naming: ColumnNaming | undefined;

/** Derive with the columns named by `as`.  Synchronous: across an `await`
 *  another owner's scope could open inside this one. */
export function withColumnNaming<T>(as: ColumnNaming, derive: () => T): T {
  const outer = naming;
  naming = as;
  try {
    const result = derive();
    if (result instanceof Promise)
      throw new Error(
        "withColumnNaming: the derivation is asynchronous; scope its synchronous parts",
      );
    return result;
  } finally {
    naming = outer;
  }
}

/** How the tables being derived name their columns. */
export function columnNamingInForce(): ColumnNaming {
  if (naming === undefined)
    throw new Error(
      "internal: a column is named outside withColumnNaming, so its owner is unknown",
    );
  return naming;
}

/** The column of `field`. */
export function columnOf(field: ColumnField): string {
  columnNamingInForce();
  const type = field.type.kind === "optional" ? field.type.inner : field.type;
  return type.kind === "id" ? referenceColumn(field.name) : valueColumn(field.name);
}

/** The type of a `tenant_id` column the runtime declares itself: the registry's
 *  id where a live backend owns the table, text where a frozen one does. */
export function tenantColumnType(): ColumnType {
  return columnNamingInForce() === "field-name" ? { kind: "text" } : idColumn();
}

/** The column of the field `name` of a declaration with `fields`.  Every row
 *  has an `id`, which no declaration lists. */
export function columnNamed(fields: readonly ColumnField[], name: string): string {
  if (name === "id") return "id";
  const field = fields.find((f) => f.name === name);
  if (!field) throw new Error(`internal: no stored field '${name}' to name a column after`);
  return columnOf(field);
}

/** The column of a field whose type the caller has already found to be an
 *  `X id`.  A trailing `Id`, `ID` or `_id` of the name is not said twice:
 *  `customerId: Customer id` is `customer_id`, as `customer: Customer id` is,
 *  never `customer_id_id`. */
export function referenceColumn(name: string): string {
  if (columnNamingInForce() === "field-name" || name === "id") return snake(name);
  return `${snake(name).replace(/(?<=.)_id$/, "")}_id`;
}

/** The column of a member that never refers to another row: a containment or a
 *  collection stored on the owner's row, a text or enum a query sorts by. */
export function valueColumn(name: string): string {
  return snake(name);
}

/** The column of `field` inside a flattened value object whose own column path
 *  is `prefix` (`""` for the elements of a value-object list, which carry no
 *  prefix). */
export function leafColumn(prefix: string, field: ColumnField): string {
  return prefix ? `${prefix}_${columnOf(field)}` : columnOf(field);
}

/** The column of a child row that names the row it belongs to: a part's, a
 *  value-object list's or a join row's, after the owner's declared name. */
export function ownerKeyColumn(owner: string): string {
  return `${snake(owner)}_id`;
}
