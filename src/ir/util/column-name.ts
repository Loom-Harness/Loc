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

import { snake } from "../../util/naming.js";
import { TENANT_COLUMN, TENANT_FIELD } from "../../util/tenant-names.js";
import type { TypeIR } from "../types/loom-ir.js";

/** A stored field as far as its column's name depends on it. */
export interface ColumnField {
  readonly name: string;
  readonly type: TypeIR;
}

/** The column of `field`: its name in snake case. */
export function columnOf(field: ColumnField): string {
  const type = field.type.kind === "optional" ? field.type.inner : field.type;
  return type.kind === "id" ? referenceColumn(field.name) : valueColumn(field.name);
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
 *  `X id`: an index over it is keyed by its name alone. */
export function referenceColumn(name: string): string {
  // A row's own tenant is `tenant_id` on every table that has one.
  if (name === TENANT_FIELD) return TENANT_COLUMN;
  return snake(name);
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
