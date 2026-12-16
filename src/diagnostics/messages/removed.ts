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
  "loom.removed-aggregate-layout-header": (p: { clause: unknown; value: unknown }) =>
    `\`${p.clause}: ${p.value}\` is no longer written on an aggregate header: storage layout is declared ` +
    `per aggregate on the context's \`resource\` binding, as \`${p.clause}: { <Aggregate>: ${p.value} }\`. ` +
    "Run `node scripts/codemod-binding-layout.mjs <files…>` to move every header clause onto its binding.",
  "loom.removed-binding-shape-scalar": (p: { value: unknown }) =>
    `A binding's \`shape:\` names the aggregates it applies to: write \`shape: { <Aggregate>: ${p.value} }\`, ` +
    "not a bare shape for the whole context. " +
    "Run `node scripts/codemod-binding-layout.mjs <files…>` to rewrite it.",
} as const satisfies Record<string, MessageEntry>;
