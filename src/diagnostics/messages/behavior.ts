// The `behavior` family of the diagnostic-message catalog: behavior bodies and statements: `match`, functions, callable modifiers, handlers, domain services, externs, `throw`, loops and statement placement.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import { type Branched, type MessageEntry, misfitBranch } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = [
  "fail",
  "return",
  "statement",
  "match",
  "can",
  "unused",
  "function",
  "callable",
  "handler",
  "domain",
  "extern",
  "throw",
  "loop",
  "if",
  "iflet",
  "for",
  "bare",
  "unhandled",
  "method",
  "operation",
  "ignoring",
  "when",
  "unmapped",
] as const;

export const messages = {
  // ----------------------------------------------------------------------
  // src/language/validators/bypass-placement.ts
  // ----------------------------------------------------------------------
  "loom.ignoring-create-missing-field": (p: { name: unknown; aggName: unknown; fields: unknown }) =>
    `'${p.name}': '${p.aggName}.create(…)' ignores the stamp of ${p.fields}, so the call has ` +
    "to set it. Pass every field the ignored capability stamps.",
  "loom.ignoring-create-tenant": (p: { name: unknown; aggName: unknown; cap: unknown }) =>
    `'${p.name}': '${p.aggName}.create(…) ignoring ${p.cap}' — a create never skips the ` +
    "tenant. To create the row in another tenant, write it inside " +
    "'with currentTenant = … { … }'.",
  "loom.ignoring-create-no-stamp": (p: {
    name: unknown;
    aggName: unknown;
    cap: unknown;
    stamping: unknown;
  }) =>
    `'${p.name}': 'ignoring ${p.cap}' on '${p.aggName}.create(…)' skips nothing: ` +
    (p.stamping
      ? `the capabilities that stamp '${p.aggName}' are ${p.stamping}.`
      : `no capability stamps '${p.aggName}'.`),
  "loom.ignoring-create-event-log": (p: { name: unknown; aggName: unknown }) =>
    `'${p.name}': '${p.aggName}' is stored as an event log, and a create cannot skip its ` +
    "stamps there. Remove the 'ignoring' clause.",
  "loom.ignoring-read-after-write": (p: { where: unknown; read: unknown; after: unknown }) =>
    `${p.where} has already written ('${p.after}') when ${p.read} across tenants.  A read with ` +
    `\`ignoring tenantOwned\` sees committed rows only, so it comes before the first write: ` +
    `read first, keep the answer in a \`let\`, then write.`,
  "loom.ignoring-read-after-write#loop": (p: { where: unknown; read: unknown; after: unknown }) =>
    `A second round of the loop in ${p.where} has already written ('${p.after}' in the first) when ` +
    `${p.read} across tenants.  Such a read sees committed rows only: read once before the loop.`,
  "loom.ignoring-send": (p: { record: unknown }) =>
    `'send ${p.record} { … }' cannot take 'ignoring': the handler that runs is another unit's. ` +
    "Carry the values as fields of the command and write 'ignoring' on that handler's create " +
    "('let x = Agg.create(…) ignoring X').",
  "loom.ignoring-clause-placement": (p: { clause: unknown }) =>
    `'${p.clause}' sits in a position that DROPS it. A capability-filter bypass has four homes: ` +
    "a query-time projection's 'where' slot (before 'join' / 'group by' / 'select'), an inline " +
    "read bound by a 'let' ('let xs = <Aggregate>.all(C) ignoring …' / 'let o = <Aggregate>.find(C) ignoring …'), " +
    "an 'if let' source ('if let o = <Aggregate>.find(C) ignoring …' / '<Aggregate>.findBy(…) ignoring …'), or a " +
    "single-row read in a domainService operation ('<Aggregate>.find(id) ignoring … == null'); in a " +
    "context 'test' body, 'let o = Agg.find(id) ignoring …'. On a create it skips stamps " +
    "instead, in a workflow or handler body: 'let o = Agg.create(…) ignoring timestamped'. Written on any other expression it " +
    "parses, binds to that expression, and is " +
    "never read back — the read still applies every filter you asked it to skip. Move the clause " +
    "to the read it is meant to widen.",

  // ----------------------------------------------------------------------
  // src/language/validators/callable-sites.ts
  // ----------------------------------------------------------------------
  // ONE code, one `#<slug>` arm per SITE KIND — because the reason a modifier
  // is refused is a property of what the site IS, not of the modifier.  The
  // legality itself is declared data (`CALLABLE_SITES`,
  // `src/language/callable-sites.ts`); this is only its wording.  Before
  // M-T5.21 these were bare parse errors with nothing to say why.
  "loom.callable-modifier-not-allowed-here#lifecycle": (p: { feature: unknown; label: unknown }) =>
    `'${p.feature}' is not allowed on ${p.label}. A lifecycle action has no LOADED instance to gate: the framework allocates (create) or removes (destroy) around the body, so a 'when' canCommand predicate has nothing to evaluate. A lifecycle action carries a header 'requires' gate. Drop the modifier, or move the rule to the operation that owns the state.`,
  "loom.callable-modifier-not-allowed-here#applier": (p: { feature: unknown; label: unknown }) =>
    `'${p.feature}' is not allowed on ${p.label}. An applier is a PURE FOLD replayed from the event log — it must produce the same state on every replay — so nothing that can refuse the fold ('requires' / 'when') or hand it to a hand-written module ('extern') belongs on it. The command that emitted the event is where those rules go.`,
  "loom.callable-modifier-not-allowed-here#function": (p: { feature: unknown; label: unknown }) =>
    `'${p.feature}' is not allowed on ${p.label}. A 'function' is a pure helper over its parameters: no receiver to gate, no route to authorize, no persistence to audit. Put the rule on the operation that calls it.`,
  "loom.callable-modifier-not-allowed-here#handler": (p: { feature: unknown; label: unknown }) =>
    `'${p.feature}' is not allowed on ${p.label}. A handler is dispatched by the API layer, not routed per instance, so it carries only 'extern' (the bodyless, user-implemented form) and a header 'requires' gate; a 'when' has no loaded instance to evaluate.`,
  "loom.callable-modifier-not-allowed-here#domain-service": (p: {
    feature: unknown;
    label: unknown;
  }) =>
    `'${p.feature}' is not allowed on ${p.label}. A domain service is a stateless, context-internal calculator: no instance to gate, no route to authorize, no persistence to audit — and its body already refuses repository / extern / emit / this-write. Move the rule to the aggregate operation that owns the state.`,
  "loom.callable-modifier-not-allowed-here#workflow": (p: { feature: unknown; label: unknown }) =>
    `'${p.feature}' is not allowed on ${p.label}. A workflow member is orchestration, not an aggregate method: there is no 'this' for a 'when' canCommand gate to read, and the aggregate-only modifiers ('private' / 'extern') have no member to attach to. A workflow's command entry ('create') takes 'requires'; the workflow header takes its own 'requires' for the instance READ.`,
  "loom.callable-modifier-not-allowed-here#page-action": (p: {
    feature: unknown;
    label: unknown;
  }) =>
    `'${p.feature}' is not allowed on ${p.label}. A page or component 'action' runs in the browser, where the server-side modifiers mean nothing and nothing is enforceable. A page's own gate is the 'requires' page property; authorize the operation the action calls.`,

  // ----------------------------------------------------------------------
  // src/language/validators/handlers.ts
  // ----------------------------------------------------------------------
  "loom.extern-handler-has-body": (p: { kind: unknown; name: unknown }) =>
    `extern ${p.kind} '${p.name}': it has no body — the implementation is a scaffold-once, user-owned file the generated wrapper calls after the header's 'requires' gates pass. Move this statement into that file (a gate into the header: 'extern requires <expr>;'), or drop 'extern' to write the handler in Loom.`,
  "loom.handler-duplicate": (p: { kind: unknown; record: unknown; handlers: unknown }) =>
    `${p.kind} '${p.record}' is caught by '${p.handlers}'. A record has at most one handler; keep one and give the others their own record.`,
  "loom.handler-one-record": (p: {
    kind: unknown;
    name: unknown;
    word: unknown;
    record: unknown;
    param: unknown;
  }) =>
    `${p.kind} '${p.name}' takes one \`${p.word}\` record of its context and nothing else: a route and a 'send' name the record. ` +
    `Declare \`${p.word} ${p.record} { … }\` with the parameters as its fields, and write \`${p.kind} ${p.name}(${p.param}: ${p.record})\`.`,
  "loom.handler-missing-body": (p: { kind: unknown; name: unknown }) =>
    `${p.kind} '${p.name}' requires a '{ … }' body. Mark it 'extern' (and end with ';') ` +
    `to hand the implementation to a scaffold-once user-owned file.`,
  "loom.handler-starts-workflow": (p: { caller: unknown; workflow: unknown }) =>
    `${p.caller} names workflow '${p.workflow}', but nothing starts a workflow by name ` +
    `(a queryHandler reads its instances with \`${p.workflow}.instances()\` / \`${p.workflow}.instance(k)\`). ` +
    `Emit an event the workflow's event-started create (\`create(e: …) by …\`) reacts to; ` +
    `it starts after the caller commits.`,

  // ----------------------------------------------------------------------
  // src/language/validators/match.ts
  // ----------------------------------------------------------------------
  "loom.match-subject-not-simple":
    `A variant 'match' subject must be a simple reference or let-bound name — not a call. ` +
    `Bind the result to a 'let' first, then match on that name (avoids double-evaluation).`,

  // ----------------------------------------------------------------------
  // src/language/validators/seed.ts
  // ----------------------------------------------------------------------
  // The `ThrowKind` grammar slot is reachable on any member call — it had to be,
  // because `precondition` / `invariant` are hard keywords no `CallArg` can
  // carry.  The word would otherwise be silently dropped in lowering (it is a
  // sibling of `args`, not a member of it): validates clean, means something
  // else.
  "loom.throw-kind-outside-tothrow": (p: { kind: unknown; member: unknown }) =>
    `'${p.kind}' is a throw-KIND word, not a value — it is only meaningful as the argument ` +
    `of the throw assertion, \`expect(<call>).toThrow(${p.kind})\`. Here it sits in ` +
    `\`.${p.member}(...)\`, which would drop it. If you meant the domain rule, a ` +
    "`precondition` is a statement in an operation body and an `invariant` is an aggregate " +
    "member — neither is an expression.",
  // `toThrow(<kind>)` in a CONTEXT-INTEGRATION test.  Third tier, third reason:
  // not the wire flattening the rung (that is the e2e message above) — simply
  // that this tier renders through a different emitter which does not carry
  // the rung, and would drop the word.
  "loom.throw-kind-integration-unsupported": (p: {
    kind: unknown;
    name: unknown;
    testName: unknown;
  }) =>
    `context '${p.name}' integration test '${p.testName}': 'toThrow(${p.kind})' pins WHICH ` +
    "domain rung rejected the call, and that is a UNIT-tier assertion. The context-integration " +
    "rung renders through a separate emitter that carries no rung, so the argument would be " +
    "dropped and the test would quietly assert only that something threw. Use a bare " +
    `\`toThrow()\` here, and assert the rung in a unit \`test\` nested in the aggregate, ` +
    `where \`toThrow(${p.kind})\` reads the real domain error.`,

  // ----------------------------------------------------------------------
  // src/language/validators/statements.ts
  // ----------------------------------------------------------------------
  "loom.when-references-op-param": (p: { name: unknown; param: unknown }) =>
    `'when' on operation '${p.name}' references parameter '${p.param}' — a 'when' gate is a predicate over the aggregate's state only (its can-${p.name} query has no arguments). Move argument-aware checks into a 'precondition' in the body.`,

  // --- the M-T9.56 drain of `statements.ts` -------------------------------
  "loom.when-private-operation": (p: { name: unknown }) =>
    `'when' on private operation '${p.name}' gates the domain method but exposes nothing — a private operation has no HTTP entry point, so no can-${p.name} query is emitted for a UI to read the gate.`,
  "loom.when-not-bool": (p: { branch?: unknown; actual: unknown }) =>
    `'when' must be of type 'bool', got '${p.actual}'.${misfitBranch(p.branch)}`,
  "loom.operation-self-call": (p: { name: unknown }) => `Operation '${p.name}' calls itself.`,
  "loom.operation-patch": (p: { reason: unknown }) =>
    `'patch(…)' is not valid here: ${p.reason}. Write it as ` +
    `'operation update(title: string) { patch(title) }'.`,
  "loom.operation-patch#call": (p: { label: unknown; reason: unknown }) =>
    `${p.label}: ${p.reason}.`,
  "loom.bare-statement-invalid":
    "Bare statement must be an assignment, collection mutation, or function/operation call.",

  // ----------------------------------------------------------------------
  // src/language/validators/stmt-placement.ts
  // ----------------------------------------------------------------------
  "loom.if-not-bool": (p: Branched & { actual: unknown }) =>
    `The condition of 'if' must be 'bool', got '${p.actual}'.${misfitBranch(p.branch)} Compare the value: 'count > 0', 'name != ""'.`,
  "loom.if-let-placement": (p: { owner: unknown }) =>
    `'if let' binds the optional result of a repository read and branches on its presence; only a workflow body ('create' / 'on') or a top-level 'commandHandler' / 'queryHandler' lowers it. This one is in ${p.owner}, which has no such lowering — do the optional read in a workflow or handler and pass the resolved value in. This is a permanent placement rule, not a missing feature.`,
  "loom.for-placement": (p: { owner: unknown }) =>
    `A 'for' stands in an aggregate's operation or 'apply', where it walks a list the body holds ('for l in lines { … }'), and in a workflow ('create' / 'on') or a top-level 'commandHandler' / 'queryHandler', where it walks the rows of a read ('for o in <Aggregate>.all(<Criterion>(…))'). This one is in ${p.owner}. Move the loop to one of those; a check over a list is one expression ('lines.all(l => l.qty > 0)').`,
  "loom.for-not-list": (p: { list: unknown; type: unknown }) =>
    `A 'for' walks a list, and '${p.list}' is '${p.type}'.`,
  "loom.for-changes-list": (p: { loop: unknown; list: unknown; how: unknown }) =>
    `The loop over '${p.loop}' walks '${p.list}' and changes it on the way: its body ${p.how}. ` +
    `Change the list after the loop ('${p.list} := ${p.list}.where(x => …)'), or walk a list made from it ('for ${p.loop} in ${p.list}.where(x => …)').`,

  // ----------------------------------------------------------------------
  // src/language/validators/structural.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `structural.ts` -------------------------------
  "loom.bare-aggregate-in-type": (p: { aggName: unknown }) =>
    `References across aggregate boundaries need an id link — write '${p.aggName} id' (or '${p.aggName} id[]' for many-to-many).`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/structural-checks.ts
  // ----------------------------------------------------------------------
  // A block-bodied `function` is a PURE helper over its parameters.  The five
  // variants below are the five ways a body reaches past that.  None leads with
  // a location: the site's `source` is already `Ctx/Owner.function[name]`, which
  // says the kind and the name both.
  "loom.function-block-impure#mutation": (p: { target: unknown }) =>
    `'${p.target}' is mutated, but a 'function' is a PURE helper over its parameters — ` +
    `it may not write aggregate state.  Move the mutation into an 'operation' (which ` +
    `owns 'this'), or return a value instead.`,
  "loom.function-block-impure#emit": (p: { eventName: unknown }) =>
    `'emit ${p.eventName}' is not allowed — a 'function' is pure (no side effects).  ` +
    `Emit the event from the 'operation' that decides it.`,
  "loom.function-block-impure#call-stmt": (p: { name: unknown; target: unknown }) =>
    `call to '${p.name}' (${p.target}) is not allowed in a pure block-body 'function' — ` +
    `it invokes a mutating operation/action.  Call a pure 'function', or move the logic ` +
    `into an 'operation'.`,
  "loom.function-block-impure#call-expr": (p: { name: unknown; callKind: unknown }) =>
    `call to '${p.name}' (${p.callKind}) reaches beyond the pure subset — a block-body ` +
    `'function' may only call other pure 'function's (no operations, repository reads, ` +
    `domain services, externs, or workflow starts).  Move the side-effecting logic into ` +
    `an 'operation' or a 'domainService'.`,
  "loom.function-block-impure#method-call": (p: { member: unknown }) =>
    `method call '${p.member}(…)' on a receiver is not allowed in a pure block-body ` +
    `'function' — call a pure 'function' instead, or move the logic into an 'operation'.`,

  // --- M-T5.34 / #2864 D6, decision D-2 -----------------------------------
  "loom.unmapped-error-status": (p: { name: unknown; aggName: unknown; opName: unknown }) =>
    `error '${p.name}' returned by '${p.aggName}.${p.opName}' has no stdlib default HTTP ` +
    `status and no api \`httpStatus ${p.name} -> <code>\` mapping, so it defaults to 500. Add ` +
    `a \`httpStatus ${p.name} -> <code>\` line to the api serving this context to set an ` +
    `explicit status.`,
  "loom.extern-on-private-operation": (p: { name: unknown; opName: unknown }) =>
    `aggregate '${p.name}' operation '${p.opName}': 'extern' isn't valid on a private operation. ` +
    `Private operations are callable only from inside the aggregate, so there's nowhere for an external handler to plug in. Make the operation public, or drop 'extern'.`,
  "loom.extern-body-not-precondition": (p: { name: unknown; opName: unknown; kind: unknown }) =>
    `aggregate '${p.name}' operation '${p.opName}': an 'extern' body may only contain 'precondition' statements (found '${p.kind}'). ` +
    `The user-supplied handler owns mutation, emit, and any other logic — leave the .ddd body to the checks that run before it, and write a 'requires' gate in the header.`,
  "loom.loop-gate-not-implied": (p: {
    where: unknown;
    loopVar: unknown;
    source: unknown;
    op: unknown;
    gate: unknown;
  }) =>
    `${p.where} calls '${p.op}' on every '${p.loopVar}' in '${p.source}', but the read's predicate does not ` +
    `include the operation's gate '${p.gate}' — every row that fails it aborts the loop with 409 Disallowed. ` +
    `Add the gate's conjuncts to the criterion or retrieval the read runs (\`… && ${p.gate}\`).`,

  // --- the M-T9.56 drain of `match.ts` ------------------------------------
  // The `match { … }` shape rules and the `expect(…).<matcher>(…)` vocabulary,
  // all of which used to arrive as `loom.unknown`.
  "loom.match-empty": "Empty 'match { }' — must declare at least one arm or an 'else' branch.",
  "loom.match-no-else":
    "'match' expression has no 'else' arm — when no arm matches, the expression is undefined. Add 'else => …' for exhaustive coverage.",
  "loom.match-non-union-subject": (p: { subjectType: unknown }) =>
    `variant 'match' subject is not a union — its type is ${
      p.subjectType
    }. A variant match discriminates an 'or'-union value by variant.`,
  "loom.match-unknown-variant": (p: { varType: unknown; variants: unknown }) =>
    `variant 'match' arm names '${p.varType}', which is not a variant of the subject union {${p.variants}}.`,
  "loom.match-unknown-variant#no-result": (p: { varType: unknown }) =>
    `Variant 'match' arm names '${p.varType}', but the operation returns nothing, so no value of ` +
    `any type is answered.  Write its success arm \`Ok => …\`.`,
  "loom.match-unknown-variant#ok-binding": (p: { binding: unknown }) =>
    `The \`Ok\` arm binds '${p.binding}', but the operation returns nothing.  Write \`Ok => …\`.`,
  "loom.match-unknown-variant#ok-on-value": () =>
    "`Ok => …` is the success arm of an operation that returns nothing.  This 'match' is on a " +
    "value: name each arm by its type.",
  "loom.match-duplicate-variant": (p: { varType: unknown }) =>
    `variant 'match' matches '${p.varType}' more than once — each variant may appear in at most one arm.`,
  "loom.match-non-exhaustive": (p: { missingTags: unknown }) =>
    `variant 'match' does not cover ${p.missingTags} and has no 'else' arm — the expression is undefined for those variants. Add the missing arm(s) or an 'else => …'.`,

  // ----------------------------------------------------------------------
  // src/language/validators/toplevel-function.ts
  // ----------------------------------------------------------------------
  "loom.function-toplevel-block": (p: { name: unknown }) =>
    `A top-level 'function' must be expression-form ('function ${p.name}(…): T = <expr>'). ` +
    `Block-form top-level functions (a '{ … }' body) aren't supported yet — express it as a ` +
    `single expression, or make it a member of an aggregate / value object.`,
  "loom.function-recursive": (p: { name: unknown }) =>
    `Top-level 'function ${p.name}' is part of a recursion cycle. Expression-form functions ` +
    `inline at their call sites, so they must not call themselves — directly or through ` +
    `another top-level function that calls back.`,
  "loom.unhandled-result": (p: { call: unknown; type: unknown; errors: unknown }) =>
    `'${p.call}' returns '${p.type}' and its ${p.errors} case is discarded. ` +
    `Bind it with 'let' and 'match' that name.`,
  "loom.unhandled-result#form": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    type: unknown;
    errors: unknown;
  }) =>
    `${p.site}: the OperationForm over '${p.api}.${p.operation}' drops its ${p.errors} case: the write returns '${p.type}'. ` +
    `Match it in the form: 'onResult: r => match r { <Variant> v => toast(…) }', one arm per variant.`,
  "loom.unhandled-result#unread-let": (p: { name: unknown; type: unknown; errors: unknown }) =>
    `'let ${p.name}' holds a '${p.type}' that is never read, so its ${p.errors} case is discarded. ` +
    `Match it, or use it.`,
  "loom.handler-return-not-last#match-arm": (p: { label: unknown }) =>
    `${p.label}: 'return' sits inside a 'match' arm.  A handler answers once, after its body has ` +
    `run, so an arm may end in 'return' only when the 'match' is the body's last statement and every ` +
    `arm ends in 'return', 'fail' or 'notFound'.  ` +
    `Otherwise compute the answer with the value form — 'let r = match x { A a => …, ` +
    `B b => … }' — and end the body with 'return r' (not for the result of an operation that changes an aggregate: its 'match' has to be the last statement).`,
  "loom.can-receiver": (p: { name: unknown; op: unknown }) =>
    `'can ${p.name}.${p.op}(…)' asks an aggregate's operation, but '${p.name}' is not an ` +
    `aggregate.  Load the row first — 'let o = <Aggregate>.get(id)' — and ask 'can o.${p.op}(…)'.`,
  "loom.can-operation": (p: { aggregate: unknown; name: unknown; op: unknown }) =>
    `'can ${p.name}.${p.op}(…)': aggregate '${p.aggregate}' declares no operation '${p.op}'.`,
  "loom.can-args": (p: { aggregate: unknown; op: unknown; expected: unknown; actual: unknown }) =>
    `'can …${p.op}(…)' passes ${p.actual} argument(s), but '${p.aggregate}.${p.op}' takes ` +
    `${p.expected}.`,
  "loom.can-args#gate-reads": (p: { aggregate: unknown; op: unknown; param: unknown }) =>
    `'can …${p.op}(…)' leaves out '${p.param}', which a gate of '${p.aggregate}.${p.op}' reads.  ` +
    `Pass it by name: 'can …${p.op}(${p.param}: …)'.`,
  "loom.can-args#unknown": (p: { aggregate: unknown; op: unknown; param: unknown }) =>
    `'can …${p.op}(${p.param}: …)': '${p.aggregate}.${p.op}' has no parameter '${p.param}'.`,
  "loom.can-args#twice": (p: { aggregate: unknown; op: unknown; param: unknown }) =>
    `'can …${p.op}(…)' passes '${p.param}' of '${p.aggregate}.${p.op}' twice.`,
  "loom.can-write-scope": (p: { aggregate: unknown; op: unknown }) =>
    `'can …${p.op}(…)' cannot be asked here: a policy lets a caller read '${p.aggregate}' rows it ` +
    `may not write, so the answer reads the database, and a lambda or a synchronous body cannot ` +
    `wait for that.  Ask it in the handler's or workflow's own statements: load the row with ` +
    `'let o = ${p.aggregate}.get(id)', or loop with 'for', then 'can o.${p.op}(…)'.`,

  "loom.fail-not-error": (p: { actual: unknown }) =>
    `'fail' answers a declared error, and this value is '${p.actual}'.  Answer a success with ` +
    `'return', or declare the record as an 'error'.`,
  "loom.fail-not-error#unmatched": (p: { actual: unknown }) =>
    `'fail' answers a declared error, and this value is '${p.actual}', which may be a success.  ` +
    `Match it: 'match r { <Success> v => { return v }  <Error> e => { fail e } }'.`,
  "loom.fail-undeclared": (p: { owner: unknown; error: unknown }) =>
    `'fail ${p.error}' in ${p.owner}, whose declared result does not name '${p.error}'.  Add it ` +
    `to the result: '…: <Success> or ${p.error}'.`,
  "loom.fail-undeclared#no-caller": (p: { owner: unknown; error: unknown }) =>
    `'fail ${p.error}' in ${p.owner}, which answers no caller.  Refuse with 'precondition' or ` +
    `'requires', or 'emit' an event that says what went wrong.`,
  "loom.fail-unreachable": () =>
    "This statement follows a 'fail', which ends the body: it can never run.  Move it before " +
    "the 'fail', or into another branch.",
  "loom.return-type-mismatch": (p: Record<"label" | "actual" | "declared", unknown> & Branched) =>
    `${p.label} returns '${p.actual}' but is declared to return '${p.declared}'.${misfitBranch(p.branch)}`,
  "loom.return-error": (p: { error: unknown }) =>
    `'return' answers a success, and '${p.error}' is a declared error.  Write 'fail ${p.error} { … }'.`,
  "loom.return-error#leg": (p: { error: unknown }) =>
    `'return' answers a success, and one leg of this value is the declared error '${p.error}'.  ` +
    `Answer it with a statement: 'if <condition> { fail ${p.error} { … } }' before the 'return', or ` +
    `a 'match' statement whose arms say 'return' or 'fail'.`,
  "loom.return-error#unmatched": (p: { type: unknown; error: unknown }) =>
    `'return' answers a success, and this value is '${p.type}', which may be ${p.error}.  Match ` +
    `it: 'match r { <Success> v => { return v }  <Error> e => { fail e } }'.`,
  "loom.return-missing": (p: { label: unknown; declared: unknown }) =>
    `${p.label} is declared to return '${p.declared}' but not every path ends in a \`return\`. ` +
    `End each branch with \`return <value>\` or \`fail <Error>\` (an \`if\` needs an \`else\` that returns too).`,
  "loom.handler-return-untyped": (p: { label: unknown }) =>
    `${p.label} ends in 'return' but declares no result type.  Annotate it — ` +
    `'commandHandler H(…): T { … return <expr> }' — so the route and the command bus ` +
    `publish what it answers, or drop the 'return' to answer 204 No Content.`,
  "loom.handler-return-not-last": (p: { label: unknown }) =>
    `${p.label}: 'return' must be the last top-level statement of the body, or the last ` +
    `statement of every branch of a final 'if let … else' or 'match' (a branch may end in 'notFound' or ` +
    `'fail' instead). A handler answers once, after its body has run, so a 'return' anywhere else would ` +
    `not stop the statements after it.`,
  "loom.function-return-type-mismatch": (p: {
    branch?: unknown;
    name: unknown;
    actual: unknown;
    declared: unknown;
  }) =>
    `Function '${p.name}' returns '${p.actual}' but is declared to return '${p.declared}'.${misfitBranch(p.branch)}`,

  // ----------------------------------------------------------------------
  // src/language/validators/types.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `types.ts` ------------------------------------
  "loom.bare-collection-accessor": (p: { member: unknown }) =>
    `'${p.member}' over a collection needs a lambda — write '<collection>.${p.member}(x => …)'. A bare '.${p.member}' has no renderable form.`,
  "loom.function-block-no-return": (p: { name: unknown; declared: unknown }) =>
    `Block-body function '${p.name}' must 'return' a value of type '${p.declared}' on every path.  ` +
    `A 'return' inside an 'if' counts, but only when the conditional covers both paths — ` +
    `an 'if' (or an 'else if' chain) with no final 'else' leaves one path with no value.`,

  // ----------------------------------------------------------------------
  // src/language/validators/ui.ts
  // ----------------------------------------------------------------------
  "loom.extern-component-has-body": (p: { name: unknown; externPath: unknown }) =>
    `Extern component '${p.name}' must not declare a 'body:' — its rendering is owned by the hand-written module at '${p.externPath}'. Remove the body, or drop 'extern from' to make it a normal component.`,

  // --- the M-T9.56 drain of `ui.ts` ---------------------------------------
  "loom.extern-function-shadows-stdlib": (p: { name: unknown }) =>
    `extern function '${p.name}' shadows a walker-stdlib primitive.  Pick a different name.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/domain-service-checks.ts
  // ----------------------------------------------------------------------
  "loom.domain-service-no-principal": (p: { where: unknown }) =>
    `A stateless domain service is never handed the caller's principal, so the read of \`currentUser\` in ${p.where} has nothing to read.  Gate in the operation or workflow that calls the service, or pass the value the calculation needs as a parameter.`,
  "loom.domain-service-no-emit": (p: { where: unknown; eventName: unknown }) =>
    `${p.where}: 'emit ${p.eventName}' is not allowed — a stateless domain service has no identity to attribute an event to.  Emit from the aggregate or workflow that owns the fact.`,
  "loom.domain-service-no-mutation": (p: { where: unknown; segments: unknown; kind: unknown }) =>
    `${p.where}: '${p.segments} ${p.kind}' writes to aggregate state, but a domain service has no 'this' to mutate.  Return the value, and change the aggregate through its own operation in the command handler.`,
  "loom.domain-service-changes-aggregate": (p: { where: unknown; call: unknown; agg: unknown }) =>
    `'${p.call}(…)' in ${p.where} calls an operation of '${p.agg}', but a domain service calculates and may read; it changes nothing.  Load the '${p.agg}' in a command handler and call the operation there ('let x = ${p.agg}.get(id)', then 'x.${String(p.call).split(".").pop()}(…)'); the service can return the values the handler needs.`,
  "loom.domain-service-no-repo-write": (p: {
    where: unknown;
    recvName: unknown;
    member: unknown;
  }) =>
    `${p.where}: repository WRITE '${p.recvName}.${p.member}(…)' is not allowed — a domain service may run read-only queries (the 'reading' tier), but persistence writes (remove, and the refused save/insert/update/add/commit) belong to a command handler.`,
  "loom.domain-service-read-unsupported": (p: {
    where: unknown;
    recvName: unknown;
    member: unknown;
  }) =>
    `${p.where}: the repository read '${p.recvName}.${p.member}(…)' is used as a MEMBER ` +
    `RECEIVER, and only a read that is the WHOLE expression is recognised — so no read port is ` +
    `threaded into the service and every backend emits the bare name '${p.recvName}' ` +
    `(TS2304 / CS0103 / "cannot find symbol" / F821, and invalid Elixir).  Bind it first ` +
    `(\`let x = ${p.recvName}.${p.member}(…)\`) and read the member off the binding.`,
  "loom.domain-service-no-workflow-start": (p: { where: unknown; recvName: unknown }) =>
    `${p.where}: starting workflow '${p.recvName}' is not allowed — a domain-layer service cannot reach into the application layer.`,
  "loom.domain-service-infra-call-from-aggregate": (p: {
    where: unknown;
    service: unknown;
    op: unknown;
  }) =>
    `${p.where}: call to domain service '${p.service}.${p.op}(…)' reads a repository, which the domain layer may not do from inside an aggregate.  Move the call into the orchestrating workflow / command handler, which loads the aggregates and owns the commit.`,
  "loom.domain-service-cross-context-read": (p: {
    where: unknown;
    recvName: unknown;
    ownContext: unknown;
    otherContext: unknown;
  }) =>
    `${p.where}: repository '${p.recvName}' is declared in context '${p.otherContext}', not in this service's own context '${p.ownContext}' — a domain service is an internal detail of its context and may only read its own repositories. Cross-context data crosses at the context's PUBLIC surface instead: have the orchestrating workflow fetch it — through '${p.otherContext}''s api (a 'resource { kind: api }' binding gives a typed in-system call), or from a local projection folded over '${p.otherContext}''s published events (via a channel) — and pass the value into the service as a parameter. Or move the service into '${p.otherContext}'.`,
  // The Phoenix emitter's internal floor for the same boundary.  It replaces a
  // branch that used to emit a `def` whose body was a RUNTIME `raise` — code
  // that compiles, ships, and fails on first call.  Structurally unreachable:
  // `lowerDomainService` resolves a service's repository reads against
  // `env.ctx.members` alone, so a read-repo can never name a foreign
  // repository, and the shape that motivated the branch is refused at phase ⑦
  // by the code above.
  "loom.domain-service-cross-context-read#elixir-emit-invariant": (p: {
    operation: unknown;
    ports: unknown;
  }) =>
    `internal: elixir domain-service operation '${p.operation}' has read-repos outside its own context (${p.ports}). Lowering cannot produce that shape, and the IR validator's cross-context-read gate refuses the body that would want it — reaching here means a hand-built IR bypassed both.`,
  "loom.domain-service-single-aggregate": (p: { name: unknown }) =>
    `domainService '${p.name}': every operation takes a single aggregate parameter — consider declaring the behaviour as an 'operation' on that aggregate instead of a domain service.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/store-checks.ts
  // ----------------------------------------------------------------------
  "loom.if-stmt-page-body-unsupported": (p: { where: unknown; uiName: unknown }) =>
    `An \`if\` statement is used in ${p.where} on ui '${p.uiName}'.  The \`if\` ` +
    `STATEMENT is a backend-body form (aggregate / domain-service operations); no frontend ` +
    `renders it.  A page expresses a condition as a VALUE — a ternary ` +
    `(\`cond ? a : b\`) or a \`match { cond => …, else => … }\` — and discriminates a ` +
    `union result with \`match await <op>() { … }\`.`,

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
  "loom.match-await-arg-mismatch": (p: {
    where: unknown;
    aggregate: unknown;
    op: unknown;
    length: unknown;
    sig: unknown;
    paramsLength: unknown;
    length2: unknown;
  }) =>
    `\`match await ${p.aggregate}.${p.op}(…)\` passes ${p.length} ` +
    `argument(s), but operation \`${p.op}(${p.sig})\` expects ${p.paramsLength} ` +
    `(${p.length2} required).  The awaited call's ` +
    `arguments build the request payload — a mismatch ships a broken request.  Pass one argument ` +
    `per parameter, in order.`,
  "loom.match-await-arg-type": (p: {
    where: unknown;
    aggregate: unknown;
    op: unknown;
    argFam: unknown;
    value: unknown;
    name: unknown;
    type: unknown;
    paramFam: unknown;
  }) =>
    `\`match await ${p.aggregate}.${p.op}(…)\` passes a ${p.argFam} ` +
    `literal (\`${p.value}\`) for parameter \`${p.name}: ${p.type}\` ` +
    `(a ${p.paramFam} type).  The argument encodes into the request payload — pass a ${p.paramFam} value.`,
  "loom.method-call-unresolved-receiver": (p: {
    where: unknown;
    receiver: unknown;
    member: unknown;
    name: unknown;
  }) =>
    `method call \`${p.receiver}.${p.member}(…)\` has an ` +
    `unresolved receiver '${p.name}'. A method-call receiver must resolve to a page/component ` +
    `parameter, state / derived value, lambda binding, or a declared api handle ` +
    `(\`api <Handle>: <Api>\`). Declare the handle, or fix the reference.`,

  "loom.method-call-unresolved-receiver#handle-member": (p: {
    receiver: unknown;
    member: unknown;
    name: unknown;
    bad: unknown;
  }) =>
    `method call \`${p.receiver}.${p.member}(…)\` reads '${p.bad}' off the api handle ` +
    `'${p.name}', which names no aggregate, projection or workflow. Check the spelling.`,
  "loom.method-call-unresolved-receiver#workflow-off-handle": (p: {
    receiver: unknown;
    member: unknown;
    name: unknown;
    bad: unknown;
  }) =>
    `method call \`${p.receiver}.${p.member}(…)\` reads the workflow '${p.bad}' ` +
    `straight off the api handle '${p.name}'. A workflow is reached through \`workflows\`: ` +
    `write \`${p.name}.workflows.${p.bad}.${p.member}(…)\`.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/workflow-checks.ts
  // ----------------------------------------------------------------------
  "loom.handler-unknown-name": (p: {
    handler: unknown;
    where: unknown;
    name: unknown;
    reason: unknown;
  }) =>
    `${p.handler}: ${p.where} references '${p.name}', which binds to nothing in a handler body — ` +
    `it is ${p.reason}. Every backend would render '${p.name}' verbatim as a name the generated ` +
    `handler never binds, so the project would not compile. Use a parameter, a 'let' binding, or ` +
    `a read of one of this context's aggregates bound to a 'let' ('let x = <Aggregate>.get(…)').`,
  "loom.statement-receiver": (p: { shown: unknown; receiver: unknown; kind: unknown }) =>
    `'${p.shown}(…)' calls nothing: '${p.receiver}' is ${p.kind}, which has no operation to call. Call an operation on an aggregate value (\`let x = <Aggregate>.get(id)\`, then \`x.<operation>(…)\`), or delete the line.`,
  "loom.statement-receiver#workflow-from-page": (p: { shown: unknown; receiver: unknown }) =>
    `'${p.shown}(…)' calls nothing: '${p.receiver}' is a workflow, which a page starts with a form — \`WorkflowForm { runs: <workflow> }\` naming '${p.receiver}'.`,
  "loom.statement-receiver#domain-from-page": (p: { shown: unknown; receiver: unknown }) =>
    `'${p.shown}(…)' calls nothing: '${p.receiver}' is a domainService, which runs on the server — a page calls no domain code. Call an operation of the api instead, or compute the value in the page.`,
  "loom.statement-receiver#no-operation": (p: {
    shown: unknown;
    kind: unknown;
    receiver: unknown;
    member: unknown;
    ops: unknown;
  }) =>
    `'${p.shown}(…)' calls nothing: ${p.kind} '${p.receiver}' has no operation '${p.member}'. Its operations: ${p.ops}.`,
  "loom.statement-receiver#read-unbound": (p: { receiver: unknown; member: unknown }) =>
    `'${p.receiver}.${p.member}(…)' on a line of its own drops what it reads. Bind it: \`let x = ${p.receiver}.${p.member}(…)\`.`,
  "loom.statement-receiver#list-read-unbound": (p: { receiver: unknown }) =>
    `'${p.receiver}.all(…)' on a line of its own reads rows and drops them. Delete the line, or bind the rows the body uses: \`let xs = ${p.receiver}.all(<Criterion>)\`.`,
  "loom.statement-receiver#create-unbound": (p: { receiver: unknown; member: unknown }) =>
    `'${p.receiver}.${p.member}(…)' on a line of its own builds a value and drops it. Bind it: \`let x = ${p.receiver}.${p.member}(…)\` — a bound \`create\` is saved when the body ends.`,
  "loom.statement-receiver#create-in-workflow": (p: { receiver: unknown; member: unknown }) =>
    `'${p.receiver}.${p.member}(…)' on a line of its own builds a value and drops it, and a workflow creates nothing itself. Send the command whose handler creates it: \`send Create${p.receiver}Command { … }\`.`,
  "loom.statement-receiver#bare-in-service": (p: { name: unknown }) =>
    `'${p.name}(…)' calls nothing: a domain service calls its own and other services' operations by the service's name. Write \`<Service>.${p.name}(…)\`, or delete the line.`,
  "loom.handler-unrecognised-statement": (p: { handler: unknown }) =>
    `${p.handler}: statement isn't a recognised handler form.  Allowed: precondition, requires, ` +
    "let (repo / factory / scalar), name.op(args), emit, and a final `return`.  A handler has " +
    "no state of its own, so it assigns nothing — call an operation on a loaded aggregate " +
    "(`let o = Order.get(id)` then `o.close()`) instead.",
  "loom.iflet-bad-source": (p: { owner: unknown; var: unknown }) =>
    `${p.owner}: 'if let ${p.var} = ...' must bind '<Aggregate>.find(<Criterion>)', '<Aggregate>.find(id)' or '<Aggregate>.findBy(…)' (a read that answers 'T?'), or a 'let' binding of one of these.`,
  "loom.iflet-bad-source#handler": (p: { kind: unknown; name: unknown; var: unknown }) =>
    `${p.kind} '${p.name}': 'if let ${p.var} = ...' must bind '<Aggregate>.find(<Criterion>)', '<Aggregate>.find(id)' or '<Aggregate>.findBy(…)' (a read that answers 'T?'), or a 'let' binding of one of these.`,
  "loom.unused-let": (p: { name: unknown; owner: unknown }) =>
    `'let ${p.name}' in ${p.owner} is never read.  Read it, or drop the binding: keep the ` +
    `right-hand side as a bare statement if it has an effect (an operation or resource call), ` +
    `and delete it if it does not (a 'find' / 'findBy' / 'all' read answers absence as a value, ` +
    `so an unread one does nothing).  A 'get' / 'getBy' read is not flagged — it raises ` +
    `not-found on a miss, so its binding is an existence check — and neither is a binding the ` +
    `body saves.`,
} satisfies Record<string, MessageEntry>;
