// What a declaration's `mask unless` says, for a reader outside `src/ir/`:
// `FieldIR` and `WireField` do not carry the predicate
// (`src/ir/types/lowered.ts`).  It reads the declaration and decides nothing,
// so it is in `util/`: the attack sweep reads it and stays independent of the
// plan it checks.
//
// The type stops the direct read; it does not stop a call.  `fieldMask`,
// `wireMask` and `maskedWireFields` hand the predicate to whoever imports this
// module, and which files may call them is held by the mask-point census
// (`test/system/mask-point-census.test.ts`).  A live emitter calls none of
// them: it asks `declaresMask` / `wireMaskable`, or is handed `seenWhen` by the
// plan function for the place it redacts.

import type { ExprIR, FieldIR, WireField } from "../types/loom-ir.js";
import { loweredField, loweredWireField } from "../types/lowered.js";

/** The predicate a caller must satisfy to see `f`'s declared value; undefined
 *  when the field declares no mask. */
export const fieldMask = (f: FieldIR): ExprIR | undefined => loweredField(f).maskUnless;

/** Whether `f` declares a mask, for a reader that needs only that: a wire
 *  type that admits null asks nothing about who may see the value. */
export const declaresMask = (f: FieldIR): boolean => fieldMask(f) !== undefined;

/** The predicate a caller must satisfy to see `w`'s value on the wire. */
export const wireMask = (w: WireField): ExprIR | undefined => loweredWireField(w).maskUnless;

/** Whether `w` can be withheld from a caller, for a reader that types it
 *  nullable and asks nothing about who may see it. */
export const wireMaskable = (w: WireField): boolean => wireMask(w) !== undefined;

/** A wire field some callers are not shown, with the predicate that shows it. */
export interface MaskedWireField extends WireField {
  readonly seenWhen: ExprIR;
}

/** The fields of `rows` some callers are not shown, in order. */
export const maskedWireFields = (rows: readonly WireField[]): MaskedWireField[] =>
  rows.flatMap((w) => {
    const seenWhen = wireMask(w);
    return seenWhen ? [{ ...w, seenWhen }] : [];
  });
