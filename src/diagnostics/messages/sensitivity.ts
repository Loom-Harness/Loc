// The `sensitivity` family of the diagnostic-message catalog: `sensitive(…)` fields and the `sensitivity { … }` catalogue.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["sensitive", "sensitivity"] as const;

export const messages = {
  // src/ir/validate/checks/sensitivity-checks.ts, sensitive-flow-checks.ts
  "loom.sensitive-flow": (p: { workflow: unknown; field: unknown }) =>
    `workflow '${p.workflow}' routes its events by the \`sensitive\` value '${p.field}', and a routing key is written to log lines.  Route by an id instead.`,
  "loom.sensitive-tag-unknown": (p: { tag: unknown; field: unknown; subdomain: unknown }) =>
    p.subdomain === ""
      ? `'${p.field}' is tagged \`sensitive(${p.tag})\`, but its context sits in no subdomain, so no \`sensitivity { … }\` catalogue declares the tag.  Move the context into a subdomain that declares it.`
      : `'${p.field}' is tagged \`sensitive(${p.tag})\`, but subdomain '${p.subdomain}' declares no such category.  Add it to the subdomain's catalogue: \`sensitivity { ${p.tag} }\`.`,
  "loom.sensitive-served-unmasked": (p: { field: unknown; aggregate: unknown; tags: unknown }) =>
    `'${p.aggregate}.${p.field}' is declared \`sensitive(${p.tags})\` and a read serves it, so it must say who reads it: ` +
    `add \`mask unless <condition on currentUser>\` to redact it for every other caller, or mark it \`internal\` / \`secret\` so it is never served.`,
  "loom.sensitive-served-unmasked#workflow-state": (p: {
    field: unknown;
    aggregate: unknown;
    holder: unknown;
    tags: unknown;
  }) =>
    `'${p.aggregate}.${p.field}' is declared \`sensitive(${p.tags})\` and a read of the workflow's instances serves it to every caller.  ` +
    `Mark '${p.holder}' \`internal\` or \`secret\` so it is never served, or keep the value on an aggregate field that carries \`mask unless\`.`,
  "loom.sensitive-served-unmasked#value-object": (p: {
    field: unknown;
    aggregate: unknown;
    holder: unknown;
    valueObject: unknown;
    tags: unknown;
  }) =>
    `'${p.aggregate}.${p.field}' is declared \`sensitive(${p.tags})\` in value object '${p.valueObject}' and a read serves it, so it must say who reads it: ` +
    `add \`mask unless <condition on currentUser>\` to '${p.holder}', which holds it, or mark the field or '${p.holder}' \`internal\` / \`secret\`.`,
} satisfies Record<string, MessageEntry>;
