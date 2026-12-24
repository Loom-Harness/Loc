// The members a node carries that only `src/ir/` may read.
//
// `FieldIR` and `WireField` are the types everything outside `src/ir/` holds,
// and they have no `maskUnless`: whether a value may leave the service is the plan's answer
// (`src/ir/plan/mask-of.ts`), so a generator that reads the predicate off a
// field does not compile.  The object is the same one; the functions here are
// the only way from the narrow type to the full one.
//
// This module is not in the `loom-ir.ts` barrel, and only `src/ir/` imports
// it, types included (`test/platform/pipeline-layering.test.ts`): every member
// added here is optional, so the narrow type is assignable to the full one and
// naming the full type is enough to read it.

import type { ExprIR } from "./expr.js";
import type { FieldIR, WireField } from "./members.js";

/** A `mask unless <expr>` read-mask predicate (authorization.md §5) — a
 *  `currentUser`-only bool (+ constants, never the row, like a `requires`
 *  gate).  The field's wire value is REDACTED (null) UNLESS it holds; every
 *  wire consumer that redacts reads it, and the reference OpenAPI document
 *  types the field nullable.  Absent = the field is always visible. */
interface Masked {
  maskUnless?: ExprIR;
}

/** A field as lowering builds it. */
export interface LoweredFieldIR extends FieldIR, Masked {}

export const loweredField = (f: FieldIR): LoweredFieldIR => f;

/** A wire field as the projections build it: a `property` row carries its
 *  originating field's mask. */
export interface LoweredWireField extends WireField, Masked {}

export const loweredWireField = (w: WireField): LoweredWireField => w;
