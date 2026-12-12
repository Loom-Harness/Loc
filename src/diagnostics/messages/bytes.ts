// The `bytes` family of the diagnostic-message catalog: the `bytes(max: N)`
// byte string — its maximum and the positions it stands in.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["bytes"] as const;

export const messages = {
  "loom.bytes-max": () =>
    "`bytes` declares its maximum size in bytes as part of the type: write `bytes(max: 65536)` (or `bytes(65536)`), with a maximum above zero.",
  "loom.bytes-position": (p: { position: unknown; positions: unknown }) =>
    `\`bytes\` is written as ${p.position}, but a byte string crosses only a route's request door, so it stands only as ${p.positions} of a \`command\` or \`query\` record. Store a reference to the bytes (a \`File\`) instead.`,
  "loom.bytes-record": (p: { kind: unknown; record: unknown }) =>
    `\`bytes\` is a field of ${p.kind} '${p.record}', but a byte string crosses only a route's request door, so it stands only on a \`command\` or \`query\` record.`,
} satisfies Record<string, MessageEntry>;
