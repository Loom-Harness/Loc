// The `removed` family of the diagnostic-message catalog: one code per form
// the language dropped (`loom.removed-<form>`), each naming what replaces it.
// The old form still PARSES so the error can point at it; the validator in
// `src/language/validators/removed-forms.ts` raises it.  Every such code lives
// here so one review removes the whole set.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["removed"] as const;

export const messages = {
  "loom.removed-resource-kind": (p: { kind: unknown }) =>
    `\`kind: ${p.kind}\` is not a resource kind: no backend realizes it. Drop the resource, or bind the context's data with \`kind: state\` (relational) or \`kind: eventLog\`.`,
  "loom.removed-resource-knob": (p: { knob: unknown }) =>
    p.knob === "ttl"
      ? "`ttl` takes a duration with a unit (`ttl: 60s`, `5m`, `1h`, `1d`), not a bare number."
      : `\`${p.knob}\` is not a resource knob: it configured the dropped \`snapshot\` kind. Remove it.`,
} as const satisfies Record<string, MessageEntry>;
