// The `observe` family of the diagnostic-message catalog: the `observe` lifecycle member — what its body may contain and where it may be declared.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

/** The code first-segments this family owns. */
export const segments = ["observe", "disclosure"] as const;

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
  "loom.observe-gate-unsatisfiable": (p: { aggregate: unknown; target: unknown; gate: unknown }) =>
    `${p.aggregate}: its observer appends a '${p.target}' through its \`create\`, which is gated by \`requires ${p.gate}\`. An appended row is created by the system principal (every claim is absent, \`currentUser.isSystem\` is true), and the gate never admits that one, so every write or read the observer follows would fail. Admit it in the gate: \`requires currentUser.isSystem || ${p.gate}\`.`,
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
  "loom.observe-mixed-join-points": (p: { writes: unknown }) =>
    `An \`observe\` member lists the join points of a response (\`onRead\`, \`onDisclose\`) or those of a save, not both: a save's body reads the written row as \`this\`, a response's reads the served row as \`served\`. Move \`${p.writes}\` into an \`observe\` of its own.`,
  "loom.observe-tags-misplaced": (p: { events: unknown }) =>
    `A tag list chooses among the \`sensitive(…)\` fields an answer discloses, so it stands after \`onDisclose\` alone, not after \`${p.events}\`.`,
  "loom.observe-read-body": (p: { owner: unknown; what: unknown }) =>
    `${p.owner}: an \`observe onRead\` or \`onDisclose\` body has no row of its own, so it cannot read ${p.what}. It reads \`served\` (\`shape\`, \`id\`, \`fields\`), \`command\`, \`currentUser\` and \`now()\`.`,
  "loom.observe-read-body#subject": (p: { owner: unknown; member: unknown }) =>
    `${p.owner}: \`served.${p.member}\` names whose data was disclosed, so only an \`observe onDisclose\` body can read it. Move it into an \`observe onDisclose\` of its own.`,
  "loom.disclosure-subject-field": (p: { field: unknown; subject: unknown }) =>
    `${p.field}: \`of ${p.subject}\` must name an \`X id\` field of the same row, the reference to the person the value is about.`,
  "loom.disclosure-unnamed": (p: { projection: unknown; field: unknown; members: unknown }) =>
    `Projection ${p.projection} answers ${p.field} in '${p.members}', in a row that sums up many, so no disclosure can name a row or a person for it. Leave the field out of the \`select\` and the \`group by\`, or read the rows themselves.`,
  "loom.disclosure-unnamed#copy": (p: { unit: unknown; field: unknown }) =>
    `${p.unit} answers ${p.field} as a value of its own, and a disclosure is recorded for a row. Answer the row that holds it, which redacts it and records it.`,
  "loom.disclosure-unnamed#instance": (p: { record: unknown; workflow: unknown; key: unknown }) =>
    `response '${p.record}' leaves out '${p.key}', the key of workflow ${p.workflow}, whose reads are recorded: an instance answered without its key has nothing for the read record to name. Add '${p.key}' to '${p.record}'.`,
  "loom.disclosure-unnamed#part": (p: {
    handler: unknown;
    part: unknown;
    root: unknown;
    lacks: unknown;
    fix: unknown;
  }) =>
    `${p.handler} answers ${p.part} by itself, and reads of ${p.root} are recorded: from the part alone the record cannot name ${p.lacks}. Answer the ${p.root}${p.fix}.`,
  "loom.disclosure-unnamed#part-tenant": (p: { handler: unknown; part: unknown; root: unknown }) =>
    `${p.handler} answers ${p.part} by itself from a ${p.root} it read \`ignoring tenantOwned\`, and reads of ${p.root} are recorded: a part does not say which tenant it belongs to, so the entry would miss the trail of the tenant whose row was read. Answer the ${p.root}.`,
  "loom.disclosure-unnamed#written": (p: { handler: unknown; projection: unknown }) =>
    `${p.handler} is hand-written and answers a row of ${p.projection}, whose reads are recorded: a row it builds does not say which source row it shows, so no record can name it. Answer the source, or read ${p.projection} in a handler with a body.`,
  "loom.disclosure-dead-letter-unsupported": (p: { context: unknown; field: unknown }) =>
    `${p.context} records what an answer discloses, and opens its dead letters, whose \`payload\` can show ${p.field}: a read of a dead letter is not recorded. Leave the \`read DeadLetter\` line out, or make the event field \`internal\`, which a dead letter never shows.`,
  "loom.observe-persistence-unsupported": (p: { aggregate: unknown; deployable: unknown }) =>
    `${p.aggregate}: an \`observe\` member is rendered on the drizzle save only, and deployable '${p.deployable}' uses \`persistence: mikroorm\`.`,
  "loom.observe-persistence-unsupported#read": (p: { context: unknown; deployable: unknown }) =>
    `${p.context}: \`observe onRead\` and \`onDisclose\` (\`is readAudited\`, \`is disclosureAudited\`) are rendered on drizzle only, and deployable '${p.deployable}' uses \`persistence: mikroorm\`: it would answer reads without recording them.`,
};
