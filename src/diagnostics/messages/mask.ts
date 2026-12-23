// Diagnostic wording: the `mask unless` label flow (docs/auth.md, "Where a
// masked value flows").
//
// Every `loom.mask-…` code lives here; `../messages.ts` merges the families
// into `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts`
// fails on a key filed under the wrong family.

import { type MessageEntry, misfitBranch } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["mask"] as const;

export const messages = {
  "loom.mask-unless-not-bool": (p: { branch?: unknown; name: unknown; actual: unknown }) =>
    `'mask unless' on '${p.name}' must be of type 'bool', got '${p.actual}'.${misfitBranch(p.branch)}`,
  "loom.mask-flow#result": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' answers a value computed from the \`mask unless\` field '${p.via}', which no ` +
    `serializer redacts once it is copied out. Return the aggregate's response, hold the caller to ` +
    `the mask with \`requires\` or a branch on it, or write \`exposed\` on the field to accept it.`,
  "loom.mask-flow#echoed": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' passes a value computed from the \`mask unless\` field '${p.via}' to an operation ` +
    `whose rule names it in the \`params\` of its refusal, so a refused call answers it. Hold the ` +
    `caller to the mask with \`requires\`, or check the value before the call.`,
} satisfies Record<string, MessageEntry>;
