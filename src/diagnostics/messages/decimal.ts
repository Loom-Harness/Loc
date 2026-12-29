// The `decimal` family of the diagnostic-message catalog: the size of a
// `decimal(p, s)`.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["decimal"] as const;

export const messages = {
  "loom.decimal-size": () =>
    "A `decimal` with a size names both: the digits in all and the digits behind the point. " +
    "Write `decimal(28, 10)` or `decimal(precision: 28, scale: 10)`, or `decimal` alone for a number without a fixed size.",
  "loom.decimal-size#bounds": (p: { max: unknown }) =>
    `A \`decimal\` holds 1 to ${p.max} digits in all, and no more digits behind the point than in all: ` +
    "`decimal(28, 10)` has 28, 10 of them behind the point.",
} satisfies Record<string, MessageEntry>;
