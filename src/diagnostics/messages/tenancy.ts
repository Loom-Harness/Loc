// The `tenancy` family of the diagnostic-message catalog: multi-tenant isolation and the tenant context.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = [
  "tenancy",
  "tenant",
  "tenantless",
  "cross",
  "shareable",
  "share",
  "access",
  "partnership",
] as const;

export const messages = {
  "loom.tenant-moved": (p: { agg: unknown; body: unknown; field: unknown }) =>
    `${p.body} of '${p.agg}' assigns '${p.field}', the tenant the row belongs to. A row stays ` +
    `with the tenant it was created in: remove the assignment, and create the row in the other tenant instead ` +
    `(\`with currentTenant = … { … }\` in a handler).`,
  "loom.tenant-moved#stamp": (p: { agg: unknown; event: unknown; field: unknown }) =>
    `the \`stamp ${p.event}\` of '${p.agg}' sets '${p.field}', the tenant the row belongs to. A row belongs to the ` +
    `tenant it is created in, and stays with it: remove the assignment, and create the row in the other tenant ` +
    `instead (\`with currentTenant = … { … }\` in a handler).`,
  "loom.tenant-field-collision": (p: { name: unknown }) =>
    `aggregate '${p.name}' is tenant data, so 'tenantOwned' gives it a field 'tenant': the tenant a row belongs to. ` +
    `Rename this member, or delete it if it means the row's own tenant.`,
  "loom.tenancy-test-tenant-key-unknown": (p: { key: unknown }) =>
    `an \`in { … }\` line takes \`tenant: <seeded tenant label>\` and \`reason: "…"\`, each once; \`${p.key}\` is not one of them.`,
  "loom.tenancy-test-tenant-context-placement": (p: { test: unknown }) =>
    `test '${p.test}': an \`in { … }\` line sets the operating tenant of a \`test e2e\` against a backend; ` +
    `it has no meaning in any other test.`,
  "loom.tenancy-test-tenant-no-tenancy": (p: { test: unknown }) =>
    `test '${p.test}': \`in { tenant }\` needs a system with a tenant registry.`,
  "loom.tenancy-test-tenant-missing": (p: { test: unknown }) =>
    `test '${p.test}': an \`in { … }\` line names its tenant: \`in { tenant: <seeded tenant name> }\`.`,
  "loom.tenancy-test-tenant-unknown": (p: { test: unknown; tenant: unknown; registry: unknown }) =>
    `test '${p.test}': \`in { tenant: ${p.tenant} }\` names no tenant: no \`let ${p.tenant}\` is bound above the line, and no row ` +
    `of the \`seed\` block of registry '${p.registry}' is labelled \`${p.tenant}\` (\`${p.registry} ${p.tenant} { id: "…", … }\`) with a literal \`id\`, or several are.`,
  // ----------------------------------------------------------------------
  // src/language/validators/seed.ts
  // ----------------------------------------------------------------------
  "loom.tenancy-source-unknown": (p: { deployable: unknown; word: unknown }) =>
    `deployable '${p.deployable}': \`tenant: ${p.word} "…"\` is not a source.  Write \`user.<claim>\`, ` +
    `\`header "<name>"\` or \`path "<param>"\`.`,
  "loom.tenancy-source-needs-auth": (p: { deployable: unknown; source: unknown }) =>
    `deployable '${p.deployable}' takes its tenant from a ${p.source}, which only names the tenant: the name ` +
    `must pass the tenant-switch gate (membership, share record, registry rung), so the deployable needs ` +
    `\`auth: required\`.`,
  "loom.tenancy-source-no-tenancy": (p: { deployable: unknown }) =>
    `deployable '${p.deployable}' declares \`tenant:\` but the system declares no tenancy.  Add a tenant ` +
    `registry, or remove the clause.`,
  "loom.tenancy-claim-disagreement": (p: {
    deployable: unknown;
    claim: unknown;
    first: unknown;
    firstClaim: unknown;
  }) =>
    `deployable '${p.deployable}' names its tenant by \`tenant: user.${p.claim}\`, but deployable ` +
    `'${p.first}' names it by \`tenant: user.${p.firstClaim}\`.  A tenancy reads one token claim: ` +
    `name the same claim on both.`,
  "loom.tenancy-source-frontend": (p: { deployable: unknown }) =>
    `deployable '${p.deployable}' is not a backend, so it has no request to name a tenant: ` +
    `\`tenant:\` belongs on the backend deployable.`,
  "loom.tenancy-tenant-missing": (p: { deployable: unknown; claim: unknown }) =>
    `deployable '${p.deployable}' serves tenant data but declares no \`tenant:\`.  Say how a request ` +
    `names its tenant: \`tenant: user.${p.claim}\` (the token claim), \`tenant: header "x-tenant"\` or ` +
    `\`tenant: path "tenant"\`.`,
  "loom.tenancy-registry-remote-unsupported": (p: {
    deployable: unknown;
    registry: unknown;
    context: unknown;
  }) =>
    `deployable '${p.deployable}' names a tenant per request but does not host the tenant registry ` +
    `'${p.registry}': a tenant cannot be looked up in another deployable.  Add context '${p.context}' to its ` +
    `\`contexts:\`, or serve the tenant data from the deployable that hosts it.`,
  "loom.tenancy-nobody-enters": (p: { deployable: unknown; source: unknown; registry: unknown }) =>
    `deployable '${p.deployable}' takes its tenant from \`tenant: ${p.source}\`, which only names a tenant, ` +
    `and nothing here lets a caller into one, so every request into a tenant would answer 403.  Let members in ` +
    `(\`tenancy using ${p.registry} { membership using … }\`), let a rule read every tenant ` +
    `(\`allow on ${p.registry} when …\`), or take the tenant from the token (\`tenant: user.<claim>\`).`,
  "loom.tenancy-registry-remote-unsupported#closable": (p: {
    deployable: unknown;
    registry: unknown;
  }) =>
    `deployable '${p.deployable}' serves tenant data but does not host the tenant registry ` +
    `'${p.registry}', which is \`softDeletable\`: it could not see that a tenant was closed and would go on ` +
    `serving it.  Host the registry's context here, or drop \`is softDeletable\` from '${p.registry}'.`,
  "loom.tenancy-registry-remote-unsupported#block": (p: {
    deployable: unknown;
    registry: unknown;
    context: unknown;
    home: unknown;
  }) =>
    `deployable '${p.deployable}' hosts context '${p.context}', which enters a tenant with ` +
    `\`with currentTenant = … { }\`, but not the tenant registry '${p.registry}': it could not tell whether that ` +
    `tenant exists.  Move '${p.context}' to the deployable that hosts '${p.home}', or, in a listener, ` +
    `declare the event \`is tenantOwned\`: the listener then runs in the event's tenant and needs no block.`,
  "loom.tenancy-registry-remote-unsupported#loop": (p: {
    deployable: unknown;
    owner: unknown;
    registry: unknown;
    context: unknown;
  }) =>
    `${p.owner} lists every tenant (\`${p.registry}.all()\`), and deployable '${p.deployable}' runs it ` +
    `without hosting the tenant registry.  Host context '${p.context}' there too, or move the workflow ` +
    `to a deployable that does.`,
  "loom.cross-tenant-emit-unpartnered": (p: { event: unknown; registry: unknown }) =>
    `'${p.event}' is raised in another tenant, which only a partner tenant may do, and the tenancy names no ` +
    `partners: every such emit would be refused.  Write \`partnership using <Aggregate>(manage: …)\` in the ` +
    `\`tenancy using ${p.registry} { … }\` block.`,
  "loom.tenant-compare-unfollowed#repeated": (p: { where: unknown; compare: unknown }) =>
    `\`${p.compare}\` in ${p.where} compares tenants: the compare asks whether there is a tenant, and a side that ` +
    `calls something would run twice.  Bind it first: \`let tenant = …\`, then compare \`tenant\`.`,
  "loom.tenant-compare-unfollowed#inside": (p: { where: unknown; compare: unknown }) =>
    `\`${p.compare}\` in ${p.where} compares tenants inside a value the condition computes, so a missing tenant ` +
    `could make the condition true.  Ask for each side beside the condition (\`tenant != null and …\`), or test the ` +
    `rows with \`any(…)\` or \`all(…)\`.`,
  "loom.tenant-compare-unfollowed#carried": (p: { where: unknown; compare: unknown }) =>
    `\`${p.compare}\` in ${p.where} compares whole value objects that hold a tenant: two that name no tenant would be ` +
    `equal.  Compare their fields one by one.`,
  "loom.cross-tenant-write": (p: { where: unknown; what: unknown; row: unknown }) =>
    `'${p.what}' in ${p.where} writes '${p.row}', which was read with \`ignoring tenantOwned\` and may ` +
    `belong to any tenant.  The clause widens the read only.  Write it inside that row's tenant: ` +
    `\`with currentTenant = ${p.row}.tenant { … }\`.`,
  "loom.cross-tenant-write#unnamed": (p: { where: unknown; what: unknown }) =>
    `'${p.what}' in ${p.where} removes a row that was read with \`ignoring tenantOwned\` and may ` +
    `belong to any tenant.  The row is an expression, so its tenant cannot be checked.  Give it a ` +
    `name with \`if let\` or \`for … in …\`, and remove it inside its tenant: ` +
    `\`with currentTenant = <row>.tenant { … }\`.`,
  "loom.cross-tenant-write#bound-outside": (p: { where: unknown; what: unknown }) =>
    `'${p.what}' in ${p.where} removes, inside a tenant block, a row bound outside it, which may ` +
    `belong to another tenant than the block.  The row is an expression, so its tenant cannot be ` +
    `checked.  Give it a name with \`if let\` or \`for … in …\`, or read it inside the block.`,
  "loom.cross-tenant-rung-ungated": (p: { source: unknown }) =>
    `\`${p.source}\`: the registry rung lets the callers it admits into every tenant, so it ` +
    `must say which callers: add \`when <condition on currentUser>\`.`,
  "loom.tenantless-tenant-work#create": (p: { reactor: unknown; event: unknown; what: unknown }) =>
    `${p.reactor} reacts to '${p.event}', which carries no tenant, and creates a '${p.what}' ` +
    `outside a tenant scope: the row has no tenant to belong to.  Wrap the work in ` +
    `\`with currentTenant = o.tenant { … }\` over the row whose tenant it is for.`,
  "loom.tenantless-tenant-work#emit": (p: { reactor: unknown; event: unknown; what: unknown }) =>
    `${p.reactor} reacts to '${p.event}', which carries no tenant, and raises the tenant event ` +
    `'${p.what}' outside a tenant scope, where it would carry no tenant.  Raise it inside ` +
    `\`with currentTenant = o.tenant { … }\`, or make it a shared event (drop its \`is tenantOwned\`).`,
  "loom.tenantless-tenant-work#send": (p: { reactor: unknown; event: unknown; what: unknown }) =>
    `${p.reactor} reacts to '${p.event}', which carries no tenant, and sends '${p.what}' outside ` +
    `a tenant scope.  Send it inside \`with currentTenant = o.tenant { … }\`.`,
  "loom.tenantless-tenant-work#send-extern": (
    p: Record<"reactor" | "event" | "what" | "operation", unknown>,
  ) =>
    `${p.reactor} reacts to '${p.event}', which carries no tenant, and sends '${p.what}'.  That calls the hand-written ` +
    `operation '${p.operation}', which may raise a tenant's event: write it in the model, or call one that is.`,
  "loom.tenantless-tenant-work#read": (p: { reactor: unknown; event: unknown; what: unknown }) =>
    `${p.reactor} reacts to the shared event '${p.event}' and reads '${p.what}' outside a ` +
    `tenant scope: with no tenant the read matches nothing.  Read it under \`ignoring tenantOwned\` ` +
    `(every tenant's rows), or inside \`with currentTenant = o.tenant { … }\`.`,
  "loom.tenant-loop-placement": (p: { owner: unknown; var: unknown; registry: unknown }) =>
    `${p.owner}: 'for ${p.var} in ${p.registry}.all()' lists every tenant, so it runs only in a reaction ` +
    `that has no tenant: to a timer tick, or to a shared event.  This body runs in one caller's tenant.`,
  "loom.tenant-loop-field": (p: { var: unknown; read: unknown; registry: unknown }) =>
    `'for ${p.var} in ${p.registry}.all()' gives each tenant's id only, and the body reads '${p.read}'.  ` +
    `Read '${p.var}.id', and load the row inside \`with currentTenant = ${p.var}.id { … }\` when you need more.`,
  "loom.cross-tenant-event-raised": (p: { event: unknown; place: unknown }) =>
    `'${p.place}' raises the shared event '${p.event}', which carries no tenant.  A shared event is ` +
    `raised only by its timer, a shared aggregate, or a reaction to another shared event — never ` +
    `from tenant data; mark it \`is tenantOwned\` to give it the raising row's tenant.`,
  "loom.cross-tenant-event-raised#unjoined": (p: Record<"event" | "place" | "context", unknown>) =>
    `'${p.place}' raises the shared event '${p.event}', which carries no tenant.  A shared event is ` +
    `raised only by its timer, a shared aggregate, or a reaction to another shared event.  Context ` +
    `'${p.context}' belongs to no tenancy, so every aggregate in it is shared: raise '${p.event}' in an ` +
    `operation of one, and call that operation here.`,
  // `joined`: the event's context belongs to a tenancy, so the event can be a tenant's.
  "loom.cross-tenant-event-raised#in-tenant": (
    p: Record<"event" | "place", unknown> & { joined: boolean },
  ) =>
    `'${p.place}' raises the shared event '${p.event}' inside a \`with currentTenant = … { }\` block, where it ` +
    `works for one tenant, and a shared event carries no tenant.  Raise it outside the block` +
    `${p.joined ? ", or mark it `is tenantOwned` to give it that tenant" : ""}.`,
  "loom.cross-tenant-event-ui#masked": (p: { ui: unknown; event: unknown; field: unknown }) =>
    `ui '${p.ui}' listens to the shared event '${p.event}', whose field '${p.field}' is masked.  A ` +
    `shared event is broadcast to every signed-in browser at once, so no caller's mask can apply: drop ` +
    `\`mask unless\` from '${p.field}', or leave the field off the event.`,
  "loom.share-create-ungated": (p: { source: unknown; aggregate: unknown; record: unknown }) =>
    `\`${p.source}\` grants write on '${p.aggregate}' through '${p.record}', so creating a ` +
    `'${p.record}' row grants write.  Every \`create\` of '${p.record}' must require that the ` +
    `creator may write the shared row: \`requires exists ${p.aggregate} for write as x where ` +
    `x.id == <param>\`.`,
  // ----------------------------------------------------------------------
  // Reference admission — src/ir/validate/checks/ref-scope-checks.ts
  // ----------------------------------------------------------------------
  "loom.tenancy-root-create-ungated": (p: { registry: unknown; create: unknown }) =>
    `'${p.registry}.${p.create}' founds a new tenant and nothing ` +
    `gates it, so any signed-in caller could found a tenant.  Gate it in the create's header ` +
    `(\`create(…) requires <condition on currentUser> { … }\`; for a create that \`has crud\` ` +
    `writes, \`has crud(requires: <Policy>)\`), or with \`policy { write ${p.registry} requires … }\`.`,
  "loom.tenancy-ref-unresolvable": (p: {
    owner: unknown;
    field: unknown;
    target: unknown;
    context: unknown;
    targetContext: unknown;
  }) =>
    `'${p.owner}.${p.field}' references the tenant-scoped aggregate '${p.target}' of context ` +
    `'${p.targetContext}', which has no table beside '${p.context}': the write cannot check that the ` +
    `referenced row belongs to the caller's tenant, so any id is stored as given.  Move the ` +
    `reference into '${p.targetContext}' beside '${p.target}', or reference shared or ` +
    `registry data instead, or declare the field \`unchecked\` (\`${p.field}: ${p.targetContext}.${p.target} id unchecked\`) to store ` +
    `the id as given.  (An error under \`enforcement: denyByDefault\`; a warning under ` +
    `\`enforcement: opt\`.)`,
  "loom.tenancy-ref-unresolvable#unreachable": (p: {
    owner: unknown;
    field: unknown;
    target: unknown;
    context: unknown;
    targetContext: unknown;
    deployable: unknown;
  }) =>
    `'${p.owner}.${p.field}' references '${p.targetContext}.${p.target}', which deployable '${p.deployable}' does not host: the save cannot check that the row exists and the caller may read it.  Host '${p.targetContext}' and '${p.context}' in one deployable, move the reference into '${p.targetContext}' beside '${p.target}', carry a value the model owns instead of the id, or declare the field \`unchecked\` (\`${p.field}: ${p.targetContext}.${p.target} id unchecked\`) to store the id as given.`,
  // ----------------------------------------------------------------------
  // `shareable` (D-SHARING) — src/macros/expander.ts and
  // src/ir/validate/checks/policy-scope-checks.ts
  // ----------------------------------------------------------------------
  "loom.shareable-no-tenancy": (p: { name: unknown }) =>
    `aggregate '${p.name}' is \`shareable\`, but the system declares no \`tenancy using <Registry>\` block: ` +
    `a share names its grantee by registry tenant, and visibility beyond one's tenant needs a tenant to start from.  ` +
    `Declare the tenancy, or drop \`has sharing\`.`,
  "loom.shareable-no-share": (p: { name: unknown; share: unknown }) =>
    `aggregate '${p.name}' is \`shareable\`, but its context has no share aggregate '${p.share}' with a \`revoke\` ` +
    `operation, so nobody can share a row and \`allow share on ${p.name}\` gates nothing.  Write \`has sharing\` ` +
    `on '${p.name}' to add it, or drop \`is shareable\`.`,
  "loom.share-partners-not-partnership": (p: {
    name: unknown;
    partners: unknown;
    registry: unknown;
  }) =>
    `aggregate '${p.name}' is shared with \`partners: ${p.partners}\`, but '${p.partners}' is not the tenancy's ` +
    `partnership: two tenants are partners by the rows of the aggregate \`partnership using\` binds.  Write ` +
    `\`partnership using ${p.partners}(manage: <permission>)\` in the \`tenancy using ${p.registry} { … }\` block, or ` +
    `drop \`partners:\` to share inside the tenant.`,
  "loom.shareable-not-tenant-owned": (p: { name: unknown }) =>
    `aggregate '${p.name}' is \`shareable\` but not \`tenantOwned\`: its rows are already visible to every ` +
    `caller, so a share opens nothing.  Add \`is tenantOwned\`, or drop \`has sharing\`.`,
  // ----------------------------------------------------------------------
  // `tenantMembership` — src/macros/stdlib/tenantMembership/tenantMembership.ts
  // ----------------------------------------------------------------------
  "loom.tenant-membership-no-tenancy": (p: { name: unknown }) =>
    `aggregate '${p.name}' is a \`tenantMembership\`, but the system declares no \`tenancy using <Registry>\` block: ` +
    `a membership is one row per tenant the user belongs to, and without a tenancy there is no tenant to hold it in.  ` +
    `Declare the tenancy and bind it there (\`membership using ${p.name}(manage: <permission>)\`), or drop \`tenantMembership\`.`,
  "loom.tenant-membership-not-bound": (p: { name: unknown; registry: unknown }) =>
    `aggregate '${p.name}' applies \`tenantMembership\` by hand.  Membership is a binding of the tenancy: write ` +
    `\`membership using ${p.name}(manage: <permission>)\` in the \`tenancy using ${p.registry} { … }\` block, and drop \`has tenantMembership\` from the aggregate.`,
  "loom.tenant-membership-not-tenant-owned": (p: { name: unknown }) =>
    `aggregate '${p.name}' is bound by \`membership using\` but is not tenant data: a membership belongs to one tenant, ` +
    `and erasing a user fans out across those tenants.  Put '${p.name}' in a \`has multitenancy\` context, or add \`is tenantOwned\` to it.`,
  "loom.tenant-membership-invite-ttl": (p: { name: unknown }) =>
    `\`membership using ${p.name}(inviteTtl: …)\` must be at least 1: it is the number of days a pending membership ` +
    `stays bindable by its invitee's first verified sign-in.`,
  "loom.tenant-membership-no-manage": (p: { name: unknown }) =>
    `aggregate '${p.name}' is a \`tenantMembership\` with no \`manage\`: inviting, re-roling and removing members ` +
    `is gated by a named permission that roles grant.  Write \`membership using ${p.name}(manage: <permission>)\` in the \`tenancy using … { … }\` block, and grant ` +
    `that permission to the roles that manage members in \`roles { … }\`.`,
  "loom.tenant-membership-erase-gate": (p: {
    workflow: unknown;
    member: unknown;
    where: unknown;
    gate: unknown;
  }) =>
    `workflow '${p.workflow}' erases a person's '${p.member}' rows in every tenant.  It runs as the system ` +
    `principal, whose claims are all absent, and ${p.where} is gated by \`requires ${p.gate}\`, which refuses it: ` +
    `no row would be erased.  Admit it in that gate: \`requires currentUser.isSystem or …\`.`,
  "loom.tenant-membership-user-fields": (p: { name: unknown; missing: unknown }) =>
    `aggregate '${p.name}' is a \`tenantMembership\`, but the \`user { … }\` block has no ${p.missing}: a member is ` +
    `invited by e-mail, the invite binds on the first request whose token carries that e-mail, verified, and ` +
    `managing members is gated by a permission.  Declare \`email: string\`, \`emailVerified: bool\` (the ` +
    `\`email_verified\` claim) and \`permissions: string[]\` in \`user { … }\`.`,
  // ----------------------------------------------------------------------
  // `partnership` — src/macros/stdlib/partnership/partnership.macro.ts
  // ----------------------------------------------------------------------
  "loom.partnership-no-tenancy": (p: { name: unknown }) =>
    `aggregate '${p.name}' is a \`partnership\`, but the system declares no \`tenancy using <Registry>\` block: ` +
    `a partnership joins two tenants, and without a tenancy there are none.  Declare the tenancy, or drop the partnership.`,
  "loom.partnership-not-bound": (p: { name: unknown; registry: unknown }) =>
    `aggregate '${p.name}' applies \`partnership\` by hand.  A partnership is a binding of the tenancy: write ` +
    `\`partnership using ${p.name}(manage: <permission>)\` in the \`tenancy using ${p.registry} { … }\` block, and drop \`has partnership\` from the aggregate.`,
  "loom.partnership-not-tenant-owned": (p: { name: unknown }) =>
    `aggregate '${p.name}' is bound by \`partnership using\` but is not \`tenantOwned\`: a partnership is one row ` +
    `in each of the two tenants.  Add \`is tenantOwned\` to '${p.name}'.`,
  // The registry marker the `tenancy using` block writes — src/macros/expander.ts
  "loom.tenant-registry-authored": (p: { name: unknown }) =>
    `aggregate '${p.name}' applies \`tenantRegistry\` by hand.  The registry is named by the ` +
    `tenancy: write \`tenancy using ${p.name} { … }\` in its subdomain, and drop ` +
    `\`is tenantRegistry\` — the block writes the marker on its registry.`,
  // ----------------------------------------------------------------------
  // The built-in `AccessRecord` — src/macros/expander.ts
  // ----------------------------------------------------------------------
  "loom.access-record-builtin": (p: { name: unknown }) =>
    `'${p.name}' is written \`is accessRecord\`, but the access record is built in: \`AccessRecord\` exists ` +
    `in the tenancy registry's context wherever the registry rung lets a caller switch into a foreign tenant, and ` +
    `the switch gate writes it.  Drop the declaration and gate its read: \`policy { read AccessRecord requires … }\`.`,
  "loom.share-host-bypass": (p: {
    deployable: unknown;
    projection: unknown;
    aggregate: unknown;
    context: unknown;
  }) =>
    `deployable '${p.deployable}': projection '${p.projection}' reads the shareable aggregate ` +
    `'${p.aggregate}', but '${p.deployable}' does not host its context '${p.context}' — the read ` +
    `would query the table directly, past the share rules (and the rest of its read scope) that ` +
    `only its host applies.  Host the projection on the deployable that serves '${p.context}', ` +
    `or read '${p.aggregate}' through that deployable's api.`,
  // ----------------------------------------------------------------------
  // src/language/validators/inheritance.ts
  // ----------------------------------------------------------------------
  // The tenant registry's id IS the tenant identity, so the signup loop starts
  // by creating a registry row.  No create path means the first tenant can
  // never exist — a bootstrap that cannot start, which is not obvious from the
  // model and was not reported.
  "loom.tenant-registry-not-constructible": (p: { name: unknown }) =>
    `'${p.name}' is the tenant registry ('tenancy using ${p.name}') but nothing can ` +
    `create one: it declares no 'create', no workflow saves one, and no seed names it, so the ` +
    `generated API is read-only. A tenant's claim value IS a ${p.name} row's id, so with no way ` +
    `to create one the first tenant can never exist. Add 'has crud' (or declare a 'create') ` +
    `to open the signup loop, or seed the registry if tenants are provisioned out of band.`,

  // ----------------------------------------------------------------------
  // src/language/validators/structural.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `structural.ts` -------------------------------
  "loom.cross-aggregate-entity-part": (p: { name: unknown; ownerName: unknown }) =>
    `Entity part '${p.name}' belongs to aggregate '${p.ownerName}'; cross-aggregate references must go through the root: use '${p.ownerName} id'.`,
  "loom.cross-aggregate-entity-part#construct": (p: {
    where: unknown;
    name: unknown;
    ownerName: unknown;
  }) =>
    `${p.where} constructs '${p.name} { … }', an entity part of aggregate '${p.ownerName}'. ` +
    `An entity part is built only inside the aggregate that owns it — outside it there is nothing to hold it: ` +
    `call an operation on '${p.ownerName}' that adds the part, passing its fields as plain parameters (from a 'commandHandler'; a workflow sends its command).`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/several-tenancies-checks.ts
  // ----------------------------------------------------------------------
  "loom.tenancy-crossing": (p: {
    where: unknown;
    tenancy: unknown;
    name: unknown;
    target: unknown;
    other: unknown;
  }) =>
    `${p.where} (tenancy '${p.tenancy}') refers to '${p.name}' of context '${p.target}' (tenancy ` +
    `'${p.other}').  Data of one tenancy means nothing in another: move '${p.name}' to a subdomain without a ` +
    `tenancy, where both may use it, or exchange it through an event or an api call of a shared context.`,
  "loom.tenancy-crossing#shared": (p: {
    where: unknown;
    name: unknown;
    target: unknown;
    other: unknown;
  }) =>
    `${p.where} belongs to no tenancy, so every tenancy shares it, but it refers to '${p.name}' of context ` +
    `'${p.target}' (tenancy '${p.other}').  Move '${p.name}' to a subdomain without a tenancy, join the context ` +
    `to '${p.other}' (\`has multitenancy(${p.other})\`), or move it into that tenancy's subdomain.`,
  "loom.tenancy-crossing#api-call": (p: {
    resource: unknown;
    context: unknown;
    tenancy: unknown;
    api: unknown;
    other: unknown;
  }) =>
    `resource '${p.resource}' lets context '${p.context}' (${p.tenancy}) call api '${p.api}', which serves data ` +
    `of tenancy '${p.other}'.  The caller's tenant is no tenant there: call an api of a shared context, or ` +
    `exchange the data through a shared event.`,
  "loom.tenancy-deployable-several": (p: { deployable: unknown; tenancies: unknown }) =>
    `deployable '${p.deployable}' hosts contexts of several tenancies (${p.tenancies}).  A deployable serves one ` +
    `tenancy: split it, one deployable per tenancy.  A context in a subdomain without a tenancy may be hosted by any.`,
  "loom.tenancy-deployable-several#gateway": (p: { deployable: unknown; tenancies: unknown }) =>
    `gateway '${p.deployable}' gathers apps of several tenancies (${p.tenancies}).  A signed-in tab works in one ` +
    `tenant: declare one gateway per tenancy.`,
  "loom.tenancy-deployable-several#ui": (p: { ui: unknown; tenancies: unknown }) =>
    `ui '${p.ui}' reads data of several tenancies (${p.tenancies}).  A signed-in tab works in one tenant: declare ` +
    `one ui per tenancy.`,
  "loom.tenancy-deployable-several#api": (p: { api: unknown; tenancies: unknown }) =>
    `api '${p.api}' reaches contexts of several tenancies (${p.tenancies}), and a deployable serves one: declare ` +
    `one api per tenancy.`,
  "loom.tenancy-owned-unjoined": (p: {
    kind: unknown;
    name: unknown;
    context: unknown;
    registries: unknown;
    first: unknown;
  }) =>
    `${p.kind} '${p.name}' is \`tenantOwned\`, but context '${p.context}' belongs to no tenancy and the system ` +
    `declares several (${p.registries}), so nothing says whose tenant owns it.  Join the context to one: ` +
    `\`context ${p.context} has multitenancy(${p.first})\`.`,
  "loom.tenancy-shared-tenant-context": (p: { context: unknown; registries: unknown }) =>
    `context '${p.context}' belongs to no tenancy, but it reads or sets 'currentTenant'.  With several ` +
    `tenancies (${p.registries}) the id could name a row of either registry.  Join the context to one ` +
    `(\`has multitenancy(…)\`), or drop the read: shared data has no tenant.`,
  "loom.tenancy-binding-elsewhere": (p: {
    kind: unknown;
    name: unknown;
    registry: unknown;
    context: unknown;
  }) =>
    `${p.kind} '${p.name}' of tenancy '${p.registry}' is declared in context '${p.context}', which does not ` +
    `belong to that tenancy.  Move it into the tenancy's subdomain, or join its context: ` +
    `\`has multitenancy(${p.registry})\`.`,
  "loom.tenancy-source-no-tenancy#shared": (p: { deployable: unknown }) =>
    `deployable '${p.deployable}' declares \`tenant:\`, but every context it hosts is shared, so it serves no ` +
    `tenancy and a request to it names no tenant.  Remove the clause.`,
  "loom.tenancy-claim-shared": (p: {
    claim: unknown;
    deployable: unknown;
    tenancy: unknown;
    first: unknown;
    firstTenancy: unknown;
  }) =>
    `deployables '${p.first}' (tenancy '${p.firstTenancy}') and '${p.deployable}' (tenancy '${p.tenancy}') both ` +
    `read their tenant from \`user.${p.claim}\`, and one claim cannot be the id of two registries.  Give each ` +
    `tenancy a claim of its own, \`<claim>: ${p.tenancy} id?\`, and name it in '${p.deployable}': ` +
    `\`tenant: user.<claim>\`.`,

  // ----------------------------------------------------------------------
  // src/language/validators/tenancy.ts
  // ----------------------------------------------------------------------
  "loom.tenancy-join-unknown": (p: { registry: unknown; known: unknown }) =>
    `\`has multitenancy(${p.registry})\` names no tenancy of this system (registries: ${p.known}). Name the registry of a \`tenancy using <Registry>\` block, or write \`has multitenancy\`.`,
  "loom.tenancy-join-missing": (p: { context: unknown; registries: unknown; first: unknown }) =>
    `context '${p.context}' writes \`has multitenancy\`, but the system declares several tenancies ` +
    `(${p.registries}).  Name the one it joins: \`has multitenancy(${p.first})\`.`,
  "loom.tenancy-block-duplicate": (p: { name: unknown }) =>
    `subdomain '${p.name}' declares more than one \`tenancy using\` block.  A subdomain owns at most one ` +
    `tenancy: keep one block and move every entry into it.`,
  "loom.tenancy-block-registry-elsewhere": (p: { registry: unknown; subdomain: unknown }) =>
    `\`tenancy using ${p.registry}\` sits in subdomain '${p.subdomain}', but '${p.registry}' is declared in ` +
    `another subdomain.  The block lives in the subdomain that owns the registry: move it there.`,
  "loom.tenancy-entry-kind": (p: { kind: unknown; kinds: unknown }) =>
    `\`${p.kind} using …\` is not a tenancy binding.  A \`tenancy using\` block takes ${p.kinds}.`,
  "loom.tenancy-entry-duplicate": (p: { kind: unknown }) =>
    `\`${p.kind} using …\` appears twice in one \`tenancy using\` block.  A tenancy has one ${p.kind}: keep one entry.`,
  "loom.tenancy-entry-unknown-aggregate": (p: { kind: unknown; name: unknown }) =>
    `\`${p.kind} using ${p.name}\` names no aggregate of this system.  The entry binds an aggregate ` +
    `the author declares: declare '${p.name}', or name an existing one.`,
  "loom.tenant-context-surface#member": (p: { shape: unknown }) =>
    `'${p.shape}' is not an operating-scope read: 'currentTenant' is the id of the tenant this ` +
    `request operates in, and takes no member.  The principal's own claims stay on 'currentUser'.`,
  "loom.tenant-context-surface#frontend":
    `'currentTenant' is read inside a 'ui' — the operating scope exists only in backend ` +
    `code, where each backend's auth middleware resolves it through the fail-closed ` +
    `'x-tenant-context' switch gate.  A frontend has no switch gate; read 'currentUser' there, or ` +
    `move the read into the operation / stamp that needs it.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/ui-framework-checks.ts — the two LiveView
  // component-HOISTING collisions (§18 emitter sentinels).  Both used to be a
  // bare `throw new Error` in `liveview-emit.ts`, raised mid-generate on a
  // `.ddd` that had just validated `0 error(s), 0 warning(s)`.
  // ----------------------------------------------------------------------
  // The tenancy half of the `ignoring` surface, and the one that is
  // categorically different from its siblings: bypassing `softDeletable`
  // widens a read to rows the caller's own tenant already owns, bypassing the
  // tenant filter drops the isolation boundary itself.  A WARNING, not an
  // error — the deliberate platform-admin cross-tenant report is a real,
  // supported shape — but an unconditional one: it does not consult
  // `auth { enforcement: }` (an explicit `opt` mode gates nothing, and
  // `requires true` satisfies `denyByDefault` while leaking exactly as hard).
  "loom.tenancy-filter-bypass": (p: {
    site: unknown;
    ctxName: unknown;
    aggName: unknown;
    dropped: unknown;
    clause: unknown;
    stays: unknown;
  }) =>
    `${p.site} on aggregate '${p.ctxName}.${p.aggName}' bypasses ${p.dropped}, so the ` +
    `generated query carries NO tenant predicate and returns rows from every tenant, ` +
    `whichever tenant the caller operates in. ${p.stays} If that cross-tenant read is ` +
    `deliberate (a platform-admin report), gate it behind an explicit platform-admin ` +
    `'requires' and keep it off tenant-facing APIs; otherwise drop '${p.clause}' from the ` +
    `'ignoring' clause. No 'auth { enforcement: }' mode restores the filter — ` +
    `'enforcement: opt' checks nothing and 'requires true' satisfies ` +
    `'enforcement: denyByDefault' while still leaking.`,
  // A tenant-scoped fold row is keyed and read by the event's tenant; a
  // shared event carries none, so one fold cannot mix them.
  // A query-time projection reads its `from <Projection>` source through the
  // raw-table query path, which carries no fold read scope.
  "loom.tenancy-workflow-mixed-hosts": (p: {
    ctx: unknown;
    name: unknown;
    live: unknown;
    frozen: unknown;
  }) =>
    `context '${p.ctx}' holds workflow '${p.name}' and is hosted by both deployable ` +
    `'${p.live}' and deployable '${p.frozen}', whose platform is frozen: '${p.frozen}' keys a ` +
    `workflow instance by its correlation key alone and reads it across tenants, and the two ` +
    `share one migration chain, so neither would be scoped. Host '${p.ctx}' on one of them.`,
  "loom.tenancy-projection-over-scoped-workflow": (p: {
    name: unknown;
    ctxName: unknown;
    source: unknown;
  }) =>
    `projection '${p.name}' in context '${p.ctxName}' reads the instance rows of workflow ` +
    `'${p.source}', which belong to one tenant each, through a read that applies no tenant ` +
    `filter — every tenant's rows would be answered. Read them through the workflow's instance ` +
    `routes or \`${p.source}.instances()\`, or fold the events into a projection.`,
  "loom.tenancy-projection-over-scoped-fold": (p: {
    name: unknown;
    ctxName: unknown;
    source: unknown;
  }) =>
    `Projection '${p.ctxName}.${p.name}' reads the tenant-scoped folded projection '${p.source}' ` +
    `with 'from ${p.source}', but a query-time projection reads its source's rows without the ` +
    `fold's tenant scope, so every tenant would read every other tenant's rows. Read the folded ` +
    `projection itself ('GET /projections/<name>' or a page QueryView over it), which applies ` +
    `the tenant scope, or fold the aggregate values into it directly.`,
  // A gate on shared data has no tenant to read the caller's role in.
  "loom.tenancy-tenantless-gate": (p: { name: unknown; site: unknown; read: unknown }) =>
    `\`${p.site}\` gates the shared aggregate '${p.name}' on '${p.read}', but '${p.name}' is ` +
    `read by every tenant: no tenant frames a request on it, so the caller's role in a tenant and the ` +
    `operating tenant would admit or refuse them by whichever tenant the request arrived in. Gate it ` +
    `on the token's permissions instead (\`currentUser.permissions.contains(…)\`).`,
  "loom.tenancy-tenantless-gate#workflow": (p: { name: unknown; read: unknown }) =>
    `The read gate of workflow '${p.name}' reads '${p.read}', but a \`create\` of '${p.name}' ` +
    `starts from a tick or a shared event, so some of its instances belong to no tenant and ` +
    `the caller's role in a tenant or the operating tenant cannot decide who reads them. Gate it on ` +
    `the token's permissions instead (\`currentUser.permissions.contains(…)\`).`,
  "loom.tenancy-tenantless-gate#registry-create": (p: {
    registry: unknown;
    create: unknown;
    read: unknown;
  }) =>
    `'${p.registry}.${p.create}' founds a new tenant and its gate reads '${p.read}', but no tenant ` +
    `exists yet: the caller holds no role in it and does not operate in it.  Gate the create ` +
    `on the token's permissions instead (\`requires currentUser.permissions.contains(…)\`).`,
  "loom.tenancy-tenantless-gate#dead-letter": (p: { site: unknown; read: unknown }) =>
    `\`${p.site}\` gates the dead letters on '${p.read}', but a shared event on a durable ` +
    `channel, or a reaction to a tick or a shared event, has no tenant, so a delivery parked ` +
    `there belongs to no tenant and the ` +
    `caller's role in a tenant or the operating tenant cannot decide who reads it. Gate the dead ` +
    `letters on the token's permissions instead (\`currentUser.permissions.contains(…)\`).`,
  // Tenant-less (shared) data is read by every tenant, so an id it holds into tenant
  // data would show one tenant's row to every other tenant.
  "loom.tenancy-tenantless-ref": (p: {
    kind: unknown;
    owner: unknown;
    field: unknown;
    target: unknown;
  }) =>
    `The shared ${p.kind} '${p.owner}' is read by every tenant, but its field '${p.field}' ` +
    `references the tenant-owned aggregate '${p.target}', so every tenant would see another tenant's ` +
    `'${p.target}' ids. Move the reference into tenant data (a \`tenantOwned\` aggregate or a ` +
    `tenant event), or reference the registry or other shared data instead.`,
  "loom.tenancy-tenantless-ref#subtype": (
    p: Record<"kind" | "owner" | "field" | "target" | "subtypes", unknown>,
  ) =>
    `The shared ${p.kind} '${p.owner}' is read by every tenant, but its field '${p.field}' ` +
    `references '${p.target}', and a '${p.target}' can be a row of the tenant-owned ${p.subtypes}, so every ` +
    `tenant would see another tenant's ids. Move the reference into tenant data (a \`tenantOwned\` ` +
    `aggregate or a tenant event), or reference the registry or other shared data instead.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/tenancy-checks.ts
  // ----------------------------------------------------------------------
  "loom.tenant-context-gate-unmet#no-auth": (p: { ctx: unknown; dep: unknown }) =>
    `context '${p.ctx}' reads 'currentTenant', but deployable '${p.dep}' hosts it ` +
    `without 'auth: required' (and a 'user { … }' block) — the operating scope is resolved by ` +
    `the auth middleware's fail-closed 'x-tenant-context' switch gate, and a deployable with no ` +
    `auth has no gate: the read would be an unvalidated caller-submitted value.  Add ` +
    `'auth: required' to '${p.dep}'.`,
  "loom.tenancy-registry-duplicate": (p: { registry: unknown; subdomains: unknown }) =>
    `two tenancies name a registry '${p.registry}' (subdomains ${p.subdomains}).  A context joins a tenancy by ` +
    `its registry's name (\`has multitenancy(${p.registry})\`), so each registry needs a name of its own: rename one.`,
  "loom.tenancy-claim-type-mismatch": (p: {
    claimField: unknown;
    claimType: unknown;
    registryName: unknown;
  }) =>
    `the claim 'user.${p.claimField}' names the tenant, a row of '${p.registryName}', but it is typed ` +
    `'${p.claimType}'.  Declare it as '${p.claimField}: ${p.registryName} id'.`,
  "loom.tenant-owned-without-tenancy": (p: { name: unknown; sysName: unknown }) =>
    `aggregate '${p.name}' implements 'tenantOwned' but system '${p.sysName}' ` +
    `declares no 'tenancy using <Registry>' block.  Add the tenancy ` +
    `declaration, or drop 'is tenantOwned'.`,
  "loom.tenancy-registry-event-sourced-unsupported": (p: { name: unknown }) =>
    `aggregate '${p.name}' is the tenancy registry and is \`persistedAs: eventLog\`: an event-stream read is not scoped to the caller's tenant, so it would answer every tenant's registry entry to any signed-in caller.  Store the registry as state (drop \`persistedAs: eventLog\` and the \`apply\` blocks).`,
  "loom.tenant-owned-partial-hierarchy": (p: { base: unknown; owned: unknown; shared: unknown }) =>
    `Of the subtypes of '${p.base}', ${p.owned} 'tenantOwned' and ${p.shared} not, so a read of '${p.base}' would mix tenant data with shared data. ` +
    `Write 'is tenantOwned' on '${p.base}', or on no subtype.`,
  "loom.tenancy-registry-marked": (p: { name: unknown; owned: unknown }) =>
    `aggregate '${p.name}' is the tenancy registry (named in ` +
    `'tenancy using ${p.name}') and must not be marked ` +
    `${p.owned} — the registry is ` +
    `self-keyed: each row is a tenant, not tenant data.  Drop the marker, or, when a ` +
    `\`has multitenancy\` context applies it, move the registry to a context of its own.`,
} satisfies Record<string, MessageEntry>;
