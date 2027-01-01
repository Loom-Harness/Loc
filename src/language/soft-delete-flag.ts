/** The field the built-in `softDeletable` capability adds (`src/macros/prelude.ts`)
 *  and whose query filter (`filter not this.isDeleted`) hides a flagged row from
 *  every read. */
export const SOFT_DELETE_FLAG = "isDeleted";
