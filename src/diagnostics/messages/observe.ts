// The `observe` family of the diagnostic-message catalog: the `observe` lifecycle member — what its body may contain and where it may be declared.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

/** The code first-segments this family owns. */
export const segments = ["observe"] as const;

export const messages = {
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/observe-checks.ts
  // ----------------------------------------------------------------------
  "loom.observe-body-statement": (p: { aggregate: unknown; kind: unknown }) =>
    `${p.aggregate}: an \`observe\` body never changes its host or does work of its own: it may \`emit\`, \`let\`, \`if\` and \`match\`, and append a row with \`X.create(…)\`, not '${p.kind}'. Move the change into the operation or lifecycle body that causes it.`,
  "loom.observe-body-effect": (p: { aggregate: unknown; what: unknown }) =>
    `${p.aggregate}: an \`observe\` guard or body reads no repository and sends nothing, but it contains ${p.what}. It may read \`this\`, \`persisted\`, \`currentUser\` and \`now()\`, and \`emit\` an event.`,
  "loom.observe-body-effect#create": (p: { aggregate: unknown; target: unknown }) =>
    `${p.aggregate}: an \`observe\` body creates a '${p.target}' row only as a statement of its own (\`${p.target}.create(…)\`), which appends the row; it cannot bind or read the row it creates.`,
  "loom.observe-body-effect#append-mutable": (p: { aggregate: unknown; target: unknown }) =>
    `${p.aggregate}: an \`observe\` body may only append to an append-only aggregate, one that refuses every update and delete (\`is appendOnly\`); '${p.target}' accepts them.`,
  "loom.observe-body-effect#append-observed": (p: { aggregate: unknown; target: unknown }) =>
    `${p.aggregate}: an \`observe\` body may not append to '${p.target}', which has observers of its own: an appended row runs no observer.`,
  "loom.observe-audited": (p: { aggregate: unknown; action: unknown }) =>
    `${p.aggregate}: the aggregate is \`changeAudited\`, which records every change of its rows, so '${p.action}' may not also be \`audited\`. Drop \`audited\` from the aggregate and its actions.`,
  "loom.observe-frozen-public-only": (p: {
    aggregate: unknown;
    deployable: unknown;
    platform: unknown;
  }) =>
    `${p.aggregate}: on deployable '${p.deployable}' (platform ${p.platform}, frozen) \`changeAudited\` records its public operations, creates and destroys only, in \`audit_records\`. A row written by a workflow, a reaction or a handler's own body is not recorded there; a live backend records every written row.`,
  "loom.observe-event-log": (p: { aggregate: unknown }) =>
    `${p.aggregate}: an \`observe\` member on an event-sourced aggregate (\`persistedAs: eventLog\`) is refused: its save is the event append, and no target renders an observer on it. Observe the events it emits from a workflow subscription instead.`,
  "loom.observe-persisted-on-create": (p: { aggregate: unknown }) =>
    `${p.aggregate}: an \`observe\` member listing \`onCreate\` cannot read \`persisted\`: a created row has no stored state before the write. List \`onCreate\` in an observer of its own.`,
  "loom.observe-persistence-unsupported": (p: { aggregate: unknown; deployable: unknown }) =>
    `${p.aggregate}: an \`observe\` member is rendered on the drizzle save only, and deployable '${p.deployable}' uses \`persistence: mikroorm\`.`,
};
