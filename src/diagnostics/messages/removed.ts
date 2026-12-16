// The `removed` family of the diagnostic-message catalog: one code per
// spelling the language dropped (`loom.removed-<form>`), each naming the
// spelling that replaces it.  The old form still PARSES so the error can point
// at it; the validator in `src/language/validators/removed-forms.ts` raises it.
// Every such code lives here so one review removes the whole set.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["removed"] as const;

export const messages = {
  "loom.removed-union-bar": () =>
    "A union of payloads is spelled with `or`: write `payload Result = Ok or Failed`, not `Ok | Failed`.",
  "loom.removed-valueobject": () => "`valueobject` is spelled `valueObject` (capital O).",
  "loom.removed-backfill-equals": () =>
    "A migration backfill is assigned with `:=`: write `Order.status := <expr>`, not `Order.status = <expr>`.",
  "loom.removed-event-sourced": () =>
    "A workflow is event-sourced with `persistedAs: eventLog` (as an aggregate is), not `eventSourced`.",
  "loom.removed-retrieval-where-colon": () =>
    "A retrieval's `where` takes no colon: write `where <expr>`, not `where: <expr>`.",
  "loom.removed-string-role": (p: { name: unknown }) =>
    `A role is named bare, not as a string: write \`${p.name}\` (declared in \`roles { … }\`), not \`"${p.name}"\`.`,
  "loom.removed-string-permission": (p: { name: unknown }) =>
    `A permission is named bare, not as a string: write \`${p.name}\` (declared in \`permissions { … }\`, or \`Sub.permissions.${p.name}\` from another subdomain), not \`"${p.name}"\`.`,
} as const satisfies Record<string, MessageEntry>;
