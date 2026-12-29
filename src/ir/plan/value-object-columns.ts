// A stored value object is its LEAF columns (D-ONE-SCHEMA).
//
// The shared phase-⑨ `MigrationsIR` flattens a value-object field into one
// column per leaf, named by joining the snake-cased field chain with `_`
// (`offer: Offer { price: Money { amount } }` → `offer_price_amount`).  Every
// persistence mapping that reads or writes such a field — an aggregate row, a
// contained part, a folded projection row, a workflow's state row — derives the
// same leaves here, so a mapping cannot drift away from the columns the
// migrations create.  A whole field's columns are `storedColumns`
// (`stored-columns.ts`), and `test/system/stored-columns-census.test.ts` compares
// what the node mappings declare with the shared schema.
//
// A value-object COLLECTION is not flattened here: it is a child table keyed by
// `(parent_fk, ordinal)` (`valueCollectionsFor`, `ir/util/value-collections.ts`).

import { nestedKey } from "../../util/naming.js";
import type { TypeIR } from "../types/loom-ir.js";
import { type ColumnField, leafColumn, valueColumn } from "../util/column-name.js";
import {
  findValueObjectInScope,
  type ScopeEnum,
  type ScopeValueObject,
  type TypeScope,
} from "../util/reachable-types.js";

/** The value objects a leaf derivation may have to look through. */
export type ValueObjectScope = TypeScope<ScopeEnum, ScopeValueObject>;

/** One leaf column behind a value-object field. */
export interface VoLeaf {
  /** The joined field chain (`stAtTime`) — the row PROP name the node
   *  mappings declare. */
  readonly prop: string;
  /** The column the shared schema names for it (`st_at_time`). */
  readonly column: string;
  /** The nested path from the value-object field down (`["atTime"]`). */
  readonly path: readonly string[];
  /** The leaf's own domain type, with `optional` already unwrapped. */
  readonly type: TypeIR;
  /** The context declaring the value object that holds the leaf, where that is
   *  not the owner's: an id the leaf names bare is of that context. */
  readonly home?: string;
  /** True when the leaf's COLUMN is nullable — its own `T?`, or an optional
   *  ancestor (the field itself included when it is optional). */
  readonly nullable: boolean;
  /** True when an ANCESTOR is optional, so an in-memory read hops with `?.`.
   *  A leaf that is merely optional ITSELF sits on a present object. */
  readonly viaOptional: boolean;
  /** True when the leaf field itself is declared optional (`T?`). */
  readonly optional: boolean;
}

/** `t` with a single `optional` layer removed, and whether one was there. */
function unwrap(t: TypeIR): { inner: TypeIR; optional: boolean } {
  return t.kind === "optional" ? { inner: t.inner, optional: true } : { inner: t, optional: false };
}

/** Is this field's type a value object (through an `optional`) whose
 *  declaration is in scope?  A value-object collection is not. */
export function isFlattenedValueObject(t: TypeIR, scope: ValueObjectScope): boolean {
  const { inner } = unwrap(t);
  return inner.kind === "valueobject" && !!findValueObjectInScope(scope, inner.name);
}

/** A leaf before its column is named: the fields below the value-object field,
 *  outermost first. */
type NamelessLeaf = Omit<VoLeaf, "column"> & { readonly fields: readonly ColumnField[] };

/** The leaf columns a value-object field flattens into, in declaration order.
 *  Empty when `t` is not a value object in scope, so a non-empty result is the
 *  "this field is flattened" test.  A nested value object whose declaration is
 *  not in scope is one leaf named for its field.  An empty `prop` names the
 *  columns of a value-object collection's child table, which carry no field
 *  prefix (`street`, `geo_lat`). */
export function voLeaves(prop: string, t: TypeIR, scope: ValueObjectScope): VoLeaf[] {
  return leavesOf(prop, t, scope).map(({ fields, ...leaf }) => ({
    ...leaf,
    column: fields.reduce(leafColumn, prop && valueColumn(prop)),
  }));
}

function leavesOf(
  prop: string,
  t: TypeIR,
  scope: ValueObjectScope,
  outerHome?: string,
): NamelessLeaf[] {
  const { inner, optional } = unwrap(t);
  if (inner.kind !== "valueobject") return [];
  const vo = findValueObjectInScope(scope, inner.name);
  if (!vo) return [];
  const home = inner.context ?? outerHome;
  return vo.fields.flatMap((f): NamelessLeaf[] => {
    const { inner: fi, optional: fo } = unwrap(f.type);
    const selfOptional = fo || !!f.optional;
    const childProp = prop ? nestedKey(prop, f.name) : f.name;
    const nested = leavesOf(childProp, fi, scope, home);
    if (nested.length > 0) {
      return nested.map((l) => ({
        ...l,
        path: [f.name, ...l.path],
        fields: [f, ...l.fields],
        nullable: l.nullable || optional || selfOptional,
        viaOptional: l.viaOptional || optional || selfOptional,
      }));
    }
    return [
      {
        prop: childProp,
        path: [f.name],
        fields: [f],
        type: fi,
        ...(home !== undefined ? { home } : {}),
        nullable: optional || selfOptional,
        viaOptional: optional,
        optional: selfOptional,
      },
    ];
  });
}

/** Whether a PRESENT value object of type `t` always sets some leaf
 *  ({@link requiredLeaves} is not empty). */
export function requiresSomeLeaf(t: TypeIR, scope: ValueObjectScope): boolean {
  return leavesOf("", unwrap(t).inner, scope).some((l) => !l.nullable);
}

// When an OPTIONAL value object stored as leaf columns reads back as absent.
//
// One rule, on every reader: the value object is absent when every column of a
// leaf it REQUIRES is NULL.  A value object with no required leaf cannot be
// told apart from one whose leaves are all unset, so it is absent when every
// leaf is NULL (`loom.value-object-no-required-field` hints at that shape).  The
// shared null-consistency CHECK (`valueObjectChecks`, `migrations-builder.ts`)
// makes the rule exact: when the required leaves are NULL, so is every other
// leaf.  Each reader renders "absent when every probed leaf is NULL" in its own
// language; none re-derives which leaves to probe
// (`test/system/value-object-absence-census.test.ts`).  EF Core and Hibernate
// map the value object through the ORM, whose own existence rule answers the
// same on every row the CHECK admits; the multi-backend matrix's absence cells
// keep that true.

/** The leaves a PRESENT value object of type `t` (with or without its
 *  `optional`) requires: those whose column is NULL only when the value object
 *  is absent. */
function requiredLeaves(prop: string, t: TypeIR, scope: ValueObjectScope): VoLeaf[] {
  // Leaves of the present value object: `nullable` is then the leaf's own
  // optionality (or an optional value object inside it).
  return voLeaves(prop, unwrap(t).inner, scope).filter((l) => !l.nullable);
}

/** The leaves of the optional value-object field `prop` (of value-object type
 *  `t`, with or without its `optional`) whose all-NULL reads as absent: its
 *  required leaves, else all of them. */
export function absenceProbe(prop: string, t: TypeIR, scope: ValueObjectScope): VoLeaf[] {
  const required = requiredLeaves(prop, t, scope);
  return required.length > 0 ? required : voLeaves(prop, unwrap(t).inner, scope);
}
