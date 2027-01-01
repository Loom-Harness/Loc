// The `e2e` family of the diagnostic-message catalog: `test e2e` blocks — the calls
// they make, the bodies they send and what they read back.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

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
    `\`against <backend-deployable>\` that calls an api (\`SalesApi.createOrder(…)\`), where \`toThrow(${p.status})\` ` +
    "pins a real response status.",
  "loom.e2e-ui-throw-invalid#bare":
    "'toThrow()' cannot run in a 'test e2e' block that targets a frontend: the generated " +
    "page object's `submit()` awaits the detail page's testid, which an invalid form never " +
    "renders, so the assertion settles only when a Playwright timeout fires — it can never " +
    "pass for the reason it was written. Assert the DOM state instead — " +
    "`expect(<row>.<field>).toHaveText(...)` / `.toHaveCount(...)` / `.toBeVisible()` on a " +
    "row the test has on screen — or move the negative case to a block written " +
    "`against <backend-deployable>` that calls an api (`SalesApi.createOrder(…)`), where `toThrow()` runs " +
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
  "loom.e2e-principal-without-auth": (p: { test: unknown; system: unknown }) =>
    `'test e2e' '${p.test}' runs as a named caller (\`as { … }\`), but system '${p.system}' has no ` +
    `\`auth\` block, so its backends sign nobody in and would answer every caller alike.  Add ` +
    `\`auth { provider: keycloak }\`, or drop the clause.`,
  "loom.e2e-advance-placement": (p: { test: unknown }) =>
    `test '${p.test}': 'advance' moves a running backend's clock: write it in a 'test e2e' against one.`,
  "loom.e2e-principal-member": (p: { missing: unknown; aggregate: unknown }) =>
    `\`as { role: … }\` gives the test's person an active '${p.aggregate}' row with that role, so the clause ` +
    `also names the person and the tenant.  Add: ${p.missing}.`,
  "loom.e2e-principal-member#hosted": (p: { deployable: unknown; aggregate: unknown }) =>
    `\`as { role: … }\` gives the test's person an active '${p.aggregate}' row, and deployable ` +
    `'${p.deployable}', which runs this \`test\`, does not host the context of '${p.aggregate}'.  Host it ` +
    `there, or write a \`test e2e\`.`,
  "loom.e2e-principal-member#field": (p: { field: unknown; aggregate: unknown }) =>
    `\`as { role: … }\` gives the test's person an active '${p.aggregate}' row, and a test row has no value for ` +
    `'${p.aggregate}.${p.field}', which is required and has no default.  Give '${p.field}' a default, or declare ` +
    `the member in a \`seed default raw\` block and drop \`role\` from the clause.`,
  "loom.e2e-principal-ui": (p: { test: unknown }) =>
    `'test e2e' '${p.test}' drives a ui (Playwright) and declares an 'as { … }' principal — ` +
    `the browser session signs in once per suite, so a per-block principal is not ` +
    `supported there.  Write the block against the backend, or drop the clause.`,
  "loom.e2e-unsupported-statement": (p: { name: unknown; badKind: unknown }) =>
    `e2e test '${p.name}': '${p.badKind}' is not supported in an e2e test body. ` +
    `Only expect, let, and calls on an api (or on 'ui') are allowed.`,
  "loom.e2e-unaddressable-call": (p: { method: unknown }) =>
    `\`ui.${p.method}(…)\` is not a call the page objects have. Write \`ui.<aggregate>.<method>(…)\` or \`ui.workflows.<workflow>(…)\`.`,
  "loom.e2e-unresolved-ref": (p: { testName: unknown; name: unknown }) =>
    `e2e test '${p.testName}': '${p.name}' is not a 'let' binding, an api of the system, or 'ui'. ` +
    `An e2e body drives the deployable from outside, so it resolves no domain names. ` +
    `Emitting it verbatim would ship an undefined identifier in the generated test.`,
  "loom.e2e-unresolved-call": (p: { testName: unknown; name: unknown }) =>
    `e2e test '${p.testName}': '${p.name}(…)' resolves to no function. ` +
    `An e2e body drives the deployable over HTTP and resolves no domain names; ` +
    `the conversions it may call (money(…), decimal(…), string(…)) are ` +
    `built in. Emitting it verbatim would ship an undefined identifier in the ` +
    `generated test.`,
  "loom.e2e-unresolved-call#settle": (p: { testName: unknown }) =>
    `e2e test '${p.testName}': 'settle()' resolves to no function. Waiting for the listeners is ` +
    `the bare statement 'settle'.`,
  "loom.e2e-unknown-workflow": (p: { method: unknown; known: unknown }) =>
    `e2e: unknown workflow 'ui.workflows.${p.method}' on this deployable. ` +
    `Available workflows: ${p.known}.`,
  "loom.e2e-unknown-aggregate": (p: { slug: unknown; known: unknown }) =>
    `e2e: unknown aggregate 'ui.${p.slug}' on this deployable. Available aggregates: ${p.known}.`,
  "loom.e2e-unrouted-verb#create": (p: { slug: unknown; aggregate: unknown }) =>
    `ui e2e: 'ui.${p.slug}.create(…)' drives no page — '${p.aggregate}' declares no create action, ` +
    `so it has no New page. Add 'has crud' to '${p.aggregate}', or give it an explicit ` +
    `'create(...) { … }'.`,
  "loom.e2e-unrouted-verb#ui-verb": (p: { slug: unknown; verb: unknown; known: unknown }) =>
    `ui e2e: 'ui.${p.slug}.${p.verb}(…)' drives no page object — the Playwright harness ` +
    `addresses the New-page create flow, the Detail-page read, and a public operation's ` +
    `detail-page action. Addressable: ${p.known}.`,
  "loom.e2e-unrouted-verb#internal": (p: { slug: unknown; verb: unknown; internal: unknown }) =>
    `ui e2e: 'ui.${p.slug}.${p.verb}(…)' names '${p.internal}', an internal operation: workflows, ` +
    `listeners and handlers call it, and no page offers it. Test it through the call that runs it.`,
  "loom.e2e-call-arity#row": (p: { slug: unknown; verb: unknown }) =>
    `e2e: 'ui.${p.slug}.${p.verb}(…)' acts on one row and names none. Pass its id first: 'ui.${p.slug}.${p.verb}(id, …)'.`,
  "loom.e2e-ui-read-unbound": (p: {
    /** The aggregate in `ui.<slug>`. */
    slug: string;
    call: string;
    member: string;
    /** The call answers a row's page, and not only the end of a write. */
    opens: boolean;
  }) =>
    p.opens
      ? `e2e: '${p.member}' is read straight off '${p.call}(…)', which the test has to wait for. ` +
        `Bind the row first: \`let row = ${p.call}(…)\`, then read \`row.${p.member}\`.`
      : `e2e: '${p.member}' is read straight off '${p.call}(…)', which answers no row. Write the call on ` +
        `its own line, then bind the row: \`let row = ui.${p.slug}.getById(…)\`, and read \`row.${p.member}\`.`,
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/e2e-call-checks.ts
  // ----------------------------------------------------------------------
  "loom.e2e-old-call": (p: { call: unknown; operations: unknown; deployable: unknown }) =>
    p.operations === ""
      ? `e2e: '${p.call}(…)' is no call: a test calls an operation of an api by name ` +
        `('SalesApi.createOrder(code: "A-1")'), and '${p.deployable}' serves no api. ` +
        `Declare one and name it in the deployable's 'serves:'.`
      : `e2e: '${p.call}(…)' is no call: a test calls an operation of an api by name, its ` +
        `arguments named ('SalesApi.createOrder(code: "A-1")'). ` +
        `'${p.deployable}' answers ${p.operations}.`,
  "loom.e2e-api-unserved": (p: {
    call: unknown;
    api: unknown;
    deployable: unknown;
    served: unknown;
  }) =>
    `e2e: '${p.call}(…)' calls '${p.api}', which '${p.deployable}' does not serve (it serves ${p.served}). ` +
    `Add it to the deployable's 'serves:', or run the test against a deployable that serves it.`,
  "loom.e2e-api-unserved#ui": (p: { call: unknown; deployable: unknown }) =>
    `e2e: '${p.call}(…)' calls an api in a test against '${p.deployable}', which renders a ui. ` +
    `The block runs in a browser, through the pages ('ui.<aggregate>.<method>(…)'): write the api ` +
    `calls in a test against the backend.`,
  "loom.e2e-unknown-operation": (p: {
    call: unknown;
    api: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: '${p.call}(…)' names no operation of '${p.api}'.${didYouMean(p.suggestion)} An operation is a ` +
    `route the api writes, named by the handler it reaches. '${p.api}' answers: ${p.known}.`,
  "loom.e2e-unknown-operation#internal": (p: { call: unknown; internal: unknown }) =>
    `e2e: '${p.call}(…)' names '${p.internal}', an internal operation: workflows, listeners and ` +
    `handlers call it, and no api serves it. Test it through the call that runs it.`,
  "loom.e2e-call-argument#positional": (p: { call: unknown; params: unknown }) =>
    `e2e: '${p.call}(…)' passes an argument with no name. Every argument names the value it ` +
    `sends ('id: o.id'). The operation takes: ${p.params}.`,
  "loom.e2e-call-argument#repeated": (p: { call: unknown; arg: unknown }) =>
    `e2e: '${p.call}(…)' passes '${p.arg}' twice. Remove one.`,
  "loom.e2e-call-argument#unknown": (p: {
    call: unknown;
    arg: unknown;
    params: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: '${p.call}(…)' passes '${p.arg}', which the operation does not take.${didYouMean(p.suggestion)} ` +
    `The request would be refused or the value dropped, so the test would pass or fail for the ` +
    `typo. It takes: ${p.params}.`,
  "loom.e2e-call-argument#missing": (p: { call: unknown; missing: unknown }) =>
    `e2e: '${p.call}(…)' leaves out ${p.missing}, which the operation requires. The request is ` +
    `refused (422) before the operation runs, so a 'toThrow(422)' would pass without reaching ` +
    `its rules.`,
  "loom.e2e-call-argument#if-match": (p: { call: unknown }) =>
    `e2e: '${p.call}(…)' passes 'ifMatch', but its route reads no 'If-Match' header. Only a write ` +
    `of one row of an 'optimisticallyConcurrent' aggregate does (an event-sourced one checks its ` +
    `stream version instead). Drop the argument.`,
  "loom.e2e-impossible-status#range": (p: { status: unknown }) =>
    `e2e: 'toThrow(${p.status})' can never hold — a rejected request answers an HTTP error ` +
    `status, from 400 to 599. Name the status the route answers, e.g. 'toThrow(422)'.`,
  "loom.e2e-impossible-status#malformed-id": (p: { call: unknown; arg: unknown; id: unknown }) =>
    `e2e: '${p.call}(${p.arg}: "${p.id}")' cannot answer 404 — '${p.id}' is not a UUID, so ` +
    `the request is refused as malformed (422) before any lookup. To test a missing record, pass ` +
    `a well-formed id that names none, e.g. "00000000-0000-0000-0000-000000000000".`,
  "loom.e2e-body-type-mismatch": (p: {
    call: unknown;
    key: unknown;
    declared: unknown;
    got: unknown;
  }) =>
    `e2e: '${p.call}(…)' sends ${p.got} for '${p.key}', declared '${p.declared}'. ` +
    `A test sends JSON, so the literal has to be the JSON form of the declared type — the ` +
    `backend refuses anything else (422).`,
  "loom.e2e-body-type-mismatch#composite": (p: {
    call: unknown;
    key: unknown;
    declared: unknown;
    got: unknown;
  }) =>
    `e2e: '${p.call}(…)' sends ${p.got} for '${p.key}', declared '${p.declared}'. ` +
    `Write one value: '${p.key}: …'.`,
  "loom.e2e-body-type-mismatch#record": (p: {
    call: unknown;
    key: unknown;
    declared: unknown;
    name: unknown;
  }) =>
    `e2e: '${p.call}(…)' sends the whole answer '${p.name}' for '${p.key}', declared '${p.declared}'. ` +
    `Send its id: '${p.name}.id'.`,
  "loom.e2e-body-type-mismatch#money": (p: {
    call: unknown;
    key: unknown;
    declared: unknown;
    got: unknown;
    digits: unknown;
  }) =>
    `e2e: '${p.call}(…)' sends ${p.got} for '${p.key}', declared '${p.declared}'. ` +
    `A ${p.declared} crosses the wire as its fixed-scale STRING and no backend accepts a JSON number ` +
    `for it — write "${p.digits}" or money("${p.digits}").`,
  "loom.e2e-body-type-mismatch#enum-text": (p: {
    call: unknown;
    key: unknown;
    declared: unknown;
    value: unknown;
  }) =>
    `e2e: '${p.call}(…)' sends a string for '${p.key}', declared '${p.declared}'. ` +
    `Write the enum value by name: '${p.value}'.`,
  "loom.e2e-body-type-mismatch#enum": (p: {
    call: unknown;
    key: unknown;
    declared: unknown;
    got: unknown;
    members: unknown;
  }) =>
    `e2e: '${p.call}(…)' sends ${p.got} for '${p.key}', declared '${p.declared}'. ` +
    `Values of '${p.declared}': ${p.members}.`,
  "loom.e2e-unknown-response-field": (p: {
    read: unknown;
    operation: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `e2e: '${p.read}' reads a field the answer of '${p.operation}' does not carry.${didYouMean(p.suggestion)} ` +
    `The read is 'undefined' at run time, so an assertion over it passes or fails for the wrong ` +
    `reason. Readable: ${p.known}.`,
  "loom.e2e-unknown-response-field#id": (p: {
    read: unknown;
    handle: unknown;
    operation: unknown;
  }) =>
    `e2e: '${p.read}' reads a field the answer does not carry — '${p.operation}' answers the id ` +
    `alone ('{ id }'), not the row. The read is 'undefined' at run time, so an assertion over it ` +
    `passes or fails for the wrong reason. Read the row back by its id, or read only ` +
    `'${p.handle}.id'.`,
} satisfies Record<string, MessageEntry>;
