// The `snapshot` family of the diagnostic-message catalog: the `snapshot(x)` and
// `changes(a, b)` stdlib calls over an aggregate's snapshot record.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["snapshot"] as const;

export const messages = {
  "loom.snapshot-operand": (p: { call: unknown; takes: unknown }) =>
    `\`${p.call}\` takes ${p.takes}.`,
  "loom.snapshot-no-response": (p: { aggregate: unknown }) =>
    `A snapshot of '${p.aggregate}' is its read record without the managed and token fields, and '${p.aggregate}' declares no response record, so it has nothing to snapshot. Declare \`response ${p.aggregate}Response\` (or scaffold it with the aggregate's handlers).`,
} satisfies Record<string, MessageEntry>;
