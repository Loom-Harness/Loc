// The EXACT RANGE of Loom's two integral primitives — one statement of the
// contract, consumed from BOTH sides of the pipeline (M-T5.23 /
// `D-LONG-AVG-DEFAULTS`).
//
// It lives in `src/util/` for the layering reason CLAUDE.md states: a helper
// consumed across layers belongs at the layer its consumers live at.  The
// AST validator (`src/language/validators/numeric-literals.ts`, phase ④) and
// the read-boundary emitters (`src/generator/_numeric/**` and the five
// backends) both need the same numbers, and `language → generator` is the
// wrong direction for an import.
//
// `int` persists as Postgres `integer` and publishes `format: int32` on every
// backend, so int32 is its range by construction — the same bound the node
// route layer declares on an inbound `int` (`INT32_RANGE`) and python's `Int32`
// annotation carries (`Field(ge=…, le=…)`).
//
// `long` persists as `bigint` and is int64 (`D-LONG-AVG-DEFAULTS`).  A JS
// `number` is exact only to 2^53−1, so the bounds are `bigint`s here, node holds
// a `long` as a `bigint`, and the wire carries its decimal text.

/** Inclusive bounds of a declared `int` — Postgres `integer` / `format: int32`. */
export const INT32_MIN = -2147483648;
export const INT32_MAX = 2147483647;

/** The refusal every backend sends for a wire `int` outside the int32 range —
 *  the `errors[].message` of a 422 at the field's pointer (RS-42).  ONE text,
 *  owned here rather than by any framework, because each framework's own
 *  wording differs (zod's "Too big: expected number to be <=2147483647",
 *  pydantic's "Input should be less than or equal to …") and two of them (Jackson,
 *  System.Text.Json) only fail the whole body.  Spelled like
 *  `MONEY_RANGE_MESSAGE` so a client sees one family of range refusals.  No
 *  value is appended: java and .NET learn of the overflow from the JSON
 *  reader, which reports the path but not the literal. */
export const INTEGER_RANGE_MESSAGE = "Integer out of range";

/** Inclusive bounds of a declared `long` — Postgres `bigint` / int64. */
export const LONG_MIN = -(2n ** 63n);
export const LONG_MAX = 2n ** 63n - 1n;

/** The largest integer a JS `number` holds exactly.  A frozen target, which
 *  refuses a `long` at its wire (`type:long@wire`), bounds one it computes with
 *  by this range. */
export const SAFE_INTEGER_MAX = 9007199254740991;
export const SAFE_INTEGER_MIN = -9007199254740991;

/** Whether a JS `number` holds `value` exactly as an integer. */
export function isExactInteger(value: number): boolean {
  return Number.isInteger(value) && value >= SAFE_INTEGER_MIN && value <= SAFE_INTEGER_MAX;
}
