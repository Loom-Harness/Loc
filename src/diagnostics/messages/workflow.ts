// The `workflow` family of the diagnostic-message catalog: workflows, timers, lifecycle hooks and effects.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import { didYouMean, type MessageEntry, misfitBranch } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["workflow", "command", "missing", "canonical", "rate"] as const;

export const messages = {
  "loom.rate-limit-placement#site": (p: { label: unknown }) =>
    `\`rateLimited(…)\` is not allowed on ${p.label}.  It counts a caller's requests, so it stands in the header of the \`commandHandler\`, \`queryHandler\`, workflow command \`create\` or public aggregate \`operation\` the request reaches, or of the aggregate for all its operations.`,
  "loom.rate-limit-placement#event": () =>
    "a `create` started by an event has no caller to refuse, so it takes no `rateLimited(…)`.  Put it on the entry whose handler emits the event.",
  "loom.rate-limit-never-counted": (p: { what: unknown }) =>
    `${p.what} has a \`rateLimited(…)\` clause, but no api route reaches it, so nothing is ever counted.  A request counts where it enters, not where a \`send\` passes it on: put the clause on the entry the route reaches, or add a route.`,
  "loom.rate-limit-invalid": (p: { why: unknown }) =>
    `\`rateLimited(n, per: <duration>, by: <key>)\`: ${p.why}.`,
  "loom.command-sensitive-result": (p: { command: unknown; field: unknown }) =>
    `command '${p.command}' returns the \`sensitive\` field '${p.field}', and a command's result is ` +
    `stored to answer a repeat of the request. Return the id and let the caller read the record.`,
  // ----------------------------------------------------------------------
  // src/language/validators/builder-call.ts
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/constructibility-checks.ts
  "loom.workflow-field-no-start": (p: {
    name: unknown;
    field: unknown;
    create: unknown;
    perLoad: boolean;
  }) =>
    `state field '${p.field}' of workflow '${p.name}' has no first value: '${p.create}' does not assign it on every path. ` +
    (p.perLoad
      ? `Its default reads the caller, and an event has none. Assign the field in the 'create', `
      : `Give it a default ('${p.field}: … = <expr>'), assign it in the 'create' ('${p.field} := …'), `) +
    `or make it optional ('${p.field}: …?').`,
  "loom.workflow-field-no-start#stream": (p: {
    name: unknown;
    field: unknown;
    create: unknown;
    events: unknown;
    perLoad: boolean;
  }) =>
    `state field '${p.field}' of workflow '${p.name}' has no first value after '${p.create}': ` +
    (p.events
      ? `no 'apply' of what it emits (${p.events}) assigns the field on every path. `
      : `it emits no event, and the event that starts it is not folded. `) +
    (p.perLoad
      ? `Its default reads the clock or the caller, so it would differ on every load of the stream. `
      : `Give it a default ('${p.field}: … = <expr>'), `) +
    `${p.perLoad ? "Assign" : "assign"} it in the 'apply' of an event that '${p.create}' always emits ` +
    `('apply(e: ${String(p.events || "Started").split(", ")[0]}) { ${p.field} := … }'), ` +
    `or make it optional ('${p.field}: …?').`,
  "loom.workflow-field-no-start#read-early": (p: {
    name: unknown;
    field: unknown;
    create: unknown;
  }) =>
    `state field '${p.field}' of workflow '${p.name}' is read before '${p.create}' gives it a value. ` +
    `Give it a default ('${p.field}: … = <expr>'), or assign it first.`,
  "loom.workflow-state-mask": (p: { workflow: unknown; field: unknown }) =>
    `workflow '${p.workflow}' state field '${p.field}' declares \`mask unless\`, but a ` +
    `workflow's instance reads apply no field mask, so the value would be answered to every ` +
    `caller who can read the instance. Keep the value on an aggregate field that carries the ` +
    `mask, or read it from a folded projection, whose rows do apply it.`,
  "loom.workflow-param-unused": (p: { param: unknown; label: unknown; wfName: unknown }) =>
    `Parameter '${p.param}' of '${p.wfName}.${p.label}' is never read by its body. A command ` +
    `entry's parameter list IS its request contract, so this is published as a REQUIRED field ` +
    `of the emitted request schema and then discarded — the caller is obliged to send data the ` +
    `system throws away. Read it, or drop it from the signature. (A wholly empty body is not ` +
    `flagged — this fires only where the body reads SOME of its parameters and not this one.)`,

  // ----------------------------------------------------------------------
  // src/language/validators/workflow-explicit-save.ts
  // ----------------------------------------------------------------------
  "loom.workflow-explicit-save": (p: { repo: unknown; verb: unknown; owner: unknown }) =>
    `'${p.repo}.${p.verb}(…)' in ${p.owner}: a workflow or handler body persists at its exit — every aggregate it creates, or loads and changes through one of its operations, is saved once on the way out (a 'for' iteration and an 'if let' branch save at their own end). There is no persistence statement. Remove the '${p.verb}' call; to change the aggregate, call one of its operations in a command handler and the exit save writes it.`,

  // ----------------------------------------------------------------------
  // src/language/validators/structural.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `structural.ts` -------------------------------
  // `create(…): T { … return <expr> }` — a command starter's result (B-03).
  "loom.workflow-return-no-caller": (p: { workflow: unknown; create: unknown }) =>
    `Workflow '${p.workflow}': '${p.create}' is event-triggered ('by …'), so nothing calls it and ` +
    `there is no one to receive a result. Drop the ': T' and the 'return' — only a command-triggered ` +
    `'create(…)' answers its caller.`,
  "loom.workflow-return-not-last": (p: { workflow: unknown; create: unknown }) =>
    `Workflow '${p.workflow}': 'return' in '${p.create}' must be the last top-level statement of the ` +
    `body, or the last statement of every branch of a final 'if let … else' or 'match'. The result is answered after every step (and the transaction) completes, so an earlier or ` +
    `nested 'return' would not stop the steps after it.`,
  "loom.workflow-return-not-last#match-arm": (p: { workflow: unknown; create: unknown }) =>
    `Workflow '${p.workflow}': 'return' in '${p.create}' sits inside a 'match' arm.  An arm may ` +
    `end in 'return' only when the 'match' is the body's last statement and every arm ends in ` +
    `'return', 'fail' or 'notFound'.  Otherwise ` +
    `compute the result with the value form — 'let r = match x { A a => …, B b => … }' — and end ` +
    `the body with 'return r'.`,
  "loom.workflow-return-untyped": (p: { workflow: unknown; create: unknown }) =>
    `Workflow '${p.workflow}': '${p.create}' ends in 'return' but declares no result type. ` +
    `Annotate it — 'create(…): T { … return <expr> }' — so the route publishes what it answers.`,
  "loom.workflow-return-missing": (p: { workflow: unknown; create: unknown }) =>
    `Workflow '${p.workflow}': '${p.create}' declares a result type but its body does not end in ` +
    `'return <expr>'. Add the return, or drop the ': T' to keep the 204 No Content answer.`,
  "loom.workflow-return-type-mismatch": (p: {
    branch?: unknown;
    workflow: unknown;
    create: unknown;
    actual: unknown;
    declared: unknown;
  }) =>
    `Workflow '${p.workflow}': '${p.create}' returns '${p.actual}' but is declared to return '${p.declared}'.${misfitBranch(p.branch)}`,
  "loom.workflow-return-type-unsupported": (p: {
    workflow: unknown;
    create: unknown;
    declared: unknown;
  }) =>
    `Workflow '${p.workflow}': '${p.create}' declares result type '${p.declared}', which a workflow ` +
    `route cannot answer yet. Supported on its own: an 'X id', 'string', 'int', 'long' or ` +
    `'bool', or the workflow itself ('return this', its instance state).  A payload record or an ` +
    `aggregate (answered as its response) is supported only as a success variant of a union ` +
    `with an 'error' variant ('T or E').  A value-object, money, decimal or date/time result is ` +
    `not answered yet in either form.`,
  "loom.workflow-return-type-unsupported#handler": (p: { label: unknown; declared: unknown }) =>
    `${p.label} declares result '${p.declared}', which its route cannot answer yet.  An expected-` +
    `failure result's success variants may be an 'X id', 'string', 'int', 'long' or 'bool', a ` +
    `payload record or an aggregate (answered as its response).  A value-object, money, decimal ` +
    `or date/time variant is not answered yet — return it inside a payload.`,
  "loom.workflow-return-this-uncorrelated": (p: { workflow: unknown; create: unknown }) =>
    `Workflow '${p.workflow}': '${p.create}' answers the workflow itself ('${p.workflow}', ` +
    `'return this'), but the workflow is not correlated — it declares no id-shaped state field, ` +
    `so it persists no instance for the answer to read.  Declare a correlation field ` +
    `('orderId: Order id') and assign it from a parameter, or answer another value.`,
  "loom.workflow-return-event-sourced": (p: { workflow: unknown; create: unknown }) =>
    `Workflow '${p.workflow}' is 'persistedAs: eventLog', so '${p.create}' may only emit events and cannot ` +
    `declare a result. Drop the ': T' and the 'return', or read the outcome back through the ` +
    `workflow's instance endpoint.`,
  "loom.workflow-applier-on-non-event-sourced": (p: { name: unknown }) =>
    `Workflow '${p.name}' declares apply(...) but is not event-sourced. ` +
    `Add 'persistedAs: eventLog' to the workflow header, or remove the applier.`,
  "loom.workflow-applier-on-non-event-sourced#stateless": (p: { name: unknown }) =>
    `Workflow '${p.name}' declares apply(...) but is not event-sourced and declares no state field, so there is no ` +
    `state for an applier to fold into. Declare state fields and mark the workflow ` +
    `'persistedAs: eventLog', or remove the applier.`,
  "loom.workflow-duplicate-applier": (p: { name: unknown; ap: unknown }) =>
    `Workflow '${p.name}' declares more than one applier for event '${p.ap}'. ` +
    `An event folds into state exactly one way — declare a single apply(${p.ap}).`,
  "loom.workflow-event-sourced-mutation": (p: { name: unknown }) =>
    `Workflow '${p.name}' is event-sourced — a handler body must not mutate 'this' directly. ` +
    `Replace the assignment with an 'emit' and fold it in an apply(...) block.`,
  "loom.workflow-emitted-event-no-applier": (p: { ev: unknown; name: unknown }) =>
    `Event '${p.ev}' is emitted in workflow '${p.name}' but no applier folds it. ` +
    `Add an apply(${p.ev}: ${p.ev}) block, or the event is recorded but never reflected in state.`,

  // ----------------------------------------------------------------------
  // src/language/validators/timer.ts
  // ----------------------------------------------------------------------

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/api-checks.ts
  // ----------------------------------------------------------------------
  "loom.command-handler-multi-aggregate": (p: {
    name: unknown;
    cName: unknown;
    size: unknown;
    changed: unknown;
  }) =>
    `context '${p.name}': commandHandler '${p.cName}' changes ${p.size} aggregates ` +
    `(${p.changed}). A commandHandler reads any aggregate of its context and changes one — ` +
    `to change several, write a workflow.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/query-checks.ts
  // ----------------------------------------------------------------------
  "loom.workflow-gate-not-current-user": (p: { name: unknown; offending: unknown }) =>
    `workflow '${p.name}': the header \`requires\` gate guards the instance READS ` +
    "(`/workflows/<wf>/instances`) and runs before any instance is loaded, so it may only " +
    `reference \`currentUser\` (and constants) — \`${p.offending}\` is not available here. ` +
    "To gate a COMMAND on instance state, put a `requires` in the `create` / `on` body, after the binding it reads.",

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/sensitivity-checks.ts
  // ----------------------------------------------------------------------
  // --------------------------------------------------------------------
  // The BODY-WALKER GIVE-UP codes (M-T9.55).
  //
  // These four name the conditions under which the frontend body walker
  // declines to render a construct.  They are unusual in this catalog:
  // today they are attached at the EMISSION site (`giveUp()` in
  // `src/generator/_walker/give-up.ts` renders the code into the
  // `unrendered: [<code>] …` comment) rather than raised as a
  // diagnostic, because codegen has no diagnostic channel.  The wording
  // still lives here, for the one reason the catalog exists: the text a
  // user reads about a `loom.*` code must have exactly one home, whichever
  // phase puts it in front of them.  When `generate system` grows a
  // give-up-reporting pass these become ordinary reported diagnostics with
  // no change to the emitters.
  // --------------------------------------------------------------------
  "loom.missing-effect-marker": (p: { where: unknown; aggName: unknown; op: unknown }) =>
    `action body calls \`${p.aggName}.${p.op}(…)\`, a remote mutating command on ` +
    `aggregate '${p.aggName}', with no effect marker — it has an invisible async boundary. Mark it ` +
    `\`match await ${p.aggName}.${p.op}(…) { … }\` so its Result is handled ` +
    `(async-actions-and-effects.md Stage 2b — every remote call is explicitly awaited and its ` +
    `Result matched).`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/timer-checks.ts
  // ----------------------------------------------------------------------

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/workflow-checks.ts
  // ----------------------------------------------------------------------
  "loom.workflow-name-collision": (p: { name: unknown; wfName: unknown; clash: unknown }) =>
    `context '${p.name}': workflow '${p.wfName}' collides with the ${p.clash} of the same name.`,
  "loom.workflow-gate-not-current-user#stateless": (p: { name: unknown }) =>
    `workflow '${p.name}' declares no state field, so it has no instance reads for the header ` +
    `\`requires\` gate to guard. To gate starting it, write the \`requires\` on its \`create\`, after ` +
    `the parameters: \`create(…) requires <expr> { … }\`.`,
  "loom.workflow-function-uses-state": (p: { ctxName: unknown; name: unknown; fnName: unknown }) =>
    `context '${p.ctxName}': workflow '${p.name}' function '${p.fnName}' reads the workflow's state (\`this\`). A workflow function is a pure helper over its parameters — pass the value in as an argument instead.`,
  "loom.canonical-create-duplicate-workflow": (p: { name: unknown; length: unknown }) =>
    `workflow '${p.name}' declares ${p.length} unnamed 'create' starters; ` +
    `at most one canonical create is allowed. Name the additional entry points (e.g. 'create byImport(...)').`,
  "loom.workflow-event-create-without-by": (p: { name: unknown; param: unknown; event: unknown }) =>
    `Workflow '${p.name}': 'create(${p.param}: ${p.event})' takes an event but has no 'by', so it ` +
    `would be a public route that starts the workflow from a forged event. Write ` +
    `'create(${p.param}: ${p.event}) by ${p.param}.<field>' to start it from the event, or take ` +
    `plain parameters for a command-started workflow.`,
  "loom.workflow-correlation-required": (p: { name: unknown; why?: unknown }) =>
    p.why === "stream"
      ? `event-sourced workflow '${p.name}' has no correlation field, so its event stream has ` +
        `no key and no instance can be stored or read back. Declare one id-shaped state field ` +
        `(e.g. 'orderId: Order id') to key the stream, or drop 'persistedAs: eventLog' (and its ` +
        `'apply' blocks) if the workflow keeps no state.`
      : `workflow '${p.name}' has event consumers (reactors / event-triggered creates) but no ` +
        `correlation field. Declare one id-shaped state field (e.g. 'orderId: Order id') for the ` +
        `runtime to route inbound events to.`,
  "loom.workflow-correlation-required#stateless-event-sourced": (p: { name: unknown }) =>
    `workflow '${p.name}' is 'persistedAs: eventLog' but declares no state field, so it keeps no ` +
    `instance and has no event stream to fold. Declare an id-shaped state field ` +
    `(e.g. 'orderId: Order id') to key the stream, or drop 'persistedAs: eventLog' to keep the ` +
    `workflow a stateless reaction.`,
  "loom.workflow-correlation-required#stateless-by": (p: { name: unknown; label: unknown }) =>
    `workflow '${p.name}' declares no state field, so ${p.label} has no instance to ` +
    `correlate with. Drop the 'by' clause, or declare an id-shaped state field to make the ` +
    `workflow stateful.`,
  "loom.workflow-create-event-param": (p: {
    name: unknown;
    create: unknown;
    param: unknown;
    event: unknown;
  }) =>
    `workflow '${p.name}': '${p.create}' takes the event '${p.event}' as parameter ` +
    `'${p.param}' with no 'by' clause, so it is not subscribed to the event: it would be an ` +
    `HTTP command whose body any caller can forge. Add the correlation: ` +
    `'create(${p.param}: ${p.event}) by ${p.param}.<field>', naming the id field of ` +
    `'${p.event}' that keys the workflow.`,
  "loom.workflow-create-event-param#not-sole": (p: {
    name: unknown;
    create: unknown;
    param: unknown;
    event: unknown;
  }) =>
    `workflow '${p.name}': '${p.create}' routes by 'by' and takes the event '${p.event}' as ` +
    `'${p.param}', but the event is not its sole, plain parameter, so nothing subscribes and ` +
    `the starter never runs. Write 'create(${p.param}: ${p.event}) by ${p.param}.<field>' with ` +
    `no other parameter.`,
  "loom.workflow-create-correlation-unsupplied": (p: {
    name: unknown;
    corr: unknown;
    params: unknown;
  }) =>
    `workflow '${p.name}': the command 'create' writes workflow state but supplies no value for ` +
    `the correlation field '${p.corr}', so it addresses no instance. A create has no 'by' clause ` +
    `(a 'by' makes it event-triggered) — supply the key as a parameter named '${p.corr}', or ` +
    `assign it from one ('${p.corr} := <param>'). Parameters today: ${p.params}.`,
  "loom.workflow-create-correlation-unsupplied#stream": (p: { name: unknown; corr: unknown }) =>
    `workflow '${p.name}': the command 'create' emits an event the workflow folds but names no ` +
    `instance, so the event belongs to no stream. Supply the key as a parameter named '${p.corr}'.`,
  "loom.workflow-create-correlation-unsupplied#payload": (p: {
    name: unknown;
    corr: unknown;
    param: unknown;
    payload: unknown;
  }) =>
    `workflow '${p.name}': the command 'create' writes workflow state and its correlation key ` +
    `'${p.corr}' is a field of '${p.payload}' (parameter '${p.param}'), not a parameter of the ` +
    `create. A create routes by parameter — by name, or by a '${p.corr} := <param>' assignment — ` +
    `and reads no nested field, so this addresses no instance. Add '${p.corr}' as a top-level ` +
    `parameter: 'create(${p.corr}: …, ${p.param}: ${p.payload})'.`,
  // An uncorrelated workflow (no id-shaped state field) whose command 'create'
  // assigns state: there is no row key, so no later step could read the write.
  "loom.workflow-uncorrelated-state-write": (p: { name: unknown; fields: unknown }) =>
    `workflow '${p.name}': the command 'create' assigns workflow state (${p.fields}), but the ` +
    `workflow has no id-shaped state field to correlate on, so no instance row is kept and no ` +
    `later step could ever read the value. Either declare one id-shaped state field (for example ` +
    `'orderId: Order id') and pass it to the create, or drop the state and the assignment.`,
  // The read twin of the rule above: the create reads state the workflow keeps
  // no row for, so there is no instance to read it from.
  "loom.workflow-uncorrelated-state-read": (p: { name: unknown; fields: unknown }) =>
    `workflow '${p.name}': the command 'create' reads workflow state (${p.fields}), but the ` +
    `workflow has no id-shaped state field to correlate on, so no instance row is kept and ` +
    `there is no instance to read the value from. Either declare one id-shaped state field (for ` +
    `example 'orderId: Order id') and pass it to the create, or drop the state and pass the ` +
    `value in as a parameter.`,
  // A body mutates an aggregate that none of its saves covers (effect IR: a
  // `mutate` with no `persist` of the same local in an enclosing scope).
  "loom.workflow-mutation-unsaved": (p: { owner: unknown; call: unknown; name: unknown }) =>
    `${p.owner}: '${p.call}' mutates '${p.name}', but no save covers '${p.name}', so the ` +
    `change would never be written. A body saves an aggregate it created, or loaded from a ` +
    `repository, and then mutated through a call statement ('${p.call}(…)') or a 'let' bound ` +
    `to the call itself ('let r = ${p.call}(…)'); a call nested inside a larger expression ` +
    `is not saved. Write the call as its own statement or 'let', and load '${p.name}' with a ` +
    `repository read if it is not one.`,
  "loom.workflow-mutation-unsaved#returned": (p: { owner: unknown; call: unknown }) =>
    `${p.owner}: '${p.call}' in the 'return' runs after the body has saved, so its change would ` +
    `be lost. Call it first: \`let r = ${p.call}(…)  return r\`.`,
  "loom.workflow-mutation-unsaved#unnamed": (p: {
    owner: unknown;
    aggName: unknown;
    op: unknown;
  }) =>
    `${p.owner}: '${p.op}' changes a '${p.aggName}' that has no name here, so nothing saves it ` +
    `and the change would be lost. Name the row first, then call it: ` +
    `\`if let row = ${p.aggName}.find(…) { row.${p.op}(…) }\`, or ` +
    `\`for row in rows { row.${p.op}(…) }\` over a list.`,
  // `let r = a.withdraw(x)` whose result can be an `error` variant: the change
  // to `a` commits only where `r` is not the error, i.e. in the non-error arms
  // of a statement `match` over `r` (D-FAILURE-MODEL).
  "loom.workflow-mutation-result-unmatched": (p: {
    owner: unknown;
    name: unknown;
    call: unknown;
    errors: unknown;
  }) =>
    `${p.owner}: 'let ${p.name} = ${p.call}(…)' binds a result that can be the error ` +
    `${p.errors}, and the call's change must not be saved when it is, so the body has to ` +
    `look at '${p.name}' before anything is saved. Match it: 'match ${p.name} { … }' saves ` +
    `the change at the end of each arm that is not an error and drops it in an error arm.`,
  "loom.workflow-mutation-result-unmatched#mixed-else": (p: {
    owner: unknown;
    name: unknown;
    call: unknown;
    successes: unknown;
    errors: unknown;
  }) =>
    `${p.owner}: the 'else' arm of 'match ${p.name}' covers the success ${p.successes} and the ` +
    `error ${p.errors} of '${p.call}', so it cannot tell whether to save the call's change. ` +
    `Give the success variants, or the error variants, arms of their own.`,
  "loom.workflow-mutation-result-unmatched#also-mutated": (p: {
    owner: unknown;
    name: unknown;
    call: unknown;
    target: unknown;
  }) =>
    `${p.owner}: '${p.call}' changes '${p.target}' only when its result '${p.name}' is not an ` +
    `error, but this body also creates or changes '${p.target}' elsewhere, which would save ` +
    `the error path's change too. Make the matched call the only change to '${p.target}' in ` +
    `this body.`,
  // A workflow that declares `on(…)` reactors but no `create(…)` starter.
  // Sibling of `loom.reactor-event-uncarried` above, which performs this class
  // of check for a different cause (no channel carries the event).  Here the
  // event IS carried and IS dispatched — there is simply never an instance to
  // route it to, so the reactor loads nothing and logs `event_unrouted`
  // forever.  A create-less workflow still emits an (empty) POST route that
  // logs `workflow_started` / `workflow_completed` and inserts no row, which is
  // why nothing downstream notices.
  "loom.workflow-unknown-name": (p: { name: unknown; kind: unknown; exprName: unknown }) =>
    `workflow '${p.name}': ${p.kind} references unknown name '${p.exprName}'.`,
  "loom.workflow-unknown-name#projection-receiver": (p: {
    name: unknown;
    where: unknown;
    kind: unknown;
    projection: unknown;
  }) =>
    `workflow '${p.name}' ${p.where}: ${p.kind} reads projection '${p.projection}', but a workflow ` +
    `can only load data through its own context's repositories — a projection is a read model ` +
    `with no repository, so every backend would emit an unbound '${p.projection}' receiver. ` +
    `Read the projection through its GET endpoint or a page instead.  To use that data inside ` +
    `the workflow, keep a local replica aggregate (fed by a correlated ` +
    `'create(e: <Event>) by …' starter) and read it with a let-bound repository call ` +
    `('let r = <Replica>.find(<Criterion>)').`,
  "loom.workflow-inline-repository-call": (p: {
    where: unknown;
    repoName: unknown;
    call: unknown;
    binding: unknown;
  }) =>
    `${p.where} reads repository '${p.repoName}' where the read runs only on some paths — ` +
    `inside a lambda, on the right of 'and' / 'or' / '??', in a '?:' branch or in a 'match' arm. ` +
    `A read inside an expression runs as a 'let' ahead of its statement, and moving this one ` +
    `there would run it where the source does not (a 'get' throws on a miss), so it is left ` +
    `unbound and every backend renders '${p.repoName}' as a bare name nothing binds. Bind the ` +
    `read before the statement and reference the binding: 'let ${p.binding} = ${p.call}'.`,
  "loom.workflow-emit-unknown-event": (p: { owner: unknown; eventName: unknown }) =>
    `${p.owner}: emit refers to unknown event '${p.eventName}'.`,
  "loom.workflow-emit-missing-field": (p: { owner: unknown; evName: unknown; f: unknown }) =>
    `${p.owner}: emit '${p.evName}' is missing field '${p.f}'.`,
  "loom.workflow-emit-unknown-field": (p: {
    owner: unknown;
    evName: unknown;
    f: unknown;
    suggestion?: unknown;
  }) => `${p.owner}: emit '${p.evName}' has unknown field '${p.f}'.` + didYouMean(p.suggestion),
  "loom.workflow-create-position": (p: { aggName: unknown }) =>
    `'${p.aggName}.create(...)' cannot be written here. A new aggregate is made by 'let x = ${p.aggName}.create(...)' as its own statement in a command handler, which also saves it (a workflow sends that handler's command) — not as a returned or nested value, and not from an aggregate's operation, which changes only its own aggregate.`,
  "loom.workflow-create-unknown-aggregate": (p: { owner: unknown; aggName: unknown }) =>
    `${p.owner}: '${p.aggName}.create(...)' references unknown aggregate '${p.aggName}'.`,
  "loom.workflow-create-missing-field": (p: { name: unknown; aggName: unknown; r: unknown }) =>
    `workflow '${p.name}': '${p.aggName}.create(...)' is missing required field '${p.r}'.`,
  "loom.workflow-create-missing-field#handler": (p: {
    name: unknown;
    aggName: unknown;
    r: unknown;
  }) => `handler '${p.name}': '${p.aggName}.create(...)' is missing required field '${p.r}'.`,
  "loom.workflow-create-unknown-field": (p: {
    name: unknown;
    aggName: unknown;
    p: unknown;
    suggestion?: unknown;
  }) =>
    `workflow '${p.name}': '${p.aggName}.create(...)' has unknown field '${p.p}'.` +
    didYouMean(p.suggestion),
  "loom.workflow-unknown-repository": (p: { owner: unknown; repoName: unknown; method: unknown }) =>
    `${p.owner}: '${p.repoName}.${p.method}(...)' references unknown repository '${p.repoName}'.`,
  "loom.workflow-cross-context-repository": (p: {
    where: unknown;
    repoName: unknown;
    ownContext: unknown;
    otherContext: unknown;
  }) =>
    `${p.where}: repository '${p.repoName}' is declared in context '${p.otherContext}', not in this workflow's own context '${p.ownContext}' — a workflow orchestrates the aggregates of ONE context, so it may only load through its own repositories. No backend can emit this read: the repository is never constructed and the call is never awaited, so the generated code references a name that does not exist. Cross-context data crosses at the context's PUBLIC surface instead: fetch it through '${p.otherContext}''s api (a 'resource { kind: api }' binding gives a typed in-system call), or read a local projection folded over '${p.otherContext}''s published events (via a channel), and pass the value in as a parameter. If the two aggregates really do change together in one transaction, they belong in the SAME context — move one across, or move this workflow into '${p.otherContext}'.`,
  "loom.workflow-unknown-repository-method": (p: {
    owner: unknown;
    repoName: unknown;
    method: unknown;
    suggestion?: unknown;
  }) =>
    `${p.owner}: repository '${p.repoName}' has no method '${p.method}'.${didYouMean(p.suggestion)}  A repository declares no reads of its own: read with get / find(id), getBy / findBy over a declared \`unique (…)\` key, or find / all over a criterion or retrieval.`,
  "loom.workflow-load-array-unsupported": (p: { owner: unknown; aggName: unknown }) =>
    `${p.owner}: '${p.aggName}.all()' reads the whole table, and a workflow reads a list only through a criterion or a retrieval.  Read the rows with '${p.aggName}.all(<Criterion>(…))', bound by a 'let' or written straight after 'for x in'; to read every row, declare 'criterion Every of ${p.aggName} = true' and write '${p.aggName}.all(Every)'.  To bind one row, use get / getBy / find.`,
  "loom.workflow-run-unknown-repository#workflow-a-criterion-query": (p: {
    owner: unknown;
    repoName: unknown;
  }) =>
    `${p.owner}: a criterion query on '${p.repoName}' references unknown repository '${p.repoName}'.`,
  "loom.workflow-run-unknown-repository#workflow-run-references": (p: {
    owner: unknown;
    repoName: unknown;
  }) => `${p.owner}: '${p.repoName}.all(...)' references unknown repository '${p.repoName}'.`,
  "loom.workflow-run-unknown-retrieval": (p: {
    owner: unknown;
    repoName: unknown;
    retrievalName: unknown;
  }) =>
    `${p.owner}: '${p.repoName}.all(${p.retrievalName}(...))' names no criterion or retrieval '${p.retrievalName}' in this context.`,
  "loom.workflow-run-retrieval-mismatch": (p: {
    owner: unknown;
    retrievalName: unknown;
    target: unknown;
    repoName: unknown;
    aggName: unknown;
  }) =>
    `${p.owner}: retrieval '${p.retrievalName}' is over '${p.target}', but '${p.repoName}' is a repository for '${p.aggName}'.`,
  "loom.workflow-foreach-source": (p: { owner: unknown; var: unknown }) =>
    `${p.owner}: 'for ${p.var} in …' iterates only the rows of a criterion or retrieval read: write '<Aggregate>.all(<Criterion>(…))' straight after 'in', or bind it with a 'let' first and iterate that name ('criterion Every of <Aggregate> = true' reads every row).  No other value can be iterated here.`,
  "loom.workflow-foreach-unknown-binding#workflow-in-for-references": (p: {
    owner: unknown;
    var: unknown;
    target: unknown;
    op: unknown;
  }) =>
    `${p.owner}: in 'for ${p.var}', '${p.target}.${p.op}(...)' references unknown binding '${p.target}'.`,
  "loom.workflow-foreach-unknown-binding#workflow-in-if-let-references": (p: {
    owner: unknown;
    var: unknown;
    target: unknown;
    op: unknown;
  }) =>
    `${p.owner}: in 'if let ${p.var}', '${p.target}.${p.op}(...)' references unknown binding '${p.target}'.`,
  "loom.workflow-foreach-unknown-binding#workflow-in-if-references": (p: {
    owner: unknown;
    target: unknown;
    op: unknown;
  }) =>
    `${p.owner}: in an 'if' branch, '${p.target}.${p.op}(...)' references unknown binding '${p.target}'.`,
  "loom.workflow-foreach-unknown-binding#workflow-in-with-references": (p: {
    owner: unknown;
    target: unknown;
    op: unknown;
  }) =>
    `${p.owner}: in a 'with' block, '${p.target}.${p.op}(...)' references unknown binding '${p.target}'.`,
  "loom.workflow-foreach-unknown-binding#workflow-in-match-references": (p: {
    owner: unknown;
    var: unknown;
    target: unknown;
    op: unknown;
  }) =>
    `${p.owner}: in the 'match' arm '${p.var}', '${p.target}.${p.op}(...)' references unknown binding '${p.target}'.`,
  "loom.workflow-unknown-binding": (p: { owner: unknown; target: unknown; op: unknown }) =>
    `${p.owner}: '${p.target}.${p.op}(...)' references unknown let-binding '${p.target}', or '${p.target}' isn't bound to an aggregate.`,
  "loom.workflow-unknown-operation": (p: {
    owner: unknown;
    aggName: unknown;
    op: unknown;
    suggestion?: unknown;
  }) =>
    `${p.owner}: aggregate '${p.aggName}' has no operation '${p.op}'.` + didYouMean(p.suggestion),
  "loom.workflow-remove-without-destroy": (p: { aggregate: unknown; body: unknown }) =>
    `'${p.body}' removes a '${p.aggregate}', but '${p.aggregate}' declares no \`destroy\`.  A remove is that aggregate's destroy: declare \`destroy { }\` (or \`has crud\`) on '${p.aggregate}', with a \`requires\` for who may delete, or drop the remove.`,
  "loom.workflow-private-operation": (p: { owner: unknown; aggName: unknown; opName: unknown }) =>
    `${p.owner}: '${p.aggName}.${p.opName}' is private.  Only the aggregate's own operations can call it.`,
  "loom.workflow-eventsourced-assign": (p: { owner: unknown; segments: unknown }) =>
    `${p.owner}: an event-sourced workflow can't assign its own state directly ('${p.segments}').  Change state by emitting an event with a matching 'apply' clause.`,
  "loom.workflow-send-placement#handler": (p: { handler: unknown; what: unknown }) =>
    `handler '${p.handler}': \`${p.what}\` — only a workflow sends a command.  A handler changes its aggregates itself (it may send a \`query\`); to run another handler's write, start a workflow (emit an event, or route a command to a workflow \`create\`).`,
  "loom.workflow-send-placement#reaction": (p: {
    owner: unknown;
    record: unknown;
    workflow: unknown;
  }) =>
    `${p.owner}: 'send ${p.record}' starts workflow '${p.workflow}', and a reaction starts a workflow by event only. ` +
    `'emit' an event here, and give '${p.workflow}' a 'create(e: <Event>) by e.<key>' that takes it.`,
  "loom.workflow-send-placement#outside": (p: { owner: unknown }) =>
    `a \`send\` sits in ${p.owner}, but only a workflow body or a handler sends.  Move it into a workflow's \`create\` or \`on\` body, or a handler (queries only).`,
  "loom.workflow-send-record#unknown": (p: {
    owner: unknown;
    record: unknown;
    context: unknown;
    suggestion?: string;
  }) =>
    `${p.owner}: \`send ${p.record}\` — context '${p.context}' declares no \`command\` or \`query\` record '${p.record}'.  ${p.suggestion ? `Did you mean \`${p.suggestion}\`?  Otherwise declare` : "Declare"} it (\`command ${p.record} { … }\`), or qualify the name with the context that declares it (\`send Billing.${p.record} { … }\`), which has to mark the record \`published\`.`,
  "loom.workflow-send-record#unknown-field": (p: {
    owner: unknown;
    record: unknown;
    field: unknown;
  }) =>
    `${p.owner}: \`send ${p.record}\` sets '${p.field}', which record '${p.record}' does not declare.`,
  "loom.workflow-send-record#missing-field": (p: {
    owner: unknown;
    record: unknown;
    field: unknown;
  }) =>
    `${p.owner}: \`send ${p.record}\` leaves out '${p.field}', a required field of record '${p.record}'.  Set it, or declare the field optional (\`${p.field}: T?\`).`,
  "loom.workflow-send-handler#none": (p: {
    owner: unknown;
    record: unknown;
    kind: unknown;
    context: unknown;
  }) =>
    `${p.owner}: \`send ${p.record}\` — nothing in context '${p.context}' catches ${p.kind} '${p.record}'.  Declare the one ${p.kind === "query" ? "`queryHandler`" : "`commandHandler`"} that takes it (\`${p.kind === "query" ? "queryHandler" : "commandHandler"} ${p.record}Handler(${p.kind === "query" ? "q" : "cmd"}: ${p.record}) { … }\`).`,
  "loom.workflow-send-handler#several": (p: {
    owner: unknown;
    record: unknown;
    handlers: unknown;
  }) =>
    `${p.owner}: \`send ${p.record}\` — ${p.handlers} all catch '${p.record}'.  A record is caught by exactly one handler; give each its own record.`,
  "loom.workflow-send-handler#paged": (p: { owner: unknown; record: unknown; handler: unknown }) =>
    `${p.owner}: \`send ${p.record}\` — handler '${p.handler}' answers a \`paged\` envelope, which a caller reads one page at a time; a workflow never sends a paged query.  Send a query whose handler returns the rows it needs (\`T[]\`), or a single value.`,
  "loom.workflow-send-handler#no-result": (p: {
    owner: unknown;
    record: unknown;
    name: unknown;
    handler: unknown;
  }) =>
    `${p.owner}: \`let ${p.name} = send ${p.record}\` binds a result, but handler '${p.handler}' declares none.  Declare its result type (\`: T\`), or send without \`let\`.`,
  "loom.workflow-send-handler#start-no-result": (p: {
    owner: unknown;
    record: unknown;
    name: unknown;
    workflow: unknown;
  }) =>
    `${p.owner}: \`let ${p.name} = send ${p.record}\` binds a result, but starting workflow '${p.workflow}' answers none: its \`create\` declares no result and the workflow keeps no instance whose id it could answer.  Declare the create's result (\`: T\`), or send without \`let\`.`,
  "loom.workflow-send-result-unmatched": (p: {
    owner: unknown;
    record: unknown;
    name: unknown;
    errors: unknown;
  }) =>
    `${p.owner}: \`let ${p.name} = send ${p.record}\` can answer ${p.errors}, and nothing matches '${p.name}'.  Match it (\`match ${p.name} { … }\`) so each error is answered or handled.`,
  "loom.workflow-steps-later-version": `Workflow steps ('step', 'undo', 'final') come in a later language version; a workflow is state plus entry blocks, and each block is one transaction.  To sequence work, emit an event from the block and react to it with \`on(e: E) by key { … }\` (a durable listener, one transaction per delivery); undo after a later failure is an explicit reaction to the failure event.`,
  "loom.workflow-step-cross-storage": (p: {
    owner: unknown;
    scope: unknown;
    deployable: unknown;
    reached: unknown;
  }) =>
    `${p.owner}: ${p.scope} must commit in one transaction, and in deployable '${p.deployable}' it reaches more than one database: ${p.reached}.  Send to one database only, or host the contexts on one storage.`,
  "loom.workflow-send-outbox-unsupported#query": (p: {
    owner: unknown;
    record: unknown;
    deployable: unknown;
    context: unknown;
  }) =>
    `${p.owner}: \`send ${p.record}\` from deployable '${p.deployable}': '${p.deployable}' does not host context '${p.context}', and a sent query runs in this request.  Host '${p.context}' in '${p.deployable}', or ask the deployable that hosts it through its api (a \`resource … kind: api\` call).`,
  "loom.workflow-send-outbox-unsupported": (p: {
    owner: unknown;
    record: unknown;
    deployable: unknown;
    context: unknown;
  }) =>
    `${p.owner}: \`send ${p.record}\` from deployable '${p.deployable}': '${p.deployable}' does not host context '${p.context}', and a command never crosses deployables.  Ask the deployable that hosts '${p.context}' through its api (a \`resource … kind: api\` call inside a reaction), or tell it through an event it listens to.`,
  "loom.workflow-unrecognised-statement": (p: { owner: unknown }) =>
    `${p.owner}: statement isn't a recognised workflow form.  Allowed: precondition, let, send, emit, own-state assignment ('field := value'); creating or changing an aggregate belongs in the 'commandHandler' the command is sent to.`,
  "loom.workflow-changes-aggregate": (p: { workflow: unknown; body: unknown; change: unknown }) =>
    `workflow '${p.workflow}' ${p.body}: '${p.change}' changes an aggregate in the workflow's own body.  A workflow changes aggregates only through commands: move the change into a 'commandHandler' and 'send' its command.`,
  "loom.workflow-send-isolation": (p: {
    owner: unknown;
    record: unknown;
    handler: unknown;
    level: unknown;
    joined: unknown;
  }) =>
    `${p.owner}: 'send ${p.record}' reaches '${p.handler}', which names 'isolationLevel: ${p.level}', but the send joins the block's transaction, which runs at ${p.joined}.  Declare the workflow 'transactional(${p.level})', or drop the handler's 'isolation'.`,
  "loom.workflow-send-isolation#data-source": (p: {
    owner: unknown;
    record: unknown;
    handler: unknown;
    level: unknown;
    joined: unknown;
  }) =>
    `${p.owner}: 'send ${p.record}' reaches '${p.handler}', which runs at its resource's 'isolationLevel: ${p.level}' when it commits alone, but the send joins the block's transaction, which runs at ${p.joined}.  Declare the workflow 'transactional(${p.level})' if the handler needs that level here.`,
  "loom.workflow-load-array-unsupported#domain-service": (p: {
    where: unknown;
    repoName: unknown;
  }) =>
    `'${p.repoName}.all(…)' in ${p.where} without a criterion reads the whole table, and no repository emits an unbounded load to run it (the implicit 'all()' is paged).  Read the rows with '${p.repoName}.all(<Criterion>(…))'.`,
  "loom.workflow-load-array-unsupported#handler": (p: { aggName: unknown }) =>
    `'${p.aggName}.all()' in a handler body reads the whole table, and no repository emits an unbounded load to run it (the implicit 'all()' is paged).  Read the rows with '${p.aggName}.all(<Criterion>(…))'; to read every row, declare 'criterion Every of ${p.aggName} = true' and write '${p.aggName}.all(Every)'.`,
} satisfies Record<string, MessageEntry>;
