// The `auth` family of the diagnostic-message catalog: auth, authorization policies, permissions, `requires` gates, field masks and auditing.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import { OIDC_ENV_DEFAULTS } from "../../util/auth-providers.js";
import { type MessageEntry, misfitBranch } from "./_shared.js";

/** A `read` / `write X requires …` gate rule, for its messages. */
type GateRule = { name: unknown; verb: unknown; aggregate: unknown };
type AnonymousRead = { site: unknown; routes: unknown };

/** The code first-segments this family owns. */
export const segments = [
  "policy",
  "auth",
  "requires",
  "user",
  "current",
  "currentuser",
  "audit",
  "audited",
  "guard",
  "default",
  "field",
  "with",
] as const;

type BrokerMask = {
  event: unknown;
  field: unknown;
  /** The modifier that hides it, as a reader sees it. */
  hidden: unknown;
  channel: unknown;
  storage: unknown;
};

export const messages = {
  // src/language/validators/auth.ts
  "loom.auth-without-user":
    "auth block requires a `user { … }` block to define the identity shape.",
  "loom.auth-unknown-provider": (p: { provider: unknown; knownProviders: unknown }) =>
    `unknown auth provider '${p.provider}'.  Known providers: ${p.knownProviders} (or omit \`provider:\` and supply a raw \`oidc { issuer }\`).`,
  "loom.auth-provider-unsupported#google":
    "`provider: google` cannot sign a caller in: a Google access token is opaque, so a server has no signature or audience to check on it. Name a provider that issues signed access tokens; one such as Keycloak can offer Google as a login of its own.",
  "loom.auth-provider-unsupported#cognito":
    "`provider: cognito` cannot sign a caller in yet: an AWS Cognito access token carries no `aud` claim, and a server accepts only a token that names its audience there. Name a provider that puts the audience in its access tokens; one such as Keycloak can offer Cognito as a login of its own.",
  "loom.auth-missing-issuer":
    "`auth` names no `provider:` and no issuer. Write `auth { provider: keycloak }`, which reads the issuer, client and audience from OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_AUDIENCE, or add `issuer:` to the `oidc { … }` block.",
  "loom.auth-missing-client-id":
    "`auth` names no `provider:` and no client. Write `provider: keycloak`, which reads the client from OIDC_CLIENT_ID, or add `clientId:` to the `oidc { … }` block.",
  "loom.auth-unknown-claim-field": (p: { field: unknown }) =>
    `claim mapping targets unknown user field '${p.field}'.`,

  // src/language/validators/deployable.ts
  "loom.auth-ui-target-open": (p: { name: unknown; targetName: unknown }) =>
    `Frontend deployable '${p.name}' declares 'auth: ui' but its target '${p.targetName}' is not 'auth: required'; the guard has no session endpoint to probe.`,
  "loom.auth-ui-missing": (p: { name: unknown; targetName: unknown }) =>
    `Frontend deployable '${p.name}' has no 'auth: ui', but its target '${p.targetName}' is 'auth: required': the app renders no sign-in, so every call that needs a user answers 401. Add 'auth: ui' to '${p.name}'.`,
  "loom.auth-ui-misplaced": (p: { name: unknown }) =>
    `Deployable '${p.name}' declares 'auth: ui', which is only valid on a frontend deployable; backends use 'auth: required'.`,

  // src/language/validators/i18n-strings.ts
  "loom.user-visible-concat": (p: { type: unknown }) =>
    `String concatenation in a user-visible '${p.type}' slot won't translate to languages with different word order, plural rules, or formatting. ` +
    'Use a backtick template interpolation — e.g. `Order {order.id}` rather than "Order " + order.id.',

  // ----------------------------------------------------------------------
  // src/language/validators/policy-fn.ts
  // ----------------------------------------------------------------------
  "loom.policy-fn-return-type": (p: { name: unknown }) =>
    `policy function '${p.name}' must return 'bool' — an authorization predicate is a boolean point gate.`,
  "loom.policy-fn-cycle": (p: { name: unknown }) =>
    `policy function '${p.name}' is part of a reference cycle. A policy function may not (transitively) reference itself.`,
  // A policy-function call from a context other than its declaring one (eval
  // item 39, ruling D9).  Policies are context-local; sharing one across
  // contexts is a separate mission.
  "loom.policy-out-of-scope": (p: { name: unknown; declaredIn: unknown; usedIn: unknown }) =>
    `policy '${p.name}' is declared in context '${p.declaredIn}'; policies are context-local — ` +
    `redeclare it in '${p.usedIn}' to call it there.`,
  // The same rule reached through a top-level function: its body is inlined at
  // each call site, so a policy it names must be declared in the CALLING context.
  "loom.policy-out-of-scope#via-function": (p: {
    fn: unknown;
    name: unknown;
    declaredIn: unknown;
    usedIn: unknown;
  }) =>
    `function '${p.fn}' calls policy '${p.name}', which is declared in context '${p.declaredIn}'; ` +
    `policies are context-local and a top-level function is inlined where it is called — ` +
    `redeclare '${p.name}' in '${p.usedIn}' to call '${p.fn}' there.`,
  "loom.policy-fn-arity": (p: {
    argc: unknown;
    name: unknown;
    want: unknown;
    want2: unknown;
    got: unknown;
    got2: unknown;
  }) =>
    p.argc
      ? `policy function '${p.name}' expects ${p.want} argument${p.want2}; reference it as '${p.name}(…)'.`
      : `policy function '${p.name}' expects ${p.want} argument${p.want2}, but ${p.got} ${p.got2} supplied.`,

  // --- the M-T9.56 drain of `statements.ts` -------------------------------
  // The three "modifier on a PRIVATE operation" warnings.  They stay three
  // codes because each names a different thing the private operation loses;
  // the shared half ("no HTTP entry point") is the reason, not the rule.
  "loom.requires-private-operation": (p: { name: unknown }) =>
    `'requires' has no effect on private operation '${p.name}' — it has no HTTP entry point, so no authorization gate is emitted.`,
  // ONE code for the `requires` gate at all five sites that used to word it
  // separately — the operation gate (`statements.ts`), the in-body `requires`
  // statement (`statements.ts` and the workflow/handler twin in `types.ts`),
  // the read-path find/projection gate (`repository.ts`) and the member gate
  // (`structural.ts`).  It is literally the same rule; five uncoded copies of
  // one sentence is exactly what the catalog exists to end.
  "loom.requires-not-bool": (p: { branch?: unknown; actual: unknown }) =>
    `'requires' must be of type 'bool', got '${p.actual}'.${misfitBranch(p.branch)}`,
  // src/language/validators/requires-placement.ts
  "loom.requires-in-body": (p: { decl: unknown; gate: unknown }) =>
    `'requires ${p.gate}' is a gate, and a gate is written in the declaration header: ` +
    `${p.decl}(…) requires ${p.gate} { … }. It runs before the load, before 'when' and before the body, ` +
    `which is the order the header reads in. In a handler or workflow body a 'requires' is legal after a ` +
    `binding ('let', 'if let', 'for'), where it gates on what the body loaded.`,

  // ----------------------------------------------------------------------
  // src/language/validators/structural.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `structural.ts` -------------------------------
  // The aggregate-shape rules the wording catalog never saw: an inert
  // `audited`, the two duplicate-member rules, and the three containment
  // rules.
  // --- the M-T9.56 drain of `match.ts` ------------------------------------
  "loom.field-default-not-constant": (p: { owner: unknown; name: unknown; found: unknown }) =>
    `default for '${p.owner}.${p.name}' reads ${p.found}, but a field default is evaluated where no instance exists yet — ` +
    `notably the create-request wire schema, which every client sees. ` +
    `Write it as 'derived ${p.name}: … = …' if it is computed from other fields, or give the field an instance-independent default.`,
  "loom.currentuser-not-in-request-scope#anonymous-route": (p: AnonymousRead) =>
    `${p.site} reads \`currentUser\` and runs on ${p.routes}, answered without sign-in (\`requires true\`): no caller is identified there, signed in or not, so the read fails.  Gate the route on the caller (\`requires currentUser.…\`), or stop reading \`currentUser\` there.`,
  "loom.currentuser-not-in-request-scope": (p: { location: unknown }) =>
    `currentUser is only available in per-request handlers (operations, workflows, handlers). ` +
    `Found in ${p.location}; remove the reference or move the logic into a per-request body.`,
  "loom.currentuser-not-in-request-scope#function": (p: { name: unknown }) =>
    `function '${p.name}' reads currentUser, but a function computes from its parameters only. ` +
    `For a gate, declare a named policy: \`policy ${p.name}(…): bool = …\` in the context. ` +
    `Otherwise pass the value in as a parameter.`,

  // ----------------------------------------------------------------------
  // src/language/validators/types.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `types.ts` ------------------------------------

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/query-checks.ts
  // ----------------------------------------------------------------------
  "loom.policy-read-gate-not-current-user": (p: GateRule & { offending: unknown }) =>
    `policy in context '${p.name}': \`${p.verb} ${p.aggregate} requires …\` decides on the caller ` +
    `before any row is read, so it may only reference \`currentUser\` (and constants) — ` +
    `\`${p.offending}\` is not available here. Scope which rows are reached with a capability ` +
    `\`filter\`, a criterion or a row rule; use the ${p.verb} gate to allow / deny the caller.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/ui-framework-checks.ts — the two LiveView
  // component-HOISTING collisions (§18 emitter sentinels).  Both used to be a
  // bare `throw new Error` in `liveview-emit.ts`, raised mid-generate on a
  // `.ddd` that had just validated `0 error(s), 0 warning(s)`.
  // ----------------------------------------------------------------------
  "loom.current-user-needs-auth-ui": (p: { what: unknown; uiName: unknown; dName: unknown }) =>
    `${p.what} on ui '${p.uiName}' reads 'currentUser', but deployable '${p.dName}' binds no verified session user, so the read emits a dangling reference (react 'undefined.<claim>', invalid Dart on flutter, an unbound match on feliz). Add the auth guard: 'auth: ui' on a frontend deployable, or 'auth: required' on a fullstack deployable that mounts the ui itself.`,
  "loom.auth-ui-unsupported-framework": (p: {
    name: unknown;
    uiFramework: unknown;
    frameworks: unknown;
  }) =>
    `Deployable '${p.name}': 'auth: ui' is currently only supported on ${p.frameworks} frontends; framework '${p.uiFramework}' isn't supported yet.`,
  "loom.default-deny-ungated#denybydefault-is-reachable": (p: { name: unknown; opName: unknown }) =>
    `denyByDefault: '${p.name}.${p.opName}' is reachable on an 'auth: required' deployable but declares no \`requires\` gate. Add a \`requires <expr>\` (use \`requires true\` to allow anonymous access).`,
  // Same rule on a `create` / `destroy`: the message spells the header form, since
  // the parameter list may be empty and the name absent.
  "loom.default-deny-ungated#denybydefault-lifecycle-is-reachable": (p: {
    name: unknown;
    opName: unknown;
    label: unknown;
  }) =>
    `denyByDefault: '${p.name}.${p.opName}' is reachable on an 'auth: required' deployable but declares no \`requires\` gate. Write it in the header, after the parameters: \`${p.label}(...) requires <expr> { ... }\` (use \`requires true\` to allow anonymous access).`,
  // Same rule, but the member came from a MACRO — so there is no declaration
  // header in the `.ddd` to add a `requires` to, and naming the member alone
  // sends the author looking for a line that does not exist.  Name the macro
  // call they DO own, and the parameter that carries the gate.
  "loom.default-deny-ungated#denybydefault-is-reachable-macro": (p: {
    name: unknown;
    opName: unknown;
    macroName: unknown;
  }) =>
    `denyByDefault: '${p.name}.${p.opName}' is reachable on an 'auth: required' deployable but declares no \`requires\` gate. Its body comes from \`has ${p.macroName}(...)\`, so there is no member here to add one to — name the gate as a \`policy\` and hand it to the macro (\`has ${p.macroName}(requires: <Policy>)\`), or drop \`has ${p.macroName}\` and hand-write the member with its own \`requires\`.`,
  "loom.default-deny-ungated#denybydefault-is-reachable-macro-no-gate-arg": (p: {
    name: unknown;
    opName: unknown;
    macroName: unknown;
  }) =>
    `denyByDefault: '${p.name}.${p.opName}' is reachable on an 'auth: required' deployable but declares no \`requires\` gate. Its body comes from \`${p.macroName}\`, which takes no gate argument. Declare '${p.name}.${p.opName}' yourself with its own \`requires\`: the declared member replaces the generated one.`,
  "loom.default-deny-ungated#denybydefault-workflow": (p: { label: unknown }) =>
    `denyByDefault: workflow '${p.label}' is reachable on an 'auth: required' deployable but declares no \`requires\` gate. Add a \`requires <expr>\` (use \`requires true\` to allow anonymous access).`,
  "loom.default-deny-ungated#denybydefault-find-is-reachable": (p: {
    name: unknown;
    findName: unknown;
    aggregate: unknown;
  }) =>
    `denyByDefault: find '${p.name}.${p.findName}' is reachable on an 'auth: required' deployable but '${p.aggregate}' has no read gate. Add \`policy { read ${p.aggregate} requires <expr> }\` to its context — it gates every read of '${p.aggregate}' (use \`requires true\` to allow anonymous access).`,
  // The SYNTHESISED by-id read under denyByDefault: REFUSED AT RUNTIME (403)
  // unless the aggregate has a `policy { read X requires <expr> }` gate.  An
  // error for an author's aggregate, a warning for a built-in's.
  "loom.default-deny-by-id-ungated": (p: { name: unknown; path: unknown }) =>
    `denyByDefault: the by-id read '${p.path}' on aggregate '${p.name}' has no read gate, ` +
    `so it would be REFUSED AT RUNTIME (403) for every caller. To serve it, add ` +
    `\`policy { read ${p.name} requires <expr> }\` to its context — it gates every read of ` +
    `'${p.name}' (\`requires true\` makes it public, \`requires false\` keeps it closed), ` +
    `or set \`enforcement: opt\`.`,
  // The aggregate LIST read under denyByDefault: the same tier as the by-id
  // read above.
  "loom.default-deny-list-ungated": (p: { name: unknown; path: unknown }) =>
    `denyByDefault: the list read 'GET ${p.path}' on aggregate '${p.name}' has no read ` +
    `gate, so it would be REFUSED AT RUNTIME (403) for every caller. To serve it, add ` +
    `\`policy { read ${p.name} requires <expr> }\` to its context — it gates every read of ` +
    `'${p.name}' (\`requires true\` makes it public, \`requires false\` keeps it closed), ` +
    `or set \`enforcement: opt\`.`,
  // An event-sourced `create` under denyByDefault.  A WARNING with its own code,
  // for RECOURSE (the reason the by-id read was a warning until M-T3.19 gave it
  // a surface): the author cannot gate this one — a body `requires` here is refused outright by
  // `loom.target-unsupported#lifecycle-guard-event-sourced`, so demanding one would be an
  // unsatisfiable error.  See the long-form reason at the call site in
  // `default-deny-checks.ts`.
  "loom.default-deny-es-create-ungateable": (p: {
    name: unknown;
    opName: unknown;
    path: unknown;
  }) =>
    `denyByDefault: '${p.name}.${p.opName}' serves \`POST ${p.path}\` to ANY authenticated caller, and it cannot be gated where it is declared: '${p.name}' is \`persistedAs: eventLog\`, and a \`requires\` in an event-sourced \`create\` body is refused (\`loom.target-unsupported#lifecycle-guard-event-sourced\`) because that body renders into the domain \`_init\`, which has no principal in scope. This is a WARNING rather than an error precisely because there is no \`requires\` you could add — erroring would make every event-sourced aggregate with a creation endpoint unbuildable under \`denyByDefault\`. The model has no gate for this route: keep the deployable that serves it off the public network, or drop \`persistedAs: eventLog\` (and the \`apply\` blocks) and gate the \`create\` in its header.`,
  "loom.default-deny-ungated#denybydefault-projection": (p: { name: unknown }) =>
    `denyByDefault: projection '${p.name}' is served as a read endpoint on an 'auth: required' deployable but declares no \`requires\` gate. Add a \`requires <expr>\` after its declaration header (use \`requires true\` to allow anonymous access).`,
  // Same rule, but the projection came from a MACRO (`dashboard`),
  // which copies the source aggregate's policy read gate onto it — so the
  // missing gate is that policy rule, and the fix is to write it.
  "loom.default-deny-ungated#denybydefault-projection-macro": (p: {
    name: unknown;
    macroName: unknown;
    source: unknown;
  }) =>
    `denyByDefault: projection '${p.name}' (from \`has ${p.macroName}\`) is served as a read endpoint on an 'auth: required' deployable but has no read gate — it summarises '${p.source}', which declares no \`policy { read ${p.source} requires <expr> }\` rule. Add that rule to the context: \`${p.macroName}\` copies it onto the projection, and it gates every other read of '${p.source}' too (use \`requires true\` to allow anonymous access).`,
  "loom.default-deny-ungated#denybydefault-workflow-instances": (p: { name: unknown }) =>
    `denyByDefault: workflow '${p.name}' serves its instance reads (\`/workflows/${String(p.name).toLowerCase()}/instances\`) on an 'auth: required' deployable but declares no \`requires\` gate. Add a \`requires <expr>\` to the workflow header (use \`requires true\` to allow anonymous access) — it gates the READS; the command entries keep their own body gates.`,
  "loom.default-deny-ungated#denybydefault-handler": (p: {
    kind: unknown;
    ctx: unknown;
    handler: unknown;
    method: unknown;
    path: unknown;
  }) =>
    `denyByDefault: ${p.kind} '${p.ctx}.${p.handler}' is bound to \`route ${p.method} "${p.path}"\` on an 'auth: required' deployable but declares no \`requires\` gate. Add a \`requires <expr>\` to its header (use \`requires true\` to allow anonymous access).`,
  "loom.default-deny-ungated#denybydefault-handler-extern": (p: {
    kind: unknown;
    ctx: unknown;
    handler: unknown;
    method: unknown;
    path: unknown;
  }) =>
    `denyByDefault: extern ${p.kind} '${p.ctx}.${p.handler}' is bound to \`route ${p.method} "${p.path}"\` on an 'auth: required' deployable but declares no \`requires\` gate. Add it to the header, \`extern requires <expr>;\` (use \`requires true\` to allow anonymous access); the generated wrapper checks it before your implementation runs.`,
  // `AuditEntry` is the record a history read answers; it stands only where a
  // query handler returns that read.
  "loom.audit-store-persistence-unsupported": (p: {
    deployable: unknown;
    persistence: unknown;
    name: unknown;
    first: unknown;
    second: unknown;
    table: unknown;
  }) =>
    `deployable '${p.deployable}': contexts '${p.first}' and '${p.second}' each keep the built-in ` +
    `'${p.name}' in a table '${p.table}' of their own schema, but 'persistence: ${p.persistence}' ` +
    `names tables without it, so one context would read and write the other's rows. Use ` +
    `'${p.name}' in only one of them, host the contexts on separate deployables, or use the ` +
    `platform's default persistence.`,
  "loom.audit-entry-position": (p: { position: unknown; positions: unknown }) =>
    `\`AuditEntry\` is written as ${p.position}, but it is the record a history read answers (\`<Aggregate>.history(id)\`), so it stands only as ${p.positions}.  Return the read from a queryHandler declared \`: AuditEntry paged\`.`,
  "loom.audit-entry-position#unaudited": (p: { handler: unknown; context: unknown }) =>
    `queryHandler '${p.handler}' returns \`AuditEntry\` rows, but no aggregate in context '${p.context}' keeps a trail, so there is no history to return.  Declare the aggregate \`is changeAudited\`, and return \`<Aggregate>.history(id)\`.`,
  "loom.audit-entry-position#list": () =>
    "A history read answers a list, so a queryHandler that returns it is declared `: AuditEntry paged` (or `: AuditEntry[]` for a frozen target) — not a single `AuditEntry`, an optional or another carrier.",
  "loom.audit-actor-compared": (p: { where: unknown }) =>
    `'${p.where}' compares the \`actor\` of an \`AuditEntry\`.  A read shows another tenant's actor as an opaque id, but this runs over the stored copy, so it would tell whether a guessed identity is right.  Test it only for absence (\`actor == null\`), and narrow the trail on \`kind\`, \`targetType\`, \`targetId\`, \`action\` or \`at\`.`,
  "loom.audit-history-closed": (p: { context: unknown; aggregates: unknown }) =>
    `context '${p.context}' records every change of ${p.aggregates}, but no line says who may read the trail, so each history read and each read of the audit store answers 403 to everyone.  Add \`policy { read AuditEntry requires <condition on currentUser> }\` to the context, or \`read AuditEntry requires false\` to keep the trail closed.`,
  "loom.audit-history-ungated": (p: { aggregateName: unknown; aggregateName2: unknown }) =>
    `denyByDefault: '${p.aggregateName}' is \`changeAudited\`, so it serves \`GET /${p.aggregateName2}/{id}/history\`, but '${p.aggregateName}' has no read gate — the change history is reachable by any authenticated caller. Add \`policy { read ${p.aggregateName} requires <expr> }\` to its context; history is one of the reads it gates (use \`requires true\` to allow anonymous access).`,
  // M-T6.33.  Two lifecycle-stamp refusals, neither of them backend-specific:
  // the check reads only the model (auth presence, persistedAs).  They were
  // INVISIBLE to this catalog gate until M-T6.33 — the five old per-backend
  // codes were emitted as `code: backend.code` (a property access), and the
  // scanner only records sites whose `code:` is a string literal.
  // The guard sibling of the filter/stamp principal-without-auth pair.  Its
  // consequence is sharper than theirs — the gate is EMITTED, as a free
  // identifier, so the generated project does not compile (TS2304 / CS0103 /
  // `cannot find symbol` / an unbound name in the FastAPI route).
  "loom.guard-principal-without-auth": (p: {
    dep: unknown;
    family: unknown;
    ctxName: unknown;
    site: unknown;
    principalNoun: unknown;
  }) =>
    `Deployable '${p.dep}' (platform ${p.family}) hosts '${p.ctxName}.${p.site}' with a ` +
    `\`requires\` gate that references currentUser, but the deployable has no auth — there is ` +
    `no request-scoped ${p.principalNoun} to evaluate it against, so the gate is emitted as an ` +
    `unbound identifier and the generated project does not compile. Add 'auth: required' (and a ` +
    `system 'user {}' block), or drop the principal reference from the gate.`,
  "loom.guard-principal-without-auth#body": (p: { dep: unknown; body: unknown }) =>
    `'${p.body}' reads currentUser, but deployable '${p.dep}' has no auth, so its requests carry ` +
    `no caller to read. Add 'auth: required' (and a system 'user {}' block), or drop the read.`,
  "loom.field-mask-principal-without-auth": (p: {
    dep: unknown;
    family: unknown;
    ctxName: unknown;
    field: unknown;
    principalNoun: unknown;
  }) =>
    `Deployable '${p.dep}' (platform ${p.family}) hosts field '${p.ctxName}.${p.field}' with a ` +
    `\`mask unless\` predicate that references currentUser, but the deployable has no auth — ` +
    `there is no request-scoped ${p.principalNoun} to evaluate it against, so the field could ` +
    `only ever read as null and the emitted redaction does not compile or boot. Add ` +
    `'auth: required' (and a system 'user {}' block), or drop the mask.`,
  "loom.field-mask-not-current-user": (p: { name: unknown; fName: unknown; offending: unknown }) =>
    `aggregate '${p.name}' field '${p.fName}': a \`mask unless\` predicate is evaluated ` +
    `at read projection as a param-free caller check, so it may only reference \`currentUser\` ` +
    `(and constants) — \`${p.offending}\` is not available here.`,
  "loom.field-mask-unsupported": (p: { name: unknown; names: unknown }) =>
    `aggregate '${p.name}' has \`mask unless\` field(s) ${p.names}, but no backend ` +
    `deployable hosts this context, so read-mask redaction is not emitted and the field would ` +
    `ship unredacted. Host the context on a backend deployable, or drop the \`mask unless\` ` +
    `clause (authorization.md §5).`,
  "loom.field-mask-on-part": (p: { part: unknown; derived: unknown; field: unknown }) =>
    `entity part '${p.part}' derived '${p.derived}' reads '${p.field}', a \`mask unless\` ` +
    `member of another contained part — a part's projection redacts only its own members, so ` +
    `this value would ship unredacted. Compute it on the aggregate root (a root \`derived\` ` +
    `inherits the mask of every part member it reads), or on the part that owns the field.`,
  "loom.field-mask-on-value-object": (p: { vo: unknown; field: unknown }) =>
    `value object '${p.vo}' field '${p.field}' declares \`mask unless\`, but a value object ` +
    `has no read boundary of its own — the same value travels in events, command inputs, ` +
    `payloads and every aggregate that holds it, so no serializer could apply the mask ` +
    `everywhere it goes. Mask the aggregate or entity field that holds the value object ` +
    `instead (\`address: ${p.vo} mask unless …\`).`,
  "loom.field-mask-on-payload": (p: { kind: unknown; payload: unknown; field: unknown }) =>
    `${p.kind} '${p.payload}' field '${p.field}' declares \`mask unless\`, but a read mask ` +
    `belongs to the aggregate or entity field that holds the value: every response serializer ` +
    `redacts by those masks, and a \`response <Agg>Response\` record takes its masks from its ` +
    `aggregate. Mask the aggregate field instead (\`${p.field}: T mask unless …\`).`,
  "loom.field-mask-event-broker": (p: BrokerMask) =>
    `event '${p.event}' declares the ${p.hidden} field '${p.field}' and is carried by channel '${p.channel}', bound to the broker '${p.storage}': the message is published there in the clear, and a deployable that reads the channel applies its own rules to it. Delivery inside one deployable is not affected. Take the event off that channel, or accept it by writing the value as \`${p.field}: exposed(…)\` in every \`emit ${p.event}\`.`,
  "loom.field-mask-event-broker#not-emitted": (p: BrokerMask) =>
    `event '${p.event}' declares the ${p.hidden} field '${p.field}' and is carried by channel '${p.channel}', bound to the broker '${p.storage}', where it is published in the clear. No \`emit\` raises the event, so nothing can accept that. Raise it with an \`emit\` that writes \`${p.field}: exposed(…)\`, or take the ${p.hidden} off the event field.`,
  "loom.field-mask-unique-oracle": (p: { name: unknown; field: unknown }) =>
    `aggregate '${p.name}' declares a \`unique\` key on the \`mask unless\` field '${p.field}', ` +
    `so its create answers 409 when a guessed value already exists — an existence oracle on a ` +
    `value the caller cannot read. Gate the create with a \`requires\` that includes the mask ` +
    `predicate, or drop the field from the key.`,
  "loom.user-duplicate-field": (p: { name: unknown; fName: unknown }) =>
    `system '${p.name}': user block declares field '${p.fName}' more than once.`,
  "loom.user-reserved-field": (p: { name: unknown; fName: unknown }) =>
    `system '${p.name}': user block declares field '${p.fName}', but that name is reserved for the ` +
    `built-in system principal (\`currentUser.isSystem\`, and \`causedBy\` — the originating user an ` +
    `event reactor records for audit).  Rename the claim.`,
  "loom.user-reserved-field#operating-tenant": (p: { name: unknown; fName: unknown }) =>
    `system '${p.name}': user block declares field '${p.fName}', but in a system with tenancy that ` +
    `name is reserved for the tenant a request operates in (\`currentTenant\`).  Rename the claim.`,
  "loom.auth-no-user-block": (p: { name: unknown; sysName: unknown }) =>
    `deployable '${p.name}' has 'auth: required' but system '${p.sysName}' declares no 'user { ... }' block. ` +
    `Add a system-level user block describing the JWT claim shape (e.g. 'user { id: string, role: string }').`,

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
  "loom.user-component-deferred-target": (p: {
    name: unknown;
    uiName: unknown;
    framework: unknown;
    dName: unknown;
    reason: unknown;
    emitter: unknown;
  }) =>
    `component '${p.name}' on ui '${p.uiName}': the ${p.framework} component emitter DEFERS ` +
    `this component — ${p.reason} — so it is rendered by deployable '${p.dName}' as NOTHING: ` +
    `no component is emitted for it, and every call site renders the walker's ` +
    `\`unknown layout component: ${p.name}\` give-up comment.  The declaration and its uses ` +
    `disappear together, with a clean build (${p.emitter}).  Change the component to a shape ` +
    `this frontend emits, or host this ui on a frontend that renders it ` +
    `(React / Vue / Svelte all do).`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/tenancy-checks.ts
  // ----------------------------------------------------------------------
  "loom.policy-duplicate-target#read": (p: {
    name: unknown;
    aggregate: unknown;
    source: unknown;
  }) =>
    `policy in context '${p.name}' selects a read level for '${p.aggregate}' more ` +
    `than once for the same callers (\`${p.source}\`); keep one \`allow <level> on ` +
    `${p.aggregate}\` per \`when\` condition.`,
  "loom.policy-duplicate-target#read-gate": (p: GateRule) =>
    `policy in context '${p.name}' declares \`${p.verb} ${p.aggregate} requires …\` more than ` +
    `once; keep exactly one ${p.verb} gate per aggregate (combine the conditions with \`||\` / \`&&\`).`,
  "loom.policy-duplicate-target#write": (p: {
    name: unknown;
    aggregate: unknown;
    source: unknown;
  }) =>
    `policy in context '${p.name}' selects a write level for '${p.aggregate}' more ` +
    `than once for the same callers (\`${p.source}\`); keep one \`allow write <level> on ` +
    `${p.aggregate}\` per \`when\` condition.`,
  "loom.policy-unknown-aggregate#read": (p: {
    name: unknown;
    source: unknown;
    aggregate: unknown;
  }) =>
    `policy in context '${p.name}': \`${p.source}\` names '${p.aggregate}', which ` +
    `is not an aggregate in this context.  A read rule scopes an aggregate declared in the ` +
    `same context.`,
  "loom.policy-unknown-rule": (p: { word: unknown }) =>
    `'${p.word}' does not start a policy rule — a \`policy { }\` block holds \`allow …\`, ` +
    `\`deny …\` and \`read <Aggregate> requires <expr>\` rules.`,
  "loom.policy-unknown-rule#verb": (p: { word: unknown }) =>
    `'${p.word}' is not a policy verb — a row rule is \`allow [read|write] on <Aggregate> as ` +
    `<row> where …\`.`,
  "loom.policy-unknown-aggregate#read-gate": (p: GateRule) =>
    `policy in context '${p.name}': \`${p.verb} ${p.aggregate} requires …\` names ` +
    `'${p.aggregate}', which is not an aggregate in this context.  A ${p.verb} gate covers the ` +
    `${p.verb}s of an aggregate declared in the same context.`,
  "loom.policy-unknown-aggregate#write": (p: {
    name: unknown;
    source: unknown;
    aggregate: unknown;
  }) =>
    `policy in context '${p.name}': \`${p.source}\` names '${p.aggregate}', which ` +
    `is not an aggregate in this context.  A write rule scopes an aggregate declared in the ` +
    `same context.`,
  "loom.policy-target-not-tenant-owned#read": (p: {
    name: unknown;
    source: unknown;
    aggregate: unknown;
  }) =>
    `policy in context '${p.name}': \`${p.source}\` targets '${p.aggregate}', whose rows no level ` +
    `rule scopes.  Each row of the tenant registry is a tenant, so only the registry rung ` +
    `(\`allow on ${p.aggregate} when …\`) widens who reads it; a projection has a floor to open ` +
    `only where its rows carry a tenant.`,
  "loom.policy-target-not-tenant-owned#row": (p: {
    name: unknown;
    source: unknown;
    aggregate: unknown;
  }) =>
    `policy in context '${p.name}': \`${p.source}\` targets '${p.aggregate}', which is neither ` +
    `\`is tenantOwned\` nor the tenant registry.  Its default visibility is already every ` +
    `row, so a row rule would add nothing.  To narrow it, write a level rule: \`allow local on ` +
    `${p.aggregate} as x where …\`, or \`allow own on ${p.aggregate}\`.`,
  "loom.policy-target-not-tenant-owned#write": (p: {
    name: unknown;
    source: unknown;
    aggregate: unknown;
  }) =>
    `policy in context '${p.name}': \`${p.source}\` targets '${p.aggregate}', the tenant registry.  ` +
    `Each of its rows is a tenant, so only the registry rung (\`allow write on ${p.aggregate} ` +
    `when …\`) widens who changes it; gate the write with \`write ${p.aggregate} requires …\`.`,
  // Row rules, `when` and `own` (D-SHARING) — src/ir/validate/checks/policy-scope-checks.ts
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/policy-scope-checks.ts — the share gate
  // ----------------------------------------------------------------------
  "loom.policy-share-not-shareable": (p: { source: unknown; aggregate: unknown }) =>
    `\`${p.source}\`: '${p.aggregate}' is not \`shareable\` — there is no share to gate.  ` +
    `Add \`has sharing\` to '${p.aggregate}', or drop the rule.`,
  "loom.policy-row-not-queryable": (p: { source: unknown; why: unknown }) =>
    `\`${p.source}\`: the row predicate is compiled into every read of the aggregate, so it ` +
    `must be queryable — ${p.why}.  Use field comparisons, \`exists <Aggregate> as s where …\` ` +
    `and policy functions built from them.`,
  "loom.policy-row-not-queryable#no-row": (p: { source: unknown }) =>
    `\`${p.source}\`: the row predicate never reads the row, so it would open every row of every ` +
    `tenant to the callers it admits.  Compare a field of the row (\`allow local on <Aggregate> as x where x.owner == currentUser.id\`) ` +
    `or correlate an \`exists\` with it; a caller-only condition belongs in a level rule's \`when\`.`,
  "loom.policy-when-not-caller-only": (p: { source: unknown; why: unknown }) =>
    `\`${p.source}\`: a \`when\` condition is decided per caller before the query runs, so it ` +
    `may only test \`currentUser\` claims: a bool claim by itself, or claims compared with each ` +
    `other, literals or enum values (\`==\` / \`!=\`), combined with \`&&\` / \`||\` / \`!\` — ${p.why}.  A condition on ` +
    `the row is a row rule: \`allow local on <Aggregate> as x where …\`.`,
  "loom.policy-rung-not-registry": (p: { source: unknown; target: unknown }) =>
    `\`${p.source}\`: a rule with no level and no row (\`allow [write] on X when …\`) is the registry ` +
    `rung, and '${p.target}' is not the \`is tenantRegistry\` aggregate.  Another tenant's rows are ` +
    `reached through a share record (\`allow on ${p.target} as x where exists S as s where …\`), or by ` +
    `entering the tenant through the registry rung on the registry; a handler that must read every tenant's ` +
    `rows says so in code: \`let xs = ${p.target}.all(Every) ignoring tenantOwned\` (\`criterion Every of ${p.target} = true\`), behind a permission.`,
  "loom.policy-cross-tenant-unanchored": (p: { source: unknown; why: unknown }) =>
    `\`${p.source}\`: a row rule outside the caller's level must go through a share record its row's ` +
    `tenant wrote for this caller (\`exists S as s where s.tenantId == x.tenantId && s.<grantee> == ` +
    `currentUser.<claim>\`, S \`tenantOwned\`), but ${p.why}.  Every tenant's registry row is reached through the registry rung ` +
    `instead (\`allow on <Registry> when …\`).  To narrow the caller's own rows, write ` +
    `a level rule: \`allow local on X as x where …\`.`,
  "loom.policy-cross-tenant-unanchored#why": (p: { kind: unknown; record: unknown }) =>
    ({
      "no-record": "an alternative opens rows without an `exists` over a share record",
      unanchored: `the share record '${p.record}' is not tied to the shared row's tenant (add \`s.tenantId == x.tenantId\`)`,
      unaddressed: `the share record '${p.record}' names no caller, so it opens the row to everyone`,
      "record-writable": `the share record '${p.record}' may be written outside its own tenant, so its grants can be forged`,
    })[String(p.kind)] ?? String(p.kind),
  "loom.policy-own-no-creator": (p: { source: unknown; aggregate: unknown }) =>
    `\`${p.source}\`: 'own' admits the rows the caller created, but '${p.aggregate}' records no ` +
    `creator.  Add \`is attributed\` (its \`createdBy\` is stamped from the principal).`,
  "loom.policy-scope-inheritance-unsupported": (p: { source: unknown; aggregate: unknown }) =>
    `\`${p.source}\`: '${p.aggregate}' is part of an inheritance hierarchy, whose read scope is ` +
    `hosted on the hierarchy root; row rules, \`own\` and \`when\` are not composed there.  ` +
    `Write the rule on a standalone aggregate.`,
  "loom.policy-row-cycle": (p: { cycle: unknown }) =>
    `the read scopes of ${p.cycle} reach each other through \`exists\` — each subquery carries ` +
    `the quantified aggregate's own read scope, so the scopes never close.  Break the cycle by ` +
    `dropping one of the \`exists\` row rules.`,
  "loom.policy-deny-duplicate": (p: {
    name: unknown;
    access: unknown;
    aggregate: unknown;
    source: unknown;
    access2: unknown;
  }) =>
    `policy in context '${p.name}' denies ${p.access} on '${p.aggregate}' more ` +
    `than once (\`${p.source}\`); one \`deny ${p.access2}` +
    `on ${p.aggregate}\` is total — keep exactly one.`,
  "loom.policy-deny-unknown-aggregate": (p: {
    name: unknown;
    source: unknown;
    aggregate: unknown;
  }) =>
    `policy in context '${p.name}': \`${p.source}\` names '${p.aggregate}', which ` +
    `is not an aggregate in this context.  A deny carve-out scopes an aggregate declared ` +
    `in the same context.`,
  "loom.policy-deny-shadows-allow": (p: {
    name: unknown;
    source: unknown;
    access: unknown;
    aggregate: unknown;
  }) =>
    `policy in context '${p.name}': \`${p.source}\` shadows an \`allow\` ${p.access} ` +
    `rule for '${p.aggregate}' — deny wins, so the allow is dead.  Remove the allow, or ` +
    `the deny if you meant to keep the grant.`,
  "loom.auth-block-required": (p: { name: unknown; system: unknown }) =>
    `deployable '${p.name}': \`auth: required\` needs an \`auth\` block, and system '${p.system}' has ` +
    `none: nothing says which identity provider signs its callers in.  Add ` +
    `\`auth { provider: keycloak }\` beside \`user { … }\`.  It reads ${OIDC_ENV_DEFAULTS.issuer}, ` +
    `${OIDC_ENV_DEFAULTS.clientId} and ${OIDC_ENV_DEFAULTS.audience} from the environment, and the generated ` +
    `docker-compose.yml brings a development Keycloak with them set.  Or drop \`auth: required\` to ` +
    `serve every caller without sign-in.`,
  "loom.with-provider#current-user": (_p: Record<string, never>) =>
    "`with currentUser = …` takes `cause` (the user whose request raised the event) or a service " +
    "principal the system declares (`user Janitor { role: janitor }`).",
  "loom.with-provider#unknown": (p: { provider: unknown }) =>
    `\`with ${p.provider} = …\`: only \`currentTenant\` and \`currentUser\` can be ` +
    "reconfigured by `with`.",
  "loom.with-placement": (p: { owner: unknown }) =>
    `\`with currentTenant = …\` is written in a workflow or handler body, or around ` +
    `the emits of an aggregate operation; this one is in ${p.owner}.`,
  "loom.with-operation#body": (p: { owner: unknown }) =>
    `\`with currentTenant = …\` in ${p.owner} holds only \`emit\` statements: an ` +
    "operation reads and writes its own row, so raising events in the named tenant is all the block " +
    "does there.  Move the statement out of the block, or do the work in a workflow or handler.",
  "loom.with-operation#event-log": (p: { aggregate: unknown; op: unknown }) =>
    `operation '${p.aggregate}.${p.op}' raises an event in another tenant, but '${p.aggregate}' is ` +
    "event-sourced: its events are its own stream's.  Raise the event from a workflow or handler.",
  "loom.with-operation#persistence": (p: { aggregate: unknown; op: unknown; why: unknown }) =>
    `operation '${p.aggregate}.${p.op}' raises an event in another tenant, which the save of ` +
    `'${p.aggregate}' checks and tags only on the relational drizzle save; ${p.why}.  Raise the ` +
    "event from a workflow or handler.",
  "loom.with-tenant-without-tenancy": (p: { system: unknown }) =>
    `\`with currentTenant = …\` in system '${p.system}', which declares no tenancy: ` +
    "there is no tenant to run in.",
  "loom.with-tenant-value": (p: { got: unknown }) =>
    `\`with currentTenant = …\` takes a tenant id (the registry's id, or the string claim ` +
    `a registry row's \`id\` carries), not ${p.got}.`,
  "loom.with-tenant-override": (p: { body: unknown }) =>
    `\`with currentTenant = …\` in ${p.body}: the frame already has a tenant, and the block ` +
    "replaces it.  An explicit, audited escape hatch (every entry writes a `tenant-override` line " +
    "naming provider, value, site and `causedBy`).",
  "loom.with-tenant-override#from-request": (p: { body: unknown; membership: unknown }) =>
    `\`with currentTenant = …\` in ${p.body} takes its tenant from the request: any caller who ` +
    "reaches the block can name any open tenant, one they do not belong to included.  A gate " +
    "outside the block does not prevent it: it is judged with the caller's role and permissions " +
    "in the tenant the request works in.  " +
    (p.membership
      ? "Write a gate on the role or a permission inside the block " +
        "(`with currentTenant = t { requires currentUser.role == …  … }`): there it is judged by " +
        "the caller's membership in the tenant named, and refuses who has none."
      : "This system declares no `membership using`, so a gate inside the block sees the same " +
        "role: check the value against the tenants the caller may name before the block.") +
    "  Every entry writes a `tenant-override` audit line.",
} satisfies Record<string, MessageEntry>;
