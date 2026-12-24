// What a declaration's `mask unless` says, for a reader outside `src/ir/`:
// `FieldIR` does not carry the predicate (`src/ir/types/lowered.ts`).

import type { ExprIR, FieldIR } from "../types/loom-ir.js";
import { loweredField } from "../types/lowered.js";

/** The predicate a caller must satisfy to see `f`'s declared value; undefined
 *  when the field declares no mask. */
export const fieldMask = (f: FieldIR): ExprIR | undefined => loweredField(f).maskUnless;

/** Whether `f` declares a mask, for a reader that needs only that: a wire
 *  type that admits null asks nothing about who may see the value. */
export const declaresMask = (f: FieldIR): boolean => fieldMask(f) !== undefined;
