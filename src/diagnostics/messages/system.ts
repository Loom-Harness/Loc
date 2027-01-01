// The `system` family of the diagnostic-message catalog: system topology: platforms, deployables, apis, subdomains, resources and config.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import { didYouMean, type MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = [
  "anonymous",
  "platform",
  "deployable",
  "targets",
  "serves",
  "api",
  "subdomain",
  "config",
  "contract",
  "resource",
  "queue",
  "storage",
  "capability",
  "cache",
] as const;

/** The parameters of a diagnostic about one entry of a binding's layout map. */
type LayoutEntryParams = { name: unknown; clause: unknown; aggregate: unknown };

export const messages = {
  "loom.deployable-port-range": (p: { deployable: unknown; port: unknown }) =>
    `deployable '${p.deployable}' has \`port: ${p.port}\`, which is no port number.  Write one from 1 to 65535.`,
  "loom.api-call-unmatched": (p: { site: unknown; api: unknown; operation: unknown }) =>
    `${p.site} calls the write \`${p.api}.${p.operation}(…)\` outside a \`match await\`, so nothing is sent and no outcome is handled.  A write is matched, so the page says what happens on each outcome: \`match await ${p.api}.${p.operation}(…) { … }\`, whose success arm names what the route answers, \`Ok => …\` when it answers nothing.`,
  // src/ir/validate/checks/ui-api-answer-checks.ts
  "loom.api-answer-out-of-place": (p: { place: unknown; read: unknown }) =>
    `${p.place} uses what \`${p.read}(…)\` answers, and has no answer yet when it runs: the server ` +
    `replies later. Use the answer in the page's body, where an element waits for it, or in an action ` +
    `through a handle (\`use order = …\`, then \`order.data.status\`), for which the page waits.`,
  "loom.api-answer-out-of-place#no-text": (p: { read: unknown }) =>
    `\`${p.read}(…)\` answers a record or a list, which is no text to show. Name a field of it, or list ` +
    `its rows with \`For\` or \`Table\`.`,
  "loom.api-use-not-a-call": (p: { name: unknown }) =>
    `\`use ${p.name} = …\` names a call on an api operation, \`<Api>.<operation>(args)\`, ` +
    `as in \`use order = SalesApi.getOrderById(id: id)\`; its parts read as ` +
    `\`${p.name}.data\`, \`${p.name}.isLoading\` and \`${p.name}.error\`.`,
  // src/ir/validate/checks/page-call-checks.ts — a page's call on an api
  "loom.api-call-unknown-operation": (p: { site: unknown; api: unknown; operation: unknown }) =>
    `${p.site} calls \`${p.api}.${p.operation}(…)\`, and api '${p.api}' routes no operation named ` +
    `'${p.operation}'.  A page names an operation by its operationId (\`shipOrder\`, \`getOrderById\`, ` +
    `\`canShipOrder\`); check the spelling, or route the operation in the api (\`has routes(of: …)\` writes every ` +
    `route of a subdomain).`,
  "loom.api-call-unknown-operation#internal": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    internal: unknown;
  }) =>
    `${p.site} names \`${p.api}.${p.operation}\`, but '${p.internal}' is an internal operation: ` +
    `workflows, listeners and handlers call it, and no api serves it.`,
  "loom.api-call-unknown-operation#form": (p: {
    form: unknown;
    api: unknown;
    operation: unknown;
    nearest?: unknown;
  }) =>
    `\`${p.form} { ${p.api}.${p.operation} }\`: api '${p.api}' routes no operation named '${p.operation}'. ` +
    (p.nearest
      ? `Did you mean \`${p.api}.${p.nearest}\`?`
      : `Check the spelling, or route it in the api.${p.form === "WorkflowForm" ? " A workflow that only an event starts has no start to call." : ""}`),
  "loom.api-call-unknown-operation#list-read": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    listName: unknown;
  }) =>
    `${p.site} calls \`${p.api}.${p.operation}(…)\`, and api '${p.api}' routes no operation named ` +
    `'${p.operation}'.  The list read is \`${p.api}.${p.listName}(…)\`.`,
  "loom.api-call-argument#positional": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    params: unknown;
  }) =>
    `${p.site} calls \`${p.api}.${p.operation}(…)\` with a positional argument.  An operation call ` +
    `names each argument after the request field it fills: ${p.params}.`,
  "loom.api-call-argument#unknown": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    arg: unknown;
    params: unknown;
    suggestion?: unknown;
  }) =>
    `${p.site} calls \`${p.api}.${p.operation}(…)\` with '${p.arg}', which is no parameter of that operation.${didYouMean(p.suggestion)}  Its parameters: ${p.params}.`,
  "loom.api-call-argument#wrong-id": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    arg: unknown;
    expected: unknown;
    got: unknown;
  }) =>
    `${p.site}: \`${p.api}.${p.operation}(…)\` takes the id of ${p.expected} as '${p.arg}', ` +
    `and is given a \`${p.got} id\`.`,
  "loom.api-call-argument#wrong-type": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    arg: unknown;
    expected: unknown;
    got: unknown;
  }) =>
    `${p.site}: \`${p.api}.${p.operation}(…)\` takes '${p.expected}' as '${p.arg}', and is given '${p.got}'.`,
  "loom.api-call-argument#missing": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    arg: unknown;
  }) =>
    `${p.site} calls \`${p.api}.${p.operation}(…)\` without '${p.arg}', a required parameter of that operation.`,
  "loom.api-call-argument#form-own-write": (p: { form: string; takes: string; call: string }) =>
    `\`${p.form} { ${p.call} }\`: a ${p.form} takes ${p.takes}, and this is none.  Write ` +
    `\`OperationForm { ${p.call} }\`, which takes any write of an api.`,
  "loom.api-call-argument#form-record": (p: {
    site: unknown;
    form: string;
    call: string;
    inComponent: boolean;
    aggregate: string;
  }) =>
    `${p.site}: \`${p.form} { ${p.call} }\` does not say which record it is for. Name it: ` +
    `\`${p.form} { ${p.call}(id: id) }\` for ` +
    (p.inComponent
      ? `an \`id: ${p.aggregate} id\` the component takes as a parameter`
      : "the record at the page's `:id`") +
    `, or \`id: row.id\` for one ${p.inComponent ? "it holds" : "the page has read"}.`,
  "loom.api-call-argument#row": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    arg: unknown;
    row: unknown;
  }) =>
    `${p.site} calls \`${p.api}.${p.operation}(…)\` with a value of '${p.row}' as '${p.arg}'.  A page starts its calls when it opens, before it has '${p.row}'.  Make the call in a component that takes the value as a parameter, and pass it from here.`,
  "loom.api-call-argument#route": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    reason: unknown;
  }) =>
    p.reason === "method"
      ? `${p.site} uses the route \`${p.api}.${p.operation}\`, which is not a GET route; a page reads or links to a GET route, and sends any other with \`match await ${p.api}.${p.operation}(…) { … }\`.`
      : `${p.site} reads the route \`${p.api}.${p.operation}\`, which answers ${p.reason === "raw-body" ? "a raw body" : "a redirect"}; reach it as a link (\`Anchor { href: … }\`).`,
  "loom.api-call-argument#route-unlinkable": (p: {
    site: unknown;
    api: unknown;
    operation: unknown;
    fields: unknown;
    sent: unknown;
  }) =>
    p.sent
      ? `${p.site} sends \`${p.api}.${p.operation}(…)\`, but the route reads '${p.fields}' from a header, a form or a raw body, which a page cannot send.  Bind those fields to the path, the query string or the JSON body.`
      : `${p.site} uses \`${p.api}.${p.operation}\`, but the route reads '${p.fields}' from outside its path and query string, which a page cannot send.  Bind those fields with \`path "…"\` or \`query "…"\`.`,
  "loom.api-call-argument#href": (p: { site: unknown }) =>
    `${p.site} gives an \`Anchor\` an \`href:\` that is no api route; \`href:\` takes \`<Api>.<route>(…)\`, \`to:\` an in-app path.`,
  "loom.api-call-unrouted-probe": (p: { site: unknown; api: unknown; operation: unknown }) =>
    `${p.site} asks \`can ${p.api}.${p.operation}(…)\`, but ${p.api} routes no probe for it; only a write with a \`when\` has one.`,
  "loom.api-call-argument#onresult": (p: { site: unknown; reason: unknown }) =>
    `${p.site} has an \`onResult:\` a form cannot run: ${p.reason}.`,
  "loom.api-call-argument#form-read": (p: { form: unknown; api: unknown; operation: unknown }) =>
    `\`${p.form} { ${p.api}.${p.operation} }\`: '${p.operation}' is a read (GET), and a form sends a write.`,
  "loom.api-call-argument#bare": (p: { site: unknown; api: unknown; operation: unknown }) =>
    `${p.site} names \`${p.api}.${p.operation}\` without calling it; only an \`OperationForm\` takes an operation by name (a create goes in \`CreateForm { of: <Aggregate> }\`).`,
  "loom.anonymous-route-tenant-data": (p: { route: unknown; names: unknown }) =>
    `${p.route} is answered without sign-in (its only gate is \`requires true\`), but it reaches the tenant-owned rows of ${p.names}.  An anonymous caller has no tenant, so there is no tenant its reads could be scoped to or its writes stamped with.  Gate the route on the signed-in caller (\`requires currentUser.…\`), or serve data that is not tenant-owned: store the request in a tenant-less aggregate, and let a listener take it into the tenant.`,
  "loom.cache-read-uncached#event-sourced": (p: { aggregate: unknown; resource: unknown }) =>
    `aggregate '${p.aggregate}' is event-sourced, so cache resource '${p.resource}' does not cache its by-id read: the read folds the stream on every request.  The other aggregates of the context are cached.`,
  "loom.cache-read-uncached#inheritance": (p: { aggregate: unknown; resource: unknown }) =>
    `aggregate '${p.aggregate}' is part of an inheritance hierarchy, so cache resource '${p.resource}' does not cache its by-id read: a polymorphic read of the base and a read of the concrete answer the same id, and one write would have to evict both.  The other aggregates of the context are cached.`,
  "loom.cache-read-uncached#reads-recorded": (p: { aggregate: unknown; resource: unknown }) =>
    `aggregate '${p.aggregate}' has a read observer (\`observe onRead | onDisclose\`, \`is readAudited\`, \`is disclosureAudited\`), so cache resource '${p.resource}' does not cache its by-id read: a cached answer would go out with nothing recorded.  The other aggregates of the context are cached.`,
  "loom.cache-read-uncached#scope-reads-other-rows": (p: {
    aggregate: unknown;
    resource: unknown;
  }) =>
    `aggregate '${p.aggregate}' has a read scope, mask or derived field that reads other rows (an \`exists\` row rule, a policy function over a reference, a field followed through an \`X id\`), so cache resource '${p.resource}' does not cache its by-id read: a write to one of those rows would change the answer without evicting it.  The other aggregates of the context are cached.`,
  "loom.cache-read-uncached#reads-the-clock": (p: { aggregate: unknown; resource: unknown }) =>
    `aggregate '${p.aggregate}' has a read scope, mask or derived field that reads the clock (\`now()\`, \`today()\`), so cache resource '${p.resource}' does not cache its by-id read: the answer changes as time passes, and no write evicts it.  The other aggregates of the context are cached.`,
  "loom.cache-read-uncached#holds-a-list-of-ids": (p: { aggregate: unknown; resource: unknown }) =>
    `aggregate '${p.aggregate}' has a list of ids (\`X id[]\`), so cache resource '${p.resource}' does not cache its by-id read: deleting an \`X\` takes its id out of the list, and no write of '${p.aggregate}' evicts the answer.  The other aggregates of the context are cached.`,
  "loom.cache-writer-not-evicting": (p: {
    deployable: unknown;
    context: unknown;
    resource: unknown;
    cachedBy: unknown;
  }) =>
    `deployable '${p.deployable}' hosts context '${p.context}' on the database cache resource '${p.resource}' is filled from, but does not list '${p.resource}': its writes would evict nothing, so '${p.cachedBy}' would serve the old answer until the ttl expires.  Add '${p.resource}' to its \`resources\` (it then evicts on every write).`,
  "loom.cache-in-memory-shared": (p: { resource: unknown; deployables: unknown }) =>
    `cache resource '${p.resource}' uses an \`inMemory\` storage and is listed by '${p.deployables}': each process keeps its own map, so a write in one evicts nothing in the others.  Use a \`redis\` storage for a cache more than one deployable lists.`,
  "loom.api-call-principal-unsupported#reactor": (p: {
    name: unknown;
    resource: unknown;
    server: unknown;
    site: unknown;
  }) =>
    `'${p.site}' on deployable '${p.name}' calls '${p.resource}', which '${p.server}' serves with ` +
    `'auth: required'.  A typed call forwards the caller's own credential, and an event ` +
    `reactor (an event-triggered 'create … by' or an 'on(…)', including one a timer tick or a ` +
    `broker consumer drives) has none, so the call would answer 401.  Make the call from a ` +
    `command workflow or handler, or drop 'auth: required' on '${p.server}'.  A service ` +
    `credential for reactor callers is not supported yet.`,
  "loom.api-call-principal-unsupported#anonymous-caller": (p: {
    name: unknown;
    resource: unknown;
    server: unknown;
  }) =>
    `deployable '${p.name}' binds '${p.resource}' to an api that '${p.server}' serves with ` +
    `'auth: required', but '${p.name}' authenticates no one, so it has no caller credential ` +
    `to forward and every call would answer 401.  Add 'auth: required' to '${p.name}', or drop ` +
    `it on '${p.server}'.  A service credential for such callers is not supported yet.`,
  // src/language/validators/resource.ts
  // --- the M-T9.56 drain of `resource.ts` -------------------------------
  // Three codes for nine sites, because there are three RULES: the kind must
  // suit the storage, a knob must suit the kind, and a knob must suit the
  // storage.  The `#slug`s name which knob, so a reader still gets the exact
  // sentence and the Problems panel still gets one code per rule.
  "loom.storage-type-unknown": (p: {
    name: unknown;
    type: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `storage '${p.name}' declares type '${p.type}', which is not a known storage type.` +
    didYouMean(p.suggestion) +
    ` Known types: ${p.known}.`,
  "loom.resource-kind-storage-mismatch": (p: {
    name: unknown;
    kind: unknown;
    storageName: unknown;
    storageType: unknown;
    requires: unknown;
  }) =>
    `resource '${p.name}' kind '${p.kind}' is incompatible with storage '${p.storageName}' of type '${p.storageType}'. ` +
    `kind '${p.kind}' requires a storage of type ${p.requires}.`,
  "loom.resource-knob-kind-mismatch#ttl": (p: { name: unknown; kind: unknown }) =>
    `resource '${p.name}': 'ttl' is only meaningful on kind: cache. Got kind: ${p.kind}.`,
  "loom.resource-knob-kind-mismatch#schema": (p: { name: unknown; kind: unknown }) =>
    `resource '${p.name}': 'schema' is set on the context's kind: state resource, and everything ` +
    `the context stores follows it. Got kind: ${p.kind}. Move the clause there (a context whose ` +
    `aggregates are all event-sourced declares one for it), or drop it: the default is the ` +
    `context's name.`,
  "loom.resource-knob-kind-mismatch#isolation": (p: { name: unknown; kind: unknown }) =>
    `resource '${p.name}': 'isolationLevel' has no effect on kind: ${p.kind}. A context's level is read from its 'kind: state' resource; a command handler or a workflow can also name its own.`,
  "loom.resource-knob-kind-mismatch#row-security": (p: { name: unknown; kind: unknown }) =>
    `resource '${p.name}': 'rowSecurity' is set on the context's kind: state resource, and covers ` +
    `every table of the context, its event log included. Got kind: ${p.kind}.`,
  "loom.resource-knob-storage-mismatch#row-security": (p: {
    name: unknown;
    storageType: unknown;
  }) =>
    `resource '${p.name}': 'rowSecurity' needs a postgres storage, whose row-level security it ` +
    `turns on. Got '${p.storageType}'.`,
  "loom.resource-row-security-no-tenant": (p: { name: unknown; context: unknown }) =>
    `resource '${p.name}': 'rowSecurity: on' keeps rows to their tenant, and context ` +
    `'${p.context}' stores no row that belongs to one. Drop the clause, or mark the context ` +
    `'has multitenancy'.`,
  "loom.resource-knob-storage-mismatch#schema": (p: { name: unknown; storageType: unknown }) =>
    `resource '${p.name}': 'schema' is only meaningful on a relational storage (postgres / mysql / sqlite / inMemory). Got '${p.storageType}'.`,
  "loom.resource-knob-storage-mismatch#key-prefix": (p: { name: unknown; storageType: unknown }) =>
    `resource '${p.name}': 'keyPrefix' is only meaningful on a key-value storage (redis / inMemory). Got '${p.storageType}'.`,
  "loom.resource-knob-storage-mismatch#isolation": (p: { name: unknown; storageType: unknown }) =>
    `resource '${p.name}': 'isolationLevel' is only meaningful on a relational storage (postgres / mysql / sqlite / inMemory). Got '${p.storageType}'.`,
  // A binding's `shape:` / `inheritanceUsing:` per-aggregate maps.
  "loom.resource-layout-on-event-sourced": (p: LayoutEntryParams) =>
    `resource '${p.name}': \`${p.clause}: { ${p.aggregate}: … }\` names '${p.aggregate}', which is ` +
    `event-sourced (\`persistedAs: eventLog\`).  An event log is stored as a stream with no ` +
    `table layout to choose, so \`shape:\` and \`inheritanceUsing:\` apply to state-stored ` +
    `aggregates only.  Drop the entry, or drop \`persistedAs: eventLog\` if you meant state storage.`,
  "loom.resource-layout-unknown-aggregate": (
    p: LayoutEntryParams & { context: unknown; suggestion?: unknown },
  ) =>
    `resource '${p.name}': \`${p.clause}: { ${p.aggregate}: … }\` names '${p.aggregate}', which is ` +
    `not an aggregate of context '${p.context}'.` +
    didYouMean(p.suggestion),
  "loom.resource-layout-not-state": (p: { name: unknown; clause: unknown; kind: unknown }) =>
    `resource '${p.name}': \`${p.clause}:\` is the layout of a state-stored aggregate, so it is ` +
    `written on the context's \`kind: state\` binding.  This binding is \`kind: ${p.kind}\`.`,
  "loom.resource-layout-duplicate": (p: LayoutEntryParams) =>
    `resource '${p.name}': \`${p.clause}:\` names '${p.aggregate}' more than once.  An aggregate ` +
    `has one ${p.clause}.`,
  "loom.resource-api-target-kind": (p: { name: unknown; apiName: unknown; kind: unknown }) =>
    `resource '${p.name}' binds api '${p.apiName}', which is only valid on kind: api.  ` +
    `Got kind: ${p.kind}.  Bind a storage for kind '${p.kind}', or change the kind to 'api'.`,

  // ----------------------------------------------------------------------
  // src/language/validators/deployable.ts
  // ----------------------------------------------------------------------
  "loom.platform-knob-out-of-menu": (p: {
    name: unknown;
    value: unknown;
    dName: unknown;
    reason: unknown;
    avail: unknown;
  }) => `'${p.name}: ${p.value}' on deployable '${p.dName}' ${p.reason}. ${p.avail}`,
  "loom.targets-misplaced": (p: { frontends: unknown }) =>
    `'targets:' is only valid on a frontend deployable (${p.frontends}).`,
  "loom.platform-unknown": (p: { raw: unknown; name: unknown; menu: unknown }) =>
    `Unknown platform '${p.raw}' on deployable '${p.name}'. Valid: ${p.menu} (backends also accept a pinned form, e.g. '"node@v5"', in quotes).`,
  "loom.platform-version-unknown": (p: {
    raw: unknown;
    name: unknown;
    version: unknown;
    family: unknown;
    available: unknown;
  }) =>
    `Platform '${p.raw}' on deployable '${p.name}' — no version '${p.version}' of backend '${p.family}'. Available: ${p.available}.`,
  "loom.resource-context-unlisted": (p: { name: unknown; dsName: unknown; ctxName: unknown }) =>
    `Deployable '${p.name}' lists resource '${p.dsName}' whose 'for: ${p.ctxName}' is not in 'contexts:'. Add ${p.ctxName} to 'contexts:' or remove the resource.`,
  "loom.resource-duplicate": (p: {
    name: unknown;
    ctxName: unknown;
    kind: unknown;
    prior: unknown;
    dsName: unknown;
  }) =>
    `Deployable '${p.name}' lists two resources for (${p.ctxName}, kind: ${p.kind}): '${p.prior}' and '${p.dsName}'. Pick exactly one per (context, kind).`,
  "loom.resource-multiple-storages": (p: {
    name: unknown;
    type: unknown;
    storages: unknown;
    resources: unknown;
  }) =>
    `Deployable '${p.name}' binds ${p.resources} to ${p.storages} — two '${p.type}' storages. A deployable has one '${p.type}' connection, so the second storage would be ignored. Bind every state, snapshot and eventLog resource of '${p.name}' to one '${p.type}' storage, or move the contexts that need another one to their own deployable.`,
  "loom.resource-multiple-storages#context": (p: {
    name: unknown;
    context: unknown;
    storages: unknown;
    resources: unknown;
  }) =>
    `Deployable '${p.name}' binds ${p.resources} of context '${p.context}' to ${p.storages}.  A context lives in one database: its state, snapshot and eventLog tables are in its one migration chain.  Bind every database resource of '${p.context}' to one storage.`,
  "loom.resource-several-databases-unsupported": (p: {
    owner: unknown;
    record: unknown;
    database: unknown;
    deployable: unknown;
  }) =>
    `${p.owner}: \`send ${p.record}\` commits in database '${p.database}' by itself, which deployable '${p.deployable}' renders on \`persistence: drizzle\` only.  Bind both contexts' state resources to one storage, or use the default persistence.`,
  "loom.deployable-shares-context": (p: { ctxName: unknown; deployables: unknown }) =>
    `Context '${p.ctxName}' is hosted by ${p.deployables}. A context belongs to exactly one deployable: its tables, migrations and rows live in that deployable's database. Host it on one; another deployable calls its api or receives its events.`,
  "loom.serves-on-frontend": (p: { backends: unknown; platform: unknown }) =>
    `'serves:' is only valid on a backend deployable (${p.backends}). Got platform '${p.platform}'.`,
  "loom.serves-required": (p: { name: unknown }) =>
    `Deployable '${p.name}' does not say which api it serves. Write 'serves: <Api>' (or 'serves: [A, B]'), or 'serves: none' when it serves no api (a consumer or listener).`,
  "loom.serves-none-with-apis": (p: { name: unknown }) =>
    `Deployable '${p.name}' writes 'serves: none' and also lists apis. Keep one: 'serves: none' or the list.`,
  "loom.serves-unknown-api": (p: { name: unknown; apiName: unknown }) =>
    `Deployable '${p.name}' serves undeclared api '${p.apiName}'. Declare 'api ${p.apiName} has routes(of: <Subdomain>)' at system scope.`,
  "loom.serves-duplicate-api": (p: { name: unknown; apiName: unknown }) =>
    `Deployable '${p.name}' lists api '${p.apiName}' more than once in its 'serves:' list.`,
  "loom.api-no-surface": (p: { name: unknown }) =>
    `api '${p.name}' declares no surface: it has no 'has' macro and no 'route', so serving it serves nothing. Add 'has routes(of: <Subdomain>)', declare routes, or remove the api.`,

  // ----------------------------------------------------------------------
  // src/language/validators/duplicates.ts
  // ----------------------------------------------------------------------
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/contract-name-checks.ts
  // ----------------------------------------------------------------------
  "loom.contract-name-taken": (p: { kind: unknown; name: unknown; what: unknown }) =>
    `${p.kind} '${p.name}' takes the name the API contract gives ${p.what}. ` +
    `Clients see both under one name, so one would replace the other. Rename the ${p.kind}.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/api-checks.ts
  // ----------------------------------------------------------------------
  /** An `api` no backend deployable `serves:` — dead declaration (#29). */
  "loom.api-unserved": (p: { name: unknown; backends: unknown }) =>
    `api '${p.name}' is declared but no backend deployable serves it, so no deployable mounts its routes or carries its contract. Add it to a backend deployable's 'serves:' list (backends: ${p.backends}), or remove the declaration.`,
  "loom.serves-context-unhosted": (p: {
    name: unknown;
    apiName: unknown;
    labels: unknown;
    plural: boolean;
    context: unknown;
  }) =>
    `Deployable '${p.name}' serves api '${p.apiName}', whose ${p.plural ? "routes" : "route"} ${p.labels} ${p.plural ? "target" : "targets"} context '${p.context}', but '${p.context}' is not in the deployable's 'contexts:', so ${p.plural ? "they" : "it"} would not be mounted. Add '${p.context}' to 'contexts:', or serve an api that covers only the contexts this deployable hosts.`,
  "loom.serves-route-duplicate": (p: {
    name: unknown;
    first: unknown;
    second: unknown;
    labels: unknown;
    plural: boolean;
  }) =>
    `Deployable '${p.name}' serves ${p.plural ? "routes" : "route"} ${p.labels} from both api '${p.first}' and api '${p.second}', but a deployable mounts each method and path once. Serve one of the two apis, or remove the shared ${p.plural ? "routes" : "route"} from one of them.`,
  "loom.serves-route-duplicate#same": (p: {
    name: unknown;
    first: unknown;
    labels: unknown;
    plural: boolean;
  }) =>
    `Api '${p.first}', served by deployable '${p.name}', declares ${p.plural ? "routes" : "route"} ${p.labels} more than once, but a deployable mounts each method and path once. Remove the repeated ${p.plural ? "routes" : "route"}.`,
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/ui-framework-checks.ts — the two LiveView
  // component-HOISTING collisions (§18 emitter sentinels).  Both used to be a
  // bare `throw new Error` in `liveview-emit.ts`, raised mid-generate on a
  // `.ddd` that had just validated `0 error(s), 0 warning(s)`.
  // ----------------------------------------------------------------------
  "loom.deployable-channel-unrelated": (p: {
    name: unknown;
    csName: unknown;
    channelName: unknown;
    carries: unknown;
  }) =>
    `Deployable '${p.name}' lists channelSource '${p.csName}', but it neither hosts the ` +
    `context of channel '${p.channelName}' nor listens to any event it carries (${p.carries}), ` +
    `and no ui it serves listens to that channel. Remove it from \`channels:\`.`,
  "loom.resource-binding-missing": (p: {
    name: unknown;
    ctxName: unknown;
    aggName: unknown;
    persistedAs: unknown;
    kind: unknown;
    ctxName2: unknown;
    kind2: unknown;
  }) =>
    `Deployable '${p.name}' hosts aggregate '${p.ctxName}.${p.aggName}' ` +
    `(persistedAs: ${p.persistedAs}, ` +
    `needs a resource of kind: ${p.kind}) but lists none. ` +
    `Declare ` +
    `\`resource ${p.ctxName2}${p.kind2} ` +
    `{ for: ${p.ctxName}, kind: ${p.kind}, use: <storage> }\` ` +
    `and add it to '${p.name}'\`s 'resources:' list.`,
  "loom.resource-unused": (p: {
    name: unknown;
    dsName: unknown;
    kind: unknown;
    contextName: unknown;
    reason: unknown;
  }) =>
    `Deployable '${p.name}' lists resource '${p.dsName}' (kind: ${p.kind}) for ` +
    `context '${p.contextName}', but ${p.reason}.  This binding routes no data — ` +
    `remove it, or add an aggregate whose persistedAs needs kind: ${p.kind}.`,
  "loom.resource-missing-capability": (p: {
    name: unknown;
    sourceType: unknown;
    missing: unknown;
    contextName: unknown;
    kind: unknown;
  }) =>
    `resource '${p.name}' (sourceType '${p.sourceType}') does not offer ` +
    `${p.missing} required by context ` +
    `'${p.contextName}' for kind '${p.kind}'.`,
  "loom.resource-api-args": (p: { name: unknown; takes: unknown; got: unknown }) =>
    `'${p.name}' takes ${p.takes || "no argument"}, and the call passes ${p.got} argument(s).`,
  "loom.resource-api-args#optional": (p: { name: unknown }) =>
    `'${p.name}' names its row by its first argument, and the value passed may be absent. Test it first: 'if x != null { … }', or make it required.`,
  "loom.resource-api-unserved": (p: { name: unknown; apiName: unknown }) =>
    `resource '${p.name}' binds api '${p.apiName}', but no backend deployable serves it, ` +
    `so its address cannot be derived.  Add 'serves: ${p.apiName}' to the deployable that hosts it.`,
  "loom.resource-api-ambiguous-server": (p: {
    name: unknown;
    apiName: unknown;
    length: unknown;
    servers: unknown;
  }) =>
    `resource '${p.name}' binds api '${p.apiName}', which ${p.length} deployables serve ` +
    `(${p.servers}).  The caller's address would be ambiguous — ` +
    `have exactly one deployable serve it.`,
  "loom.resource-api-self-call": (p: { name: unknown; rName: unknown; apiName: unknown }) =>
    `deployable '${p.name}' wires resource '${p.rName}', which binds api '${p.apiName}' that ` +
    `'${p.name}' itself serves.  Call the context directly instead — it is already in-process.`,
  "loom.resource-index-non-state": (p: { label: unknown; kind: unknown }) =>
    `${p.label}: \`index:\` needs a relational table to sit on, so it is only valid on a \`kind: state\` binding (this is \`kind: ${p.kind}\`).`,
  "loom.resource-index-unknown-entity": (p: {
    label: unknown;
    entity: unknown;
    contextName: unknown;
  }) =>
    `${p.label}: \`index:\` targets '${p.entity}', which is not an aggregate or contained part in context '${p.contextName}'.`,
  "loom.resource-index-unknown-column": (p: {
    label: unknown;
    entity: unknown;
    col: unknown;
    suggestion?: unknown;
  }) =>
    `${p.label}: \`index:\` references '${p.entity}.${p.col}', but '${p.col}' is not a field on '${p.entity}'.` +
    didYouMean(p.suggestion),
  "loom.resource-index-no-column": (p: {
    label: unknown;
    entity: unknown;
    col: unknown;
    why: unknown;
  }) =>
    `${p.label}: \`index:\` references '${p.entity}.${p.col}', which has no column to index — ${p.why}.  Remove it from the list.`,
  "loom.config-key-unknown": (p: {
    label: unknown;
    key: unknown;
    sourceType: unknown;
    suggestion?: unknown;
  }) =>
    `${p.label}: config key '${p.key}' is not recognised by sourceType '${p.sourceType}', so no adapter would read it.` +
    didYouMean(p.suggestion),
  "loom.config-key-type": (p: { label: unknown; key: unknown; expected: unknown }) =>
    `${p.label}: config key '${p.key}' expects ${p.expected}.`,
  "loom.config-key-required": (p: { label: unknown; name: unknown; sourceType: unknown }) =>
    `${p.label}: required config key '${p.name}' (sourceType '${p.sourceType}') is missing.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/workflow-checks.ts
  // ----------------------------------------------------------------------
  "loom.resource-verb-invalid": (p: {
    location: unknown;
    resourceName: unknown;
    verb: unknown;
    resourceKind: unknown;
    verbs: unknown;
  }) =>
    `${p.location}: '${p.resourceName}.${p.verb}(...)' — '${p.verb}' is not a valid verb for a ${p.resourceKind} resource.  Available: ${p.verbs}.`,
  "loom.resource-verb-invalid#api-bound": (p: {
    location: unknown;
    resourceName: unknown;
    verb: unknown;
    apiName: unknown;
  }) =>
    `${p.location}: '${p.resourceName}.${p.verb}(...)' — '${p.resourceName}' is bound to the in-system api '${p.apiName}', so its client is derived from that api's operations and has no raw '${p.verb}' verb (an api has the operations it routes; \`has routes(of: …)\` writes every route of a subdomain).  Call one of the operations of '${p.apiName}' by its id instead (e.g. '${p.resourceName}.<operationId>(...)'), or bind the resource to a 'storage' (an external HTTP endpoint) to call it by raw verb.`,
  "loom.resource-verb-invalid#list-read": (p: {
    location: unknown;
    resourceName: unknown;
    verb: unknown;
    apiName: unknown;
    listName: unknown;
  }) =>
    `${p.location}: '${p.resourceName}.${p.verb}(...)' — api '${p.apiName}' has no operation '${p.verb}'.  The list read is \`${p.resourceName}.${p.listName}()\`.`,
  "loom.resource-read-gate-placement": (p: { workflow: unknown; resource: unknown }) =>
    `workflow '${p.workflow}' reads '${p.resource}', which \`policy { read ${p.resource} requires … }\` ` +
    `gates; a gated resource is read from a queryHandler or commandHandler, where the gate runs ` +
    `ahead of the read (a workflow's \`on(…)\` reactor has no caller to check). Move the read into a handler.`,
  "loom.resource-op-unlisted": (p: { name: unknown; source: unknown; resource: unknown }) =>
    `'${p.source}' uses resource '${p.resource}', which deployable '${p.name}' hosts it without: ` +
    `'${p.resource}' is not in its 'resources:' list, so '${p.name}' has no connection to it.  ` +
    `Add '${p.resource}' to the 'resources:' of '${p.name}'.`,
  "loom.resource-op-outside-workflow": (p: {
    location: unknown;
    resourceName: unknown;
    verb: unknown;
  }) =>
    `resource operation '${p.resourceName}.${p.verb}(...)' is only available inside a workflow body or a command/query handler body — no backend has the resource client in scope anywhere else, a domainService or a workflow 'function' included (.NET/Java/Phoenix fail codegen outright; TS/Python emit an unimported helper call). Found in ${p.location}; move the call into a workflow and have this member work on the value it produces.`,

  "loom.api-status-command-code": (p: {
    name: unknown;
    record: unknown;
    code: unknown;
    created: unknown;
  }) =>
    `api '${p.name}' declares 'httpStatus ${p.record} -> ${p.code}' for the record '${p.record}' that one of its routes sends. A route's success status can only be ${p.created} (Created) or a redirect (301, 302, 303, 307, 308) whose reply names a \`header "Location"\`; every other route answers 200, or 204 without a result body. Write 'httpStatus ${p.record} -> ${p.created}' or drop the line.`,
  "loom.api-status-command-code#redirect-location": (p: {
    name: unknown;
    record: unknown;
    code: unknown;
    label: unknown;
  }) =>
    `api '${p.name}' declares 'httpStatus ${p.record} -> ${p.code}', a redirect, but route '${p.label}' sends '${p.record}' with no \`header "Location"\` in its reply. A redirect names its target: bind a result field to it (\`reply { url: header "Location" }\`).`,
  "loom.deployable-clause-misplaced": (p: { name: unknown; clause: unknown }) =>
    `Deployable '${p.name}' serves no pages, so '${p.clause}:' has no effect. Write it on the deployable that renders the ui.`,
  "loom.deployable-clause-misplaced#auth": (p: { name: unknown }) =>
    `Frontend deployable '${p.name}' declares 'auth: required', which only a backend enforces. Write 'auth: ui' to give the app its sign-in.`,
  "loom.deployable-clause-misplaced#contexts": (p: { name: unknown }) =>
    `Frontend deployable '${p.name}' lists 'contexts:', but it hosts none: it reads its contexts through the backend it 'targets:'. Remove the clause.`,
  "loom.deployable-clause-misplaced#origins": (p: { name: unknown }) =>
    `Frontend deployable '${p.name}' lists 'origins:', but only a backend sends the redirects they allow. Write them on the backend.`,
  "loom.deployable-origin": (p: { name: unknown; origin: unknown }) =>
    `deployable '${p.name}' lists origin "${p.origin}", which is not an origin. Write the scheme and host, and the port if any, with no path: "https://shop.example".`,
  "loom.api-status-error-code": (p: { name: unknown; record: unknown; code: unknown }) =>
    `api '${p.name}' answers the error '${p.record}' with ${p.code}. An error's status is from 400 to 599.`,
  "loom.api-status-duplicate": (p: { api: unknown; record: unknown }) =>
    `api '${p.api}' has two 'httpStatus ${p.record}' lines, and only the last applies. Remove one.`,
  "loom.api-status-unknown": (p: { name: unknown; record: unknown }) =>
    `api '${p.name}' declares 'httpStatus ${p.record} -> …', but '${p.record}' is neither an error record this api can return nor a record one of its routes sends. Name an 'error' record (or a stdlib error such as NotFound) to set its status, or the command record of a route ('route POST "/x" send Ctx.${p.record}') to declare 201.`,

  // --- the M-T9.56 drain of `ddd-validator.ts` ----------------------------
  "loom.api-from-removed": (p: { name: unknown; sub: unknown }) =>
    `api '${p.name}' names its subdomain with 'from ${p.sub}', which is not part of the language. Write 'api ${p.name} has routes(of: ${p.sub})', and give each context of '${p.sub}' 'has handlers'.`,

  // ----------------------------------------------------------------------
  // src/macros/expander.ts
  // ----------------------------------------------------------------------
  "loom.capability-shadowed-by-macro": (p: { name: unknown }) =>
    `capability '${p.name}' has the name of a built-in macro, and 'has ${p.name}' always runs the macro, ` +
    `so this capability is never applied.  Rename it.`,
  "loom.capability-shadowed-by-macro#planned": (p: { name: unknown }) =>
    `capability '${p.name}' takes the name of a stdlib macro planned after version 1, and 'has ${p.name}' ` +
    `will run the macro once it ships.  Rename it.`,
  "loom.capability-event-sourced": (p: {
    aggregate: unknown;
    capability: unknown;
    member: unknown;
  }) =>
    `Capability '${p.capability}' brings '${p.member}', which needs a stored row, and aggregate '${p.aggregate}' ` +
    `is event-sourced (\`persistedAs: eventLog\`): it has only its event stream.  Apply '${p.capability}' to the ` +
    `aggregates that store a row instead of to '${p.aggregate}' or to its whole context.`,
  "loom.capability-host-invalid": (p: { name: unknown; hostKind: unknown }) =>
    `Capability '${p.name}' can only be applied to an aggregate or context (got '${p.hostKind}').  ` +
    "A capability is a pure mixin over domain state, not a UI or API concern.",
  "loom.storage-files-shared": (p: { storage: unknown; deployables: unknown }) =>
    `Deployables ${p.deployables} keep files in the same storage '${p.storage}', so uploads ` +
    `that are never put on a row are not cleaned up there: no deployable can see whether a row ` +
    `of another holds a file.  Give each deployable its own \`storage\` for files.`,
} satisfies Record<string, MessageEntry>;
