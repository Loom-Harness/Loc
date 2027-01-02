// The columns a backfill step fills (`migration "…" { Agg.field := <value> }`).
//
// ```ddd
// Warehouse.address := Address { street: code, city: "Vilnius" }
// ```
//
//   address_street := code
//   address_city   := 'Vilnius'
//
// A value object is stored in a column per leaf (`storedColumns`), so its step
// fills each of them from the part of the construction that is stored there.  The
// phase-⑦ check judges these parts and the migration builder renders them.

import type { ExprIR, FieldIR, TypeIR } from "../types/loom-ir.js";
import { findValueObjectInScope, type TypeScope } from "../util/reachable-types.js";
import { type StoredField, storedColumns } from "./stored-columns.js";

export interface BackfillColumn {
  readonly column: string;
  /** The members from the field down to the value (`["geo", "lat"]`). */
  readonly path: readonly string[];
  readonly type: TypeIR;
  readonly nullable: boolean;
  /** The value lies in an optional value object: its columns are set or null
   *  together (`CheckKind` `voNullConsistent`), and two updates are not one. */
  readonly together: boolean;
  readonly value: ExprIR;
}

const isNull = (e: ExprIR): boolean => e.kind === "literal" && e.lit === "null";
const written = (e: ExprIR): ExprIR => (e.kind === "paren" ? written(e.inner) : e);

/** The columns of `field`, a scalar or a value object, and what `value` puts in each;
 *  undefined where the value of a value object is not written out part by part. */
export function backfillColumns(
  field: StoredField,
  value: ExprIR,
  scope: TypeScope,
): BackfillColumn[] | undefined {
  const out: BackfillColumn[] = [];
  for (const c of storedColumns(field, scope, "tables")) {
    let part = value;
    let together = false;
    for (const [i, member] of c.path.entries()) {
      part = written(part);
      if (isNull(part)) break;
      if (part.kind !== "call" || part.callKind !== "value-object-ctor") return undefined;
      const arg = part.args[part.argNames?.indexOf(member) ?? -1];
      if (arg === undefined) return undefined;
      part = arg;
      together ||=
        i < c.path.length - 1 &&
        valueObjectMember(field.type, c.path.slice(0, i + 1), scope)?.type.kind === "optional";
    }
    const { column, path, type, nullable } = c;
    out.push({ column, path, type, nullable, together, value: part });
  }
  return out;
}

/** The field at the end of `path`, which starts in the value object `type`. */
export function valueObjectMember(
  type: TypeIR,
  path: readonly string[],
  scope: TypeScope,
): FieldIR | undefined {
  let at: TypeIR | undefined = type;
  let found: FieldIR | undefined;
  for (const member of path) {
    const inner: TypeIR | undefined = at?.kind === "optional" ? at.inner : at;
    if (inner?.kind !== "valueobject") return undefined;
    found = findValueObjectInScope(scope, inner.name)?.fields.find((f) => f.name === member);
    at = found?.type;
  }
  return found;
}
