// The `eventing` family of the diagnostic-message catalog: events, event sourcing, appliers, correlation, channels and integration relays.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import {
  assignInApply,
  DIFFERS_PER_LOAD,
  didYouMean,
  firstValueAdvice,
  type MessageEntry,
  misfitBranch,
} from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = [
  "event",
  "reactor",
  "listener",
  "correlation",
  "emit",
  "applier",
  "emitted",
  "channel",
  "channelsource",
  "relay",
  "integration",
  "on",
  "shape",
  "settle",
] as const;

export const messages = {
  // src/ir/validate/checks/query-checks.ts
  "loom.listener-letters-unlisted": (p: { name: unknown; events: unknown }) =>
    `context '${p.name}' hears ${p.events}. A delivery that keeps failing parks as a dead ` +
    `letter, and no route lists it. Say who may see them: add ` +
    `\`policy { read DeadLetter requires … }\` to '${p.name}', and ` +
    `\`write DeadLetter requires …\` for who may retry or discard one.`,
  // src/ir/validate/checks/constructibility-checks.ts
  "loom.applier-field-no-start": (p: {
    name: unknown;
    field: unknown;
    create: unknown;
    events: unknown;
    perLoad: boolean;
    token: boolean;
  }) =>
    `field '${p.field}' of event-sourced aggregate '${p.name}' has no first value after '${p.create}': ` +
    (p.events
      ? `no 'apply' of what it emits (${p.events}) assigns the field on every path. `
      : `it emits no event. `) +
    (p.perLoad ? DIFFERS_PER_LOAD : "") +
    firstValueAdvice({ field: p.field, perLoad: p.perLoad, token: p.token }, [assignInApply(p)]),
  "loom.applier-field-no-start#read-early": (p: {
    name: unknown;
    field: unknown;
    create: unknown;
  }) =>
    `field '${p.field}' of event-sourced aggregate '${p.name}' is read before '${p.create}' gives it a value ` +
    `('+=' and '-=' read it too). Give it a default ('${p.field}: … = <expr>'), or assign it first.`,
  "loom.settle-placement": (p: { test: unknown }) =>
    `test '${p.test}': 'settle' and 'fail send' act on the running backends, so they belong to a ` +
    `'test e2e' against a backend deployable.`,
  "loom.settle-send-verb": (p: { verb: unknown }) =>
    `'${p.verb} send' is not a test statement. A send is made to fail with 'fail send <Record>'.`,
  "loom.settle-park-subject":
    "'toPark()' asks whether a listener parked, so it is written 'expect(settle).toPark()' in a 'test e2e' block.",
  "loom.settle-fail-send-unknown": (p: { record: unknown; known: unknown }) =>
    `'fail send ${p.record}': no workflow sends '${p.record}', so nothing would fail. Sent records: ${p.known}.`,
  // src/ir/validate/checks/event-stream-checks.ts
  "loom.event-default-unstored": (p: { event: unknown; field: unknown }) =>
    `event '${p.event}' field '${p.field}' declares a default, and no event log holds '${p.event}': a default is what a stored payload lacking the field reads. Remove it.`,
  "loom.event-default-not-constant": (p: { event: unknown; field: unknown }) =>
    `event '${p.event}' field '${p.field}' declares a default that is not a constant. A stored payload lacking the field reads it on every replay, so write a literal, an enum value or \`[]\`.`,
  // ----------------------------------------------------------------------
  // src/language/validators/channel.ts
  // ----------------------------------------------------------------------
  "loom.channel-retention-missing": (p: { name: unknown }) =>
    `channel '${p.name}' states no 'retention:'. Write 'retention: ephemeral', 'retention: work' or 'retention: log': 'work' and 'log' are durable, and 'ephemeral' is at-most-once, so it can lose events (an event carried only by ephemeral channels has at-most-once listeners, server-side ones included).`,
  "loom.channel-pair-invalid": (p: { name: unknown; implied: boolean }) =>
    `channel '${p.name}' is ${p.implied ? "a broadcast, as it states no 'delivery:'," : "'delivery: broadcast'"} with 'retention: work'. A 'work' record is taken by one consumer, and a broadcast reaches every one. Write 'delivery: queue' for one consumer per event, or 'retention: log' for all of them.`,
  "loom.channel-key-missing-field": (p: { name: unknown; key: unknown; evName: unknown }) =>
    `channel '${p.name}' key '${p.key}' is not a field of carried event '${p.evName}'.`,
  "loom.channelsource-transport-invalid": (p: {
    name: unknown;
    chName: unknown;
    refName: unknown;
    storageType: unknown;
    ok: unknown;
    ok2: unknown;
  }) =>
    `channelSource '${p.name}' binds channel '${p.chName}' to storage '${p.refName}' of type '${p.storageType}', which is not a channel transport. Supported transports${p.ok}: ${p.ok2}.`,
  "loom.channelsource-ambiguous": (p: Record<"name" | "channelName" | "contexts", unknown>) =>
    `channelSource '${p.name}' is for '${p.channelName}', and ${p.contexts} each declare a channel ` +
    `of that name. Rename one of the channels.`,
  "loom.channelsource-incompatible": (p: {
    name: unknown;
    chName: unknown;
    delivery: unknown;
    retention: unknown;
    refName: unknown;
    storageType: unknown;
    ok: unknown;
  }) =>
    `channelSource '${p.name}' binds channel '${p.chName}' (${p.delivery}/${p.retention}) to storage '${p.refName}' of type '${p.storageType}', which can't realise it. Compatible: ${p.ok}.`,
  "loom.channelsource-not-yet-shipped": (p: {
    name: unknown;
    chName: unknown;
    delivery: unknown;
    retention: unknown;
    refName: unknown;
    storageType: unknown;
    length: unknown;
    length2: unknown;
  }) =>
    `channelSource '${p.name}' binds channel '${p.chName}' (${p.delivery}/${p.retention}) to storage '${p.refName}' of type '${p.storageType}'. That combination is compatible but not yet provisioned by a shipped ${p.storageType} driver.${p.length} or pick a combo ${p.storageType} does ship (${p.length2}).`,

  // --- the M-T9.56 drain of `statements.ts` -------------------------------
  "loom.emit-field-type": (p: {
    branch?: unknown;
    name: unknown;
    expected: unknown;
    actual: unknown;
  }) => `Field '${p.name}' expects '${p.expected}' but got '${p.actual}'.${misfitBranch(p.branch)}`,
  "loom.emit-field-missing": (p: { name: unknown }) => `Event field '${p.name}' not provided.`,

  // ----------------------------------------------------------------------
  // src/language/validators/structural.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `structural.ts` -------------------------------
  "loom.on-duplicate-subscription": (p: { name: unknown; o: unknown }) =>
    `Workflow '${p.name}' declares more than one on(...) reactor for event '${p.o}'. ` +
    `On node every one of them runs for each such event: 'by' picks the workflow instance, not the reactor. Merge them into one unless both effects are meant.`,
  "loom.applier-on-non-event-sourced#ast": (p: { name: unknown }) =>
    `Aggregate '${p.name}' declares apply(...) but is not event-sourced. ` +
    `Appliers fold events into state; add 'persistedAs: eventLog' to the aggregate header, or remove the applier.`,
  "loom.event-sourced-multiple-creates#ast": (p: { name: unknown }) =>
    `Aggregate '${p.name}' is persistedAs: eventLog and declares multiple 'create' actions. ` +
    `An event-sourced aggregate has a single canonical creator (v1) — keep one 'create(...)'.`,
  "loom.event-sourced-command-mutation": (p: { name: unknown }) =>
    `Aggregate '${p.name}' is event-sourced — a command body must not mutate 'this' directly. ` +
    `Replace the assignment with an 'emit' and fold it in an apply(...) block.`,
  "loom.emitted-event-no-applier": (p: { ev: unknown; name: unknown }) =>
    `Event '${p.ev}' is emitted but no applier folds it. ` +
    `Add an apply(${p.ev}: ${p.ev}) block to aggregate '${p.name}', or the event is recorded but never reflected in state.`,
  "loom.applier-impure#apply-must-not-emit-an": (p: { ap: unknown }) =>
    `apply(${p.ap}) must not emit — an applier reacts to an event by folding it into state. ` +
    `Move the 'emit' to the command body that decides it.`,
  "loom.applier-impure#apply-must-not-call-out": (p: { ap: unknown }) =>
    `apply(${p.ap}) must not call out — applier bodies are deterministic, replayable folds (assignments and 'let' only).`,
  "loom.applier-impure#apply-must-not-guard-by": (p: { ap: unknown }) =>
    `apply(${p.ap}) must not guard — by the time an event is applied the decision is already made; put the guard in the command.`,
  "loom.applier-on-non-event-sourced#ir": (p: { name: unknown }) =>
    `aggregate '${p.name}' declares apply(...) but is not event-sourced. ` +
    `Appliers fold events into state; they only apply to a 'persistedAs: eventLog' aggregate. ` +
    `Add 'persistedAs: eventLog' to the aggregate header, or remove the applier.`,
  "loom.event-sourced-multiple-creates#ir": (p: { name: unknown; length: unknown }) =>
    `aggregate '${p.name}' is persistedAs: eventLog and declares ${p.length} 'create' actions. ` +
    `An event-sourced aggregate has a single canonical creator (v1) — keep one 'create(...)'.`,

  // --- M-T5.34 / #2864 D6, decision D-2 -----------------------------------
  "loom.event-sourced-direct-mutation": (p: { name: unknown; label: unknown }) =>
    `aggregate '${p.name}' ${p.label} mutates 'this' directly, but the aggregate is event-sourced. ` +
    `Command bodies on a 'persistedAs: eventLog' aggregate decide and 'emit'; the state change belongs in an apply(...) block. ` +
    `Replace the assignment with an 'emit', and fold it in an applier.`,
  "loom.emitted-event-unhandled": (p: { name: unknown; label: unknown; eventName: unknown }) =>
    `aggregate '${p.name}' ${p.label} emits '${p.eventName}' but no applier folds it. ` +
    `Every emitted event needs a matching apply(${p.eventName}: ${p.eventName}) on the aggregate, ` +
    `or the event is recorded but never reflected in state.`,
  "loom.applier-emits": (p: { owner: unknown; event: unknown }) =>
    `${p.owner} apply(${p.event}) emits an event. ` +
    `An applier reacts to an event by folding it into state — it must not emit. ` +
    `Move the 'emit' to the command body that decides it.`,
  "loom.applier-impure-call": (p: { owner: unknown; event: unknown; stmtName: unknown }) =>
    `${p.owner} apply(${p.event}) calls '${p.stmtName}'. ` +
    `Applier bodies must be deterministic, replayable folds — assignments and 'let' only, no side-effecting calls.`,
  "loom.applier-impure-call#expression": (p: { owner: unknown; event: unknown; what: unknown }) =>
    `${p.owner} apply(${p.event}) evaluates '${p.what}'. ` +
    `An applier is a replayable fold of the event into state: a repository read, an aggregate create ` +
    `or a resource call gives a different result on every replay. ` +
    `Do the read or create in the command that decides the event and carry what it needs on the event.`,
  "loom.applier-impure-call#per-load": (p: { owner: unknown; event: unknown; what: unknown }) =>
    `${p.owner} apply(${p.event}) reads ${p.what}, so the state would change on every load. ` +
    `An applier sets a constant or a value of the event: ` +
    `read it in the body that emits '${p.event}', and carry it as a field of the event.`,
  "loom.applier-guard": (p: { owner: unknown; event: unknown; kind: unknown }) =>
    `${p.owner} apply(${p.event}) contains a '${p.kind}' statement. ` +
    `Guards belong in the command that decides the event; by the time it is applied the decision is already made.`,
  // The statement vocabulary of a body position (`body-stmt-vocabulary.ts`).
  "loom.applier-stmt-invalid": (p: {
    owner: unknown;
    event: unknown;
    kind: unknown;
    allowed: unknown;
  }) =>
    `${p.owner} apply(${p.event}) contains a ${p.kind} statement. ` +
    `An applier is a pure fold of the event into state — it yields no value and calls nothing for its effect — ` +
    `so its body holds ${p.allowed} statements only. ` +
    `Compute a value with 'let', or move the statement to the command body that decides the event.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/ui-framework-checks.ts — the two LiveView
  // component-HOISTING collisions (§18 emitter sentinels).  Both used to be a
  // bare `throw new Error` in `liveview-emit.ts`, raised mid-generate on a
  // `.ddd` that had just validated `0 error(s), 0 warning(s)`.
  // ----------------------------------------------------------------------
  "loom.channelsource-unbound": (p: { name: unknown; channelName: unknown }) =>
    `channelSource '${p.name}' (channel '${p.channelName}') is listed by no ` +
    `deployable's 'channels:' clause — the binding is declared but inert: no broker ` +
    `is provisioned and events stay on in-process dispatch. Add it to a deployable ` +
    `that produces or consumes '${p.channelName}', or remove it.`,
  "loom.channel-consumer-unwired": (p: {
    name: unknown;
    chName: unknown;
    carries: unknown;
    csNames: unknown;
  }) =>
    `Deployable '${p.name}' consumes events of channel '${p.chName}' ` +
    `(${p.carries}), which is bound to a ` +
    `broker via channelSource '${p.csNames}' on another deployable — but '${p.name}' ` +
    `doesn't list the binding. Once traffic rides the broker this consumer would ` +
    `silently receive nothing. Add \`channels: [${p.csNames}]\` to '${p.name}'.`,
  "loom.channel-consumer-unwired#unbound": (p: {
    name: unknown;
    chName: unknown;
    carries: unknown;
    ctxName: unknown;
  }) =>
    `Deployable '${p.name}' consumes events of channel '${p.chName}' ` +
    `(${p.carries}), but the channel is bound to no broker and its owning context ` +
    `'${p.ctxName}' runs on another deployable — events only travel in-process, so ` +
    `this consumer would never receive them. Declare a \`channelSource\` for ` +
    `'${p.chName}' and list it in \`channels: [...]\` on both deployables, or host ` +
    `'${p.ctxName}' on '${p.name}'.`,
  "loom.channel-consumer-unwired#no-channel": (p: {
    name: unknown;
    event: unknown;
    ctxName: unknown;
  }) =>
    `Deployable '${p.name}' listens to '${p.event}', raised in context '${p.ctxName}' on ` +
    `another deployable, and no channel carries it — this listener would never receive it. ` +
    `Declare a channel that carries '${p.event}', bind it with a \`channelSource\` and list ` +
    `that in \`channels: [...]\` on both deployables, or host '${p.ctxName}' on '${p.name}'.`,
  "loom.channel-internal-event": (p: { event: unknown; chName: unknown; csName: unknown }) =>
    `channel '${p.chName}' sends '${p.event}' to the broker of '${p.csName}', and no deployable of the system reads it, so it leaves the system, yet '${p.event}' is internal to its context. Write 'published event ${p.event} { … }'.`,
  "loom.channel-two-brokers": (p: { chName: unknown; csNames: unknown }) =>
    `channel '${p.chName}' is wired to two brokers, ${p.csNames}. Each event is published to one of them, ` +
    `so a consumer at the other would never receive it. List one of the bindings in every ` +
    `deployable's \`channels:\`.`,
  "loom.channel-duplicate-carrier": (p: { name: unknown; event: unknown; channels: unknown }) =>
    `Deployable '${p.name}' listens to '${p.event}', and listed channels '${p.channels}' would ` +
    `each feed that listener, so it would receive every event twice. List one of them.`,
  "loom.channel-producer-unlisted": (p: {
    name: unknown;
    event: unknown;
    chName: unknown;
    csName: unknown;
  }) =>
    `Deployable '${p.name}' raises '${p.event}', which channel '${p.chName}' carries, but does ` +
    `not list that channel — its readers would never see the event. ` +
    `Add \`channels: [${p.csName}]\` to '${p.name}'.`,
  "loom.relay-target-not-subscribed": (p: {
    name: unknown;
    uiName: unknown;
    eventType: unknown;
    owner: unknown;
    relayName: unknown;
  }) =>
    `Deployable '${p.name}': ui '${p.uiName}' listens to '${p.owner}.${p.eventType}', ` +
    `but its relay backend '${p.relayName}' neither hosts '${p.owner}' nor binds a ` +
    `channel carrying the event, so the handler receives nothing. Host '${p.owner}' on ` +
    `'${p.relayName}', or add a channelSource for the channel to its 'channels:' clause.`,
  "loom.event-sourcing-backend-unsupported": (p: { name: unknown }) =>
    `aggregate '${p.name}' is persistedAs: eventLog, but no backend deployable hosts this ` +
    `context, so there is no event-sourced storage emission target. Host the context on a ` +
    `backend deployable, or drop 'persistedAs: eventLog' and the 'apply' blocks with it to use state persistence. ` +
    `Tracked in workflow-and-applier.md (appliers A2).`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/test-checks.ts
  // ----------------------------------------------------------------------
  "loom.integration-find-must-bind": (p: { name: unknown; testName: unknown }) =>
    `context '${p.name}' integration test '${p.testName}': a repository read inside ` +
    `'expect(...)' must be let-bound first — write \`let x = <Agg>.find(...)\` then ` +
    `assert over \`x\` (the integration renderer awaits the read at statement level).`,
  "loom.integration-repository-call": (p: {
    name: unknown;
    testName: unknown;
    repo: unknown;
    member: unknown;
    agg: unknown;
  }) =>
    `context '${p.name}' integration test '${p.testName}': \`${p.repo}.${p.member}(…)\` calls the repository by name, ` +
    `which an integration test body does not resolve. Root persistence reads at the aggregate instead — ` +
    `\`let x = ${p.agg}.find(...)\` — and let a factory \`let\` be saved for you.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/workflow-checks.ts
  // ----------------------------------------------------------------------
  "loom.event-create-overlap-workflow": (p: { name: unknown; count: unknown; event: unknown }) =>
    `workflow '${p.name}' declares ${p.count} event-triggered 'create' starters on event ` +
    `'${p.event}'; an event may start at most one create per workflow (the runtime can't ` +
    `choose which instance to allocate).`,
  "loom.correlation-field-ambiguous": (p: {
    name: unknown;
    length: unknown;
    idFields: unknown;
    why?: unknown;
  }) =>
    `workflow '${p.name}' has ${p.length} id-shaped state fields ` +
    `(${p.idFields}); the correlation field can't be inferred. ` +
    (p.why === "stream"
      ? `An event-sourced workflow keys its event stream by it, so it must declare exactly one id-shaped field.`
      : `A workflow with event consumers must declare exactly one id-shaped field.`),
  "loom.event-key-optional": (p: {
    owner: unknown;
    label: unknown;
    value: unknown;
    key: unknown;
  }) =>
    `${p.owner} ${p.label} finds its row by '${p.value}', which may be absent, and '${p.key}' keys every row. ` +
    "Make the event's field required, or add a second event that carries it.",
  "loom.correlation-type-mismatch": (p: {
    name: unknown;
    label: unknown;
    byTarget: unknown;
    corrName: unknown;
    corrTarget: unknown;
  }) =>
    `workflow '${p.name}': the 'by' expression on ${p.label} yields ` +
    `${p.byTarget}, but the correlation field ` +
    `'${p.corrName}' is '${p.corrTarget} id'. A 'by' clause must route by the correlation field's type.`,
  "loom.correlation-uninferrable": (p: { name: unknown; label: unknown; corrName: unknown }) =>
    `workflow '${p.name}': ${p.label} has no 'by'. Every event entry of a stateful workflow says ` +
    `which instance it goes to: add 'by <expr>' after the parameter, yielding the key that ` +
    `'${p.corrName}' holds.`,
  // The AST-phase (④) twin of `loom.workflow-emit-unknown-field` below: the
  // IR check only sees `emit` inside a WORKFLOW, while `checkEmit` in
  // `src/language/validators/statements.ts` sees every `emit` — aggregate
  // operations included.  Both fire on a workflow emit, which is why the
  // firing fixture raises the pair.
  "loom.emit-unknown-field": (p: { evName: unknown; f: unknown; suggestion?: unknown }) =>
    `Event '${p.evName}' has no field '${p.f}'.` + didYouMean(p.suggestion),
  // ----------------------------------------------------------------------
  // The event-stream read — `Repo.events(id)` and the built-in
  // `<Aggregate>Event` union (src/language/validators/event-stream.ts,
  // src/language/validators/type-positions.ts,
  // src/ir/validate/checks/event-stream-checks.ts)
  // ----------------------------------------------------------------------
  "loom.event-stream-name-reserved": (p: { name: unknown; aggregate: unknown }) =>
    `'${p.name}' is the built-in union the stored events of the event-sourced aggregate ` +
    `'${p.aggregate}' read as (\`${p.aggregate}s.events(id)\` answers a page of it), so no ` +
    `declaration beside '${p.aggregate}' may take the name. Rename the declaration.`,
  "loom.event-stream-field-reserved": (p: {
    event: unknown;
    field: unknown;
    aggregate: unknown;
    union: unknown;
  }) =>
    `event '${p.event}' declares a field '${p.field}', but '${p.aggregate}' folds it and every ` +
    `element of its event stream ('${p.union}') carries 'occurredAt' (when the event was ` +
    `stored) and 'version' (its place in the stream) beside the event's own fields. ` +
    `Rename the field.`,
  "loom.event-stream-position": (p: {
    name: unknown;
    aggregate: unknown;
    position: unknown;
    positions: unknown;
  }) =>
    `'${p.name}' is the built-in union the stored events of '${p.aggregate}' read as; it ` +
    `cannot be ${p.position}. It may be named only as ${p.positions}, as ` +
    `\`${p.name} paged\` — the page an \`events(id)\` read answers.`,
  "loom.event-stream-position#paged": (p: { name: unknown; aggregate: unknown }) =>
    `a queryHandler returns the stored events of '${p.aggregate}' one page at a time: ` +
    `write the return as \`${p.name} paged\`, with no \`[]\`, \`?\` or \`or\`.`,
  "loom.event-stream-read-placement": (p: { where: unknown }) =>
    `${p.where} reads an event stream with '<Aggregate>.events(id)', but the read stands only as ` +
    `the whole body of a paged queryHandler: \`query H { id: X id }  queryHandler H(q: H): XEvent paged ` +
    `{ let e = X.events(id)  return e }\`, whose route takes the page window. Move it ` +
    `into such a handler and route to it.`,
  "loom.event-stream-not-event-sourced": (p: {
    handler: unknown;
    repoName: unknown;
    aggName: unknown;
  }) =>
    `queryHandler '${p.handler}' reads '${p.repoName}.events(…)', but '${p.aggName}' keeps no ` +
    `event stream: only an aggregate declared \`persistedAs: eventLog\` stores its events. ` +
    `Read its state with \`get\` / \`all\`, or its audit trail with \`history\`.`,
  // ----------------------------------------------------------------------
  // reactors: src/ir/validate/checks/reactor-principal-checks.ts and the reactor routing checks
  // ----------------------------------------------------------------------
  "loom.reactor-gate-unsatisfiable": (p: {
    reactor: unknown;
    event: unknown;
    where: unknown;
    gate: unknown;
  }) =>
    `reactor '${p.reactor}' runs as the system principal (no request user: every claim is absent, ` +
    `\`currentUser.isSystem\` is true), but ${p.where} is gated by \`requires ${p.gate}\`, which reads ` +
    `\`currentUser\` and admits the system principal only through \`isSystem\` — so every '${p.event}' this reactor ` +
    `handles will be refused with 403.  If the reactor is allowed to do this, say so in the gate: ` +
    `\`requires currentUser.isSystem or ${p.gate}\`; otherwise call an ungated operation, or move the ` +
    `check onto the command that emits '${p.event}'.`,
  "loom.reactor-gate-unsatisfiable#read-rule": (p: {
    reactor: unknown;
    event: unknown;
    command: unknown;
    aggregate: unknown;
    gate: unknown;
  }) =>
    `The rule \`read ${p.aggregate} requires ${p.gate}\` stops the command '${p.command}' that ` +
    `reactor '${p.reactor}' sends: its handler loads the '${p.aggregate}' row as the system principal ` +
    `(no request user: every claim is absent, \`currentUser.isSystem\` is true), which the rule never ` +
    `admits — so every '${p.event}' this reactor handles will be refused with 403.  Let the system read ` +
    `the row: \`read ${p.aggregate} requires currentUser.isSystem or ${p.gate}\`.`,
  "loom.reactor-gate-unsatisfiable#reference": (p: {
    reactor: unknown;
    event: unknown;
    field: unknown;
    target: unknown;
    gate: unknown;
  }) =>
    `reactor '${p.reactor}' saves '${p.field}' as the system principal (no request user: every claim is absent, ` +
    `\`currentUser.isSystem\` is true). The save checks that the '${p.target}' it names exists by reading it, and ` +
    `that read is gated by \`requires ${p.gate}\`, which never admits the system principal — so every ` +
    `'${p.event}' this reactor handles will be refused as a reference to a missing row, though the row exists.  ` +
    `Let it read the row: \`requires currentUser.isSystem or ${p.gate}\`; or store the id as given: declare ` +
    `'${p.field}' \`unchecked\`.`,

  "loom.reactor-cause-claim": (p: { record: unknown; gate: unknown; claim: unknown }) =>
    `'send ${p.record}' runs as the user who caused the event, of whom only the id, the role, the permissions and the tenant are stored, but its gate \`requires ${p.gate}\` reads \`currentUser.${p.claim}\`: the claim is unknown there and the gate refuses. Test a permission or the role instead.`,
  "loom.listener-at-most-once": (p: { listener: unknown; event: unknown }) =>
    `${p.listener} can lose '${p.event}', which only 'ephemeral' channels carry: remove the channel ` +
    `(the listener is then durable, and browsers of one replica hear an event without one), or add a ` +
    `'retention: work' channel that carries '${p.event}'.`,
  "loom.reactor-channel-ambiguous": (p: {
    name: unknown;
    label: unknown;
    event: unknown;
    length: unknown;
    carriers: unknown;
    carriers2: unknown;
  }) =>
    `workflow '${p.name}': ${p.label} subscribes to event '${p.event}', which is ` +
    `carried by ${p.length} channels (${p.carriers}). In-process dispatch ` +
    `records the first by declaration order ('${p.carriers2}') — carry '${p.event}' on a ` +
    `single channel to keep routing unambiguous.`,
  "loom.reactor-without-starter": (p: { name: unknown; reactors: unknown }) =>
    `workflow '${p.name}' declares reactors (${p.reactors}) but no 'create' starter, so no ` +
    `instance is ever created for them to route to: every inbound event logs 'event_unrouted' ` +
    `and returns. Add a starter — an event-triggered 'create(e: <Event>) by <expr> { … }' for ` +
    `the event that begins the saga, or a command-triggered 'create(…) { … }' that supplies ` +
    `the correlation key.`,
} satisfies Record<string, MessageEntry>;
