// The `e2e` family of the diagnostic-message catalog: `test e2e` blocks — the calls
// they make, the bodies they send and what they read back.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import { RUNTIME_HEADERS } from "../../util/runtime-wire-names.js";
import { didYouMean, type MessageEntry } from "./_shared.js";

export const segments = ["e2e"] as const;

export const messages = {
  // `toThrow` in a UI e2e body.  Two messages, one code: the status form and
  // the bare form fail for overlapping but distinct reasons, and a refusal that
  // does not name the author's own argument reads as a parser quirk.
  //
  // The api body keeps `toThrow(<status>)` — there it is a real response status
  // off a real `fetch`, pinned by `e2e-render.ts`'s `/→ N\b/` matcher.  The ui
  // body has a DOM state instead, which is NOT the same assertion; conflating
  // the two is what produced the dropped argument in the first place.
  "loom.e2e-ui-throw-invalid#status": (p: { status: unknown }) =>
    `'toThrow(${p.status})' pins an HTTP status, but this 'test e2e' block targets a ` +
    "frontend, so it lowers to a Playwright spec driven through the generated page " +
    `objects — there is no HTTP response to read ${p.status} from. The emitted form ` +
    "validates CLIENT-side (a schema derived from the aggregate's own invariants), so an " +
    "invalid submit issues no request at all. Assert the DOM state instead — " +
    "`expect(<row>.<field>).toHaveText(...)` / `.toHaveCount(...)` / `.toBeVisible()` on a " +
    "row the test has on screen — or move the negative case to a block written " +
    `\`against <backend-deployable>\` with \`api.<aggregate>....\`, where \`toThrow(${p.status})\` ` +
    "pins a real response status.",
  "loom.e2e-ui-throw-invalid#bare":
    "'toThrow()' cannot run in a 'test e2e' block that targets a frontend: the generated " +
    "page object's `submit()` awaits the detail page's testid, which an invalid form never " +
    "renders, so the assertion settles only when a Playwright timeout fires — it can never " +
    "pass for the reason it was written. Assert the DOM state instead — " +
    "`expect(<row>.<field>).toHaveText(...)` / `.toHaveCount(...)` / `.toBeVisible()` on a " +
    "row the test has on screen — or move the negative case to a block written " +
    "`against <backend-deployable>` with `api.<aggregate>....`, where `toThrow()` runs " +
    "against a real response.",
  // `toThrow(<kind>)` in a `test e2e` body.  The matcher is TIER-SPLIT and the
  // refusal has to say why, or it reads as an arbitrary restriction: the two
  // rungs are structurally distinct in-process and indistinguishable on the
  // wire, so the same word would be a strong claim in one tier and a weak one
  // in the other.  That is the shape #2959 fixed on the ui side.
  "loom.e2e-throw-kind-invalid": (p: { kind: unknown }) =>
    `'toThrow(${p.kind})' pins WHICH domain rung rejected the call, and that is only ` +
    "observable IN-PROCESS: the generated domain layer raises a typed error carrying the " +
    "rung as a structural `kind` field, whatever the rule's message says. Over HTTP both " +
    "rungs answer 422, and their only discriminator is the RFC 7807 `detail` sentence — " +
    "which the rule's own text overwrites. Pin the wire fact here " +
    "instead — `toThrow(<status>)`, e.g. `toThrow(422)` — and move the rung assertion to " +
    `a unit \`test\` block on the aggregate, where \`toThrow(${p.kind})\` reads the real ` +
    "domain error.",
  // `toBeAbsent()` in a unit `test` body.  Absence-vs-null is a statement about
  // a SERIALIZED PAYLOAD, and the unit tier has none: the subject is an
  // aggregate struct where a declared field always exists.  Three of the five
  // backends could not observe "absent" in-process even in principle (C#
  // `int?`, Java `Integer`, an Elixir struct's `nil` default), so the matcher
  // would either degrade to a null check — a silent synonym for `toBeNull`,
  // one name meaning two strengths of claim, the #2959 defect — or emit an
  // assertion that can never pass.  Name the tier and the alternative.
  // `toBeNull()` / `toBeAbsent()` in a `test e2e` body that lowers to the
  // PLAYWRIGHT renderer.  Third tier, third reason, and the same shape F7 found
  // for `toThrow`: a ui body asserts against RENDERED TEXT, and
  // `ui-e2e-render.ts` lowers a value matcher onto
  // `(await <handle>.field("x").innerText())` \u2014 always a string.  So
  // `toBeNull()` there is an assertion that can never pass, and `toBeAbsent()`
  // is not a runtime matcher at all: the emitted spec would TypeError.  Neither
  // absence spelling is observable through rendered text \u2014 a field the page
  // did not render has no locator to read, which is a `toBeVisible` question.
  "loom.e2e-ui-absence-invalid": (p: { matcher: unknown }) =>
    `'${p.matcher}()' asserts an ABSENCE in a payload, and a ui \`test e2e\` body has no ` +
    "payload: its assertions read RENDERED TEXT off a Playwright locator, which is always " +
    'a string. Here the matcher would lower onto `(await <row>.field("...").innerText())` ' +
    `\u2014 ${p.matcher === "toBeNull" ? "a comparison that can never hold" : "a matcher the test runtime does not define, so the generated spec would fail to run"}. ` +
    'Assert what the page actually shows instead: `toHaveText("")` for an empty cell, or ' +
    "`toBeVisible()` on the field that should or should not be there. To pin the WIRE " +
    "spelling, move the assertion to a block targeting a BACKEND deployable, where a real " +
    "response body carries one.",
  "loom.e2e-principal-claim-not-carried": (p: { name: unknown }) =>
    `A 'test e2e' principal travels in the dev-stub '${RUNTIME_HEADERS.devClaims}' header, which ` +
    `carries only 'string' and 'string[]' claims (optional or not) — '${p.name}' would be ` +
    `dropped by the backend and the block would run with its dev-stub value.`,
  "loom.e2e-advance-placement": (p: { test: unknown }) =>
    `test '${p.test}': 'advance' moves a running backend's clock: write it in a 'test e2e' against one.`,
  "loom.e2e-principal-ui": (p: { test: unknown }) =>
    `'test e2e' '${p.test}' drives a ui (Playwright) and declares an 'as { … }' principal — ` +
    `the browser session signs in once per suite, so a per-block principal is not ` +
    `supported there.  Write the block against the backend's 'api', or drop the clause.`,
  "loom.e2e-unsupported-statement": (p: { name: unknown; badKind: unknown; magicId: unknown }) =>
    `e2e test '${p.name}': '${p.badKind}' is not supported in an e2e test body. ` +
    `Only expect, let, expression, and ${p.magicId}.<...> calls are allowed.`,
  "loom.e2e-unaddressable-call": (p: { magicId: unknown; method: unknown }) =>
    `\`${p.magicId}.${p.method}(…)\` is not a shape the e2e harness can address. Every call it emits is two-level — \`${p.magicId}.<aggregate>.<method>(…)\`, \`${p.magicId}.<projection>.{byKey,list}(…)\`, \`${p.magicId}.<workflow>.{run,instances,instance}(…)\` or, for an explicit \`route … -> <Context>.<Handler>\` binding, \`${p.magicId}.<context>.<handler>(…)\`.`,
  "loom.e2e-unresolved-ref": (p: { testName: unknown; name: unknown }) =>
    `e2e test '${p.testName}': '${p.name}' is not a 'let' binding or a magic receiver ('api'/'ui'). ` +
    `An e2e body drives the deployable over HTTP, so it resolves no domain names — ` +
    `an enum value belongs there as its wire string (e.g. "${p.name}"). ` +
    `Emitting it verbatim would ship an undefined identifier in the generated test.`,
  "loom.e2e-unresolved-call": (p: { testName: unknown; name: unknown }) =>
    `e2e test '${p.testName}': '${p.name}(…)' resolves to no function. ` +
    `An e2e body drives the deployable over HTTP and resolves no domain names; ` +
    `the conversions it may call (money(…), decimal(…), string(…)) are ` +
    `built in. Emitting it verbatim would ship an undefined identifier in the ` +
    `generated test.`,
  "loom.e2e-unknown-workflow": (p: { magicId: unknown; method: unknown; known: unknown }) =>
    `e2e: unknown workflow '${p.magicId}.workflows.${p.method}' on this deployable. ` +
    `Available workflows: ${p.known}.`,
  "loom.e2e-unknown-method#projection": (p: {
    magicId: unknown;
    aggregateSlug: unknown;
    method: unknown;
  }) =>
    `e2e: unknown projection read '${p.magicId}.${p.aggregateSlug}.${p.method}'. ` +
    `A folded projection exposes: byKey, list.`,
  "loom.e2e-unknown-method#aggregate-verb": (p: {
    magicId: unknown;
    aggregateSlug: unknown;
    method: unknown;
    knownVerbs: unknown;
  }) =>
    `e2e: unknown method '${p.magicId}.${p.aggregateSlug}.${p.method}'. ` +
    `Available: ${p.knownVerbs}.`,
  "loom.e2e-unknown-method#workflow": (p: {
    magicId: unknown;
    aggregateSlug: unknown;
    method: unknown;
    knownVerbs: unknown;
  }) =>
    `e2e: unknown workflow verb '${p.magicId}.${p.aggregateSlug}.${p.method}'. ` +
    `A workflow exposes: ${p.knownVerbs} — 'run(…)' posts the command, ` +
    `'instances()' lists the running instances, and 'instance(key)' reads one by ` +
    `its correlation key.`,
  "loom.e2e-unknown-aggregate": (p: {
    magicId: unknown;
    aggregateSlug: unknown;
    known: unknown;
    knownWorkflows: unknown;
    routed?: unknown;
  }) =>
    `e2e: unknown aggregate '${p.magicId}.${p.aggregateSlug}' on this deployable. ` +
    `Available aggregates: ${p.known}. ` +
    `Workflows (called as '${p.magicId}.<workflow>.run(…)' / '.instances()' / ` +
    `'.instance(key)'): ${p.knownWorkflows}.${p.routed ?? ""}`,
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/e2e-route-checks.ts
  // ----------------------------------------------------------------------
  "loom.e2e-unrouted-verb#create": (p: { magicId: unknown; slug: unknown; aggregate: unknown }) =>
    `e2e: '${p.magicId}.${p.slug}.create(…)' has no route — '${p.aggregate}' declares no create ` +
    `action, so no backend mounts 'POST /api/${p.slug}' and the generated suite would call a ` +
    `route this same compilation did not emit (405). Add 'has crud' to '${p.aggregate}', ` +
    `or give it an explicit 'create(...) { … }'.`,
  "loom.e2e-call-options#shape": (p: { slug: unknown; verb: unknown }) =>
    `e2e: 'api.${p.slug}.${p.verb}(id, body, options)' — the optional options argument (the third; the second of a 'destroy') must be ` +
    `exactly '{ ifMatch: <version> }', which sends the 'If-Match' precondition header. No other ` +
    `key and no further argument is read, so anything else would be silently dropped.`,
  "loom.e2e-call-options#workflow-shape": (p: { slug: unknown }) =>
    `e2e: 'api.${p.slug}.run(body, options)' — the optional second argument must be exactly ` +
    `'{ ifMatch: <version> }', which sends the 'If-Match' header. No other key and no third ` +
    `argument is read, so anything else would be silently dropped.`,
  "loom.e2e-call-options#if-match-scope": (p: {
    slug: unknown;
    verb: unknown;
    aggregate: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…, { ifMatch: … })' — only a write of an 'optimisticallyConcurrent' ` +
    `aggregate reads 'If-Match', and '${p.aggregate}.${p.verb}' is not one (an event-sourced ` +
    `aggregate is checked against its stream version, never the header). Drop the options argument.`,
  "loom.e2e-unrouted-verb#destroy": (p: { slug: unknown; aggregate: unknown }) =>
    `e2e: 'api.${p.slug}.destroy(…)' has no route — '${p.aggregate}' declares no canonical ` +
    `'destroy { }', so no backend mounts 'DELETE /api/${p.slug}/{id}'. Add 'has crud' to ` +
    `'${p.aggregate}', or give it an unnamed 'destroy { … }' (a NAMED destroy is a domain ` +
    `command and gets no DELETE route).`,
  "loom.e2e-unrouted-verb#history": (p: { slug: unknown; aggregate: unknown }) =>
    `e2e: 'api.${p.slug}.history(…)' has no route — '${p.aggregate}' keeps no change trail, so no ` +
    `backend mounts 'GET /api/${p.slug}/{id}/history'. Add 'is changeAudited' to the header of '${p.aggregate}'.`,
  "loom.e2e-frozen-history-list": (p: { slug: unknown; deployable: unknown; platform: unknown }) =>
    `e2e: this test reads 'api.${p.slug}.history(…)' as a page, and it will fail against deployable '${p.deployable}': its platform ${p.platform} is frozen and still answers a row's history as a list. Run it against a node deployable.`,
  "loom.e2e-unrouted-verb#find": (p: { slug: unknown; verb: unknown; aggregate: unknown }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' has no route — the find '${p.verb}' on '${p.aggregate}' is compiler-synthesized (an internal retrieval materialised behind a criterion read), and no route serves it. Write a 'queryHandler' that does the read, route it on the api ('route GET "/${p.slug}/…" -> <Context>.<Handler>'), and call 'api.<context>.<handler>(…)'.`,
  "loom.e2e-unrouted-verb#verb": (p: {
    slug: unknown;
    verb: unknown;
    aggregate: unknown;
    routed: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' resolves to no route this model emits for ` +
    `'${p.aggregate}'. Routed verbs: ${p.routed}.`,
  "loom.e2e-unrouted-verb#workflow-run": (p: { slug: unknown; workflow: unknown }) =>
    `e2e: 'api.${p.slug}.run(…)' has no route — workflow '${p.workflow}' is started by an ` +
    `EVENT, not by a command, so no backend mounts 'POST /api/workflows/${p.slug}'. It is a ` +
    `reactor the in-process dispatcher starts: drive the operation that emits its trigger ` +
    `event instead, then read the saga back with 'api.${p.slug}.instances()' / ` +
    `'.instance(key)'.`,
  "loom.e2e-unrouted-verb#workflow-unserved": (p: {
    slug: unknown;
    verb: unknown;
    workflow: unknown;
    deployable: unknown;
    route: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' calls '${p.route}', which '${p.deployable}' does not ` +
    `serve — no api it serves covers workflow '${p.workflow}' with 'has routes(of: …)' or writes ` +
    `that route. Serve one that does, or call the route the api writes as ` +
    `'api.<context>.<handler>(…)'.`,
  "loom.e2e-unrouted-verb#workflow-instance": (p: {
    slug: unknown;
    verb: unknown;
    workflow: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' has no route — workflow '${p.workflow}' declares no ` +
    `correlation field, so it persists no instance row and no backend mounts ` +
    `'GET /api/workflows/${p.slug}/instances'. Declare one id-shaped state field ` +
    `(e.g. 'orderId: Order id') to give it an instance to read.`,
  "loom.e2e-routed-handler-arity": (p: {
    slug: unknown;
    verb: unknown;
    expected: unknown;
    got: unknown;
    params: unknown;
    method: unknown;
    path: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' takes ${p.expected} argument(s) (${p.params}), got ` +
    `${p.got}. A routed handler's arguments are POSITIONAL, in declared param order — ` +
    `'route ${p.method} "${p.path}"' binds a param by NAME to the matching {token} and sends ` +
    `the rest as the query string (GET / DELETE) or the request body.`,
  "loom.e2e-routed-handler-arity#record": (p: {
    slug: unknown;
    verb: unknown;
    param: unknown;
    record: unknown;
    fields: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' takes the record '${p.record}' as '${p.param}', so ` +
    `pass it as an object literal of its fields (${p.fields}): a bare value has no field ` +
    `names to bind to the path, the query string or the body.`,
  "loom.e2e-unrouted-verb#ui-verb": (p: { slug: unknown; verb: unknown; known: unknown }) =>
    `ui e2e: 'ui.${p.slug}.${p.verb}(…)' drives no page object — the Playwright harness ` +
    `addresses the New-page create flow, the Detail-page read, and a public operation's ` +
    `detail-page action. Addressable: ${p.known}.`,
  // The PAYLOAD half of the same file.  An e2e body speaks WIRE: it sends JSON
  // and reads JSON back, so every one of these judges the request/response
  // shape the renderer will emit, never the domain spelling.
  "loom.e2e-unknown-body-key#create": (p: {
    slug: unknown;
    key: unknown;
    aggregate: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: 'api.${p.slug}.create(…)' sends '${p.key}', which is not a create field of ` +
    `'${p.aggregate}'.${didYouMean(p.suggestion)} The create body is the aggregate's create-input projection and the ` +
    `backend rejects an unknown key (422), so the call fails for the typo rather than for ` +
    `whatever the test claims to prove. Accepted keys: ${p.known}.`,
  "loom.e2e-unknown-body-key#operation": (p: {
    slug: unknown;
    verb: unknown;
    key: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(id, {…})' sends '${p.key}', which is not a parameter of ` +
    `'${p.verb}'.${didYouMean(p.suggestion)} The operation body carries exactly the declared parameters and the backend ` +
    `rejects an unknown key (422), so the call fails for the typo rather than for whatever the ` +
    `test claims to prove. Accepted keys: ${p.known}.`,
  "loom.e2e-unknown-body-key#record": (p: {
    slug: unknown;
    verb: unknown;
    key: unknown;
    record: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}({…})' sends '${p.key}', which is no field of '${p.record}'.` +
    `${didYouMean(p.suggestion)} Its fields: ${p.known}.`,
  "loom.e2e-missing-required-field#record": (p: {
    slug: unknown;
    verb: unknown;
    record: unknown;
    missing: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}({…})' omits ${p.missing}, which '${p.record}' requires: the request is refused (422) before the handler runs.`,
  "loom.e2e-unknown-body-key#workflow-run": (p: {
    slug: unknown;
    key: unknown;
    workflow: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: 'api.${p.slug}.run({…})' sends '${p.key}', which is not a parameter of workflow ` +
    `'${p.workflow}'.${didYouMean(p.suggestion)} Unlike an aggregate body this one is NOT rejected: the emitted ` +
    `'${p.workflow}Request' is a plain object schema on every backend, so an unknown key is ` +
    `DROPPED and the POST still answers 204 — the workflow never receives it, and an assertion ` +
    `resting on it passes while proving nothing. Accepted keys: ${p.known}.`,
  "loom.e2e-missing-required-field#workflow-run": (p: {
    slug: unknown;
    workflow: unknown;
    missing: unknown;
    known: unknown;
  }) =>
    `e2e: 'api.${p.slug}.run({…})' omits ${p.missing} — a required parameter of workflow ` +
    `'${p.workflow}'. The command body carries exactly the starter's declared parameters, and ` +
    `only an optional one ('p: T?') may be left out: a parameter with an '= default' is still ` +
    `required on the wire, because the default is applied in the BODY, not by the request ` +
    `schema. The backend answers 422 without it. Required keys: ${p.known}.`,
  "loom.e2e-call-arity#row": (p: { root: unknown; slug: unknown; verb: unknown }) =>
    `e2e: '${p.root}.${p.slug}.${p.verb}(…)' acts on one row and names none. Pass its id first: '${p.root}.${p.slug}.${p.verb}(id, …)'.`,
  "loom.e2e-call-arity": (p: { slug: unknown; verb: unknown; takes: unknown; got: unknown }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' takes ${p.takes} argument(s) and got ${p.got}. The ` +
    `request is built from the arguments by position, so a surplus one is never sent. Remove it, ` +
    `or put what it carries in the call's object.`,
  "loom.e2e-impossible-status#range": (p: { status: unknown }) =>
    `e2e: 'toThrow(${p.status})' can never hold — a rejected request answers an HTTP error ` +
    `status, from 400 to 599. Name the status the route answers, e.g. 'toThrow(422)'.`,
  "loom.e2e-impossible-status#malformed-id": (p: { slug: unknown; verb: unknown; id: unknown }) =>
    `e2e: 'api.${p.slug}.${p.verb}("${p.id}")' cannot answer 404 — '${p.id}' is not a UUID, so ` +
    `the request is refused as malformed (422) before any lookup. To test a missing record, pass ` +
    `a well-formed id that names none, e.g. "00000000-0000-0000-0000-000000000000".`,
  "loom.e2e-missing-required-field#operation": (p: {
    slug: unknown;
    verb: unknown;
    missing: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' omits ${p.missing} — a parameter of the operation that ` +
    `is not optional ('p: T?') must be in the body, or the backend answers 422 before the ` +
    `operation runs, and a 'toThrow(422)' passes without reaching its rules.`,
  "loom.e2e-missing-required-field": (p: {
    slug: unknown;
    aggregate: unknown;
    missing: unknown;
    known: unknown;
  }) =>
    `e2e: 'api.${p.slug}.create(…)' omits ${p.missing} — required create input on ` +
    `'${p.aggregate}'. A field is omittable only when it is optional ('f: T?'), carries an ` +
    `'= default', or is a bare 'bool'; anything else the client must supply, and the backend ` +
    `answers 422 without it. Required keys: ${p.known}.`,
  "loom.e2e-unknown-response-field#workflow-instance": (p: {
    read: unknown;
    slug: unknown;
    workflow: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: '${p.read}' reads a field the response does not carry.${didYouMean(p.suggestion)} ` +
    `The body of 'api.${p.slug}.instance(…)' is the persisted instance shape of workflow ` +
    `'${p.workflow}': its correlation field, then its state fields. The read is 'undefined' at ` +
    `run time, so an assertion over it passes or fails for the wrong reason. Readable: ${p.known}.`,
  "loom.e2e-unknown-response-field#projection": (p: {
    read: unknown;
    slug: unknown;
    projection: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: '${p.read}' reads a field the response does not carry.${didYouMean(p.suggestion)} ` +
    `The body of 'api.${p.slug}.byKey(…)' is one row of projection '${p.projection}': its key, ` +
    `then its state fields. The read is 'undefined' at run time, so an assertion over it passes ` +
    `or fails for the wrong reason. Readable: ${p.known}.`,
  "loom.e2e-unknown-query-key": (p: {
    slug: unknown;
    key: unknown;
    aggregate: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: 'api.${p.slug}.all({ ${p.key}: … })' sends the query key '${p.key}', which the ` +
    `'${p.aggregate}' list route does not read.${didYouMean(p.suggestion)} The route ignores ` +
    `it and answers the default page, so an assertion about the page the test asked for passes ` +
    `or fails for the wrong reason. Accepted keys: ${p.known}.`,
  "loom.e2e-projection-read-arity": (p: {
    slug: unknown;
    verb: unknown;
    projection: unknown;
    got: unknown;
    expected: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' passes ${p.got} argument(s), but projection ` +
    `'${p.projection}''s '${p.verb}' read takes ${p.expected}: 'byKey(key)' reads one row by its ` +
    `key and 'list(…)' passes the projection's declared parameters, in declared order, as the ` +
    `query string. Pass exactly ` +
    `${p.expected}.`,
  "loom.e2e-body-type-mismatch": (p: {
    slug: unknown;
    verb: unknown;
    key: unknown;
    declared: unknown;
    got: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' sends ${p.got} for '${p.key}', declared '${p.declared}'. ` +
    `An e2e body carries WIRE values, so the literal has to be the JSON form of the declared ` +
    `type — the backend's request schema rejects anything else (422).`,
  "loom.e2e-body-type-mismatch#money": (p: {
    slug: unknown;
    verb: unknown;
    key: unknown;
    got: unknown;
    digits: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' sends ${p.got} for '${p.key}', declared 'money'. ` +
    `A money crosses the wire as its fixed-scale STRING and no backend accepts a JSON number ` +
    `for it — write "${p.digits}" or money("${p.digits}").`,
  "loom.e2e-body-type-mismatch#enum": (p: {
    slug: unknown;
    verb: unknown;
    key: unknown;
    declared: unknown;
    got: unknown;
    members: unknown;
  }) =>
    `e2e: 'api.${p.slug}.${p.verb}(…)' sends ${p.got} for '${p.key}', declared '${p.declared}'. ` +
    `An enum crosses the wire as the member name spelled EXACTLY, as a string. ` +
    `Members of '${p.declared}': ${p.members}.`,
  "loom.e2e-unknown-response-field": (p: {
    read: unknown;
    slug: unknown;
    verb: unknown;
    aggregate: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: '${p.read}' reads a field the response does not carry.${didYouMean(p.suggestion)} ` +
    `The body of 'api.${p.slug}.${p.verb}(…)' is the api-read wire shape of '${p.aggregate}'. ` +
    `The read is 'undefined' at run time, so an assertion over it passes or fails for the wrong ` +
    `reason. Readable: ${p.known}.`,
  "loom.e2e-unknown-response-field#create": (p: {
    read: unknown;
    handle: unknown;
    field: unknown;
    slug: unknown;
    aggregate: unknown;
  }) =>
    `e2e: '${p.read}' reads a field the response does not carry — the body of ` +
    `'api.${p.slug}.create(…)' is the id envelope '{ id }' on every backend, not the ` +
    `'${p.aggregate}' row. The read is 'undefined' at run time, so an assertion over it passes ` +
    `or fails for the wrong reason. Read the row back instead — ` +
    `'api.${p.slug}.getById(${p.handle})', then '.${p.field}' on that — or read only ` +
    `'${p.handle}.id'.`,
} satisfies Record<string, MessageEntry>;
