// The assembled registry: the partition files, the argument rows and the
// argument universe.  Row shapes and `fx` live in `name-slot-census.rows.ts`.

import { builtinCapabilities } from "../../src/macros/prelude.js";
import { shippedMacros } from "../../src/macros/stdlib/index.js";
import { ARG_ROWS } from "./name-slot-census.args.js";
import type { SlotRow } from "./name-slot-census.rows.js";
import { ROWS_A } from "./name-slot-census.rows-a.js";
import { ROWS_B } from "./name-slot-census.rows-b.js";
import { ROWS_C } from "./name-slot-census.rows-c.js";
import { ROWS_E } from "./name-slot-census.rows-e.js";

export { ARG_ROWS };

export const SLOT_ROWS: Readonly<Record<string, SlotRow>> = {
  ...ROWS_A,
  ...ROWS_B,
  ...ROWS_C,
  ...ROWS_E,
};

/** Every macro and built-in capability a `with` clause can name. */
export function ARG_UNIVERSE(): string[] {
  // The shipped macros, not the registry: registration is process-global, and a
  // test file sharing the worker may have added its own.
  return [...shippedMacros().map((m) => m.name), ...builtinCapabilities().keys()].sort();
}
