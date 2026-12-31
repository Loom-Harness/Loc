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
  "loom.sensitive-served-unmasked": (p: { row: unknown; field: unknown; tags: unknown }) =>
    `'${p.row}.${p.field}' is declared \`sensitive(${p.tags})\` and a read serves it, so it must say who reads it: ` +
    `add \`mask unless <condition on currentUser>\` to redact it for every other caller, or mark it \`internal\` / \`secret\` so it is never served.`,
  "loom.sensitive-served-unmasked#workflow-state": (p: {
    row: unknown;
    field: unknown;
    tags: unknown;
    holder: unknown;
  }) =>
    `'${p.row}.${p.field}' is declared \`sensitive(${p.tags})\` and a read of the workflow's instances serves it to every caller.  ` +
    `Mark '${p.holder}' \`internal\` or \`secret\` so it is never served, or keep the value on an aggregate field that carries \`mask unless\`.`,
  "loom.sensitive-served-unmasked#event": (p: {
    row: unknown;
    field: unknown;
    tags: unknown;
    holder: unknown;
  }) =>
    `event '${p.row}' field '${p.field}' is declared \`sensitive(${p.tags})\`, and the event is shown to callers: pushed to browsers, read from its stream, or read as a dead letter.  ` +
    `Mark '${p.holder}' \`internal\`: folds, reactions and other deployables still get it, and all three leave it out.  ` +
    `Or add \`mask unless <condition on currentUser>\`, which shows it to those callers in the stream and in a dead letter, never in a push.`,
  "loom.sensitive-served-unmasked#record": (p: { row: unknown; field: unknown; tags: unknown }) =>
    `'${p.row}.${p.field}' is declared \`sensitive(${p.tags})\` and is answered in clear to every caller of the route: a record cannot say who reads a field.  ` +
    `Leave the field out, or answer the aggregate whose field carries \`mask unless\`.`,
  "loom.sensitive-served-unmasked#query-projection": (p: {
    row: unknown;
    field: unknown;
    tags: unknown;
  }) =>
    `projection '${p.row}' column '${p.field}' is declared \`sensitive(${p.tags})\` and is answered in clear.  ` +
    `Leave it out, or write \`mask unless <condition on currentUser>\` on the field it reads, which the column then follows.`,
  "loom.sensitive-served-unmasked#value-object": (p: {
    row: unknown;
    field: unknown;
    tags: unknown;
    holder: unknown;
    valueObject: unknown;
  }) =>
    `'${p.row}.${p.field}' is declared \`sensitive(${p.tags})\` in value object '${p.valueObject}' and a read serves it, so it must say who reads it: ` +
    `add \`mask unless <condition on currentUser>\` to '${p.holder}', which holds it, or mark the field or '${p.holder}' \`internal\` / \`secret\`.`,
  // A value computed from a tagged `internal` field, which a read serves.
  "loom.sensitive-served-unmasked#derived": (p: { unit: unknown; via: unknown }) =>
    `\`derived\` '${p.unit}' is served, and it is computed from the \`sensitive\` field '${p.via}', which no read serves.  ` +
    `Write \`mask unless <condition on currentUser>\` on '${p.via}' in place of \`internal\`, which this value then follows, or make it a \`function\`, which no read serves.  ` +
    `\`exposed(…)\` accepts it.`,
  "loom.sensitive-served-unmasked#answered": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' answers a value computed from the \`sensitive\` field '${p.via}', which no read serves.  ` +
    `Write \`mask unless <condition on currentUser>\` on '${p.via}' in place of \`internal\` and hold the caller to it with \`requires\`, or leave the value out.  ` +
    `\`exposed(…)\` accepts this one answer.`,
  "loom.sensitive-served-unmasked#echoed": (p: { unit: unknown; via: unknown }) =>
    `'${p.unit}' passes a value computed from the \`sensitive\` field '${p.via}' to an operation or a value object whose rule names it in the \`params\` of its refusal, so a refused call answers it.  ` +
    `Check the value before the call.`,
  // A tagged value stored in a field without its tag.
  "loom.sensitive-copy-untagged": (p: {
    unit: unknown;
    via: unknown;
    target: unknown;
    tag: unknown;
  }) =>
    `'${p.unit}' stores a value computed from the \`sensitive\` field '${p.via}' in '${p.target}', which does not declare its tag.  ` +
    `Add \`${p.tag}\` to '${p.target}'.  ` +
    `\`exposed(…)\` around the value accepts this one store.`,
  "loom.sensitive-copy-untagged#served": (p: {
    unit: unknown;
    via: unknown;
    target: unknown;
    tag: unknown;
  }) =>
    `'${p.unit}' stores a value computed from the \`sensitive\` field '${p.via}' in '${p.target}', which does not declare its tag.  ` +
    `Add \`${p.tag}\` to '${p.target}' and, since a read serves it, \`mask unless <condition on currentUser>\` or \`internal\`.  ` +
    `\`exposed(…)\` around the value accepts this one store.`,
  "loom.sensitive-copy-untagged#counted": (p: { unit: unknown; via: unknown; target: unknown }) =>
    `'${p.target}' is computed over the rows that the \`where\` of projection '${p.unit}' picks by the \`sensitive\` field '${p.via}', so it answers that test.  ` +
    `Leave the column out, or write \`exposed(…)\` around the field in the \`where\` to accept it.`,
  "loom.sensitive-copy-untagged#column": (p: {
    unit: unknown;
    via: unknown;
    target: unknown;
    tag: unknown;
  }) =>
    `'${p.unit}' stores a value computed from the \`sensitive\` field '${p.via}' in '${p.target}', which does not declare its tag.  ` +
    `Add \`${p.tag}\` to '${p.target}' and, since the projection answers it, \`mask unless <condition on currentUser>\` to '${p.via}', which the column follows; or leave the column out.  ` +
    `\`exposed(…)\` around the value accepts this one store.`,
} satisfies Record<string, MessageEntry>;
