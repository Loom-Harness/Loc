# IDDD_Samples (SaaSOvation) in Loom: spike findings

Upstream: `VaughnVernon/IDDD_Samples` (Java, read-only clone). In scope: all of `iddd_agilepm`, the tenant/user/group/role domain of `iddd_identityaccess`, and the forum part of `iddd_collaboration`, which is event-sourced. Calendar/CalendarEntry and the identity REST/notification-log plumbing are out of scope.

## Summary

- **Counts:** 269 upstream items classified: 229 of the 260 distinct `assert*`/`throw` guards plus 40 of the 41 structural and behavioural elements, with 32 wire-only items excluded. Language gaps are counted separately in "Gaps vs target language". **243 FITS / 3 EXTERN / 20 WORKAROUND / 3 MISSING.** The 32 excluded items are listed under "Wire differences".
- **Fit:** guards are almost all a clean fit. Field checks, non-null types, `when`/`precondition`, and the 14 "same tenant" asserts, which tenancy's reference admission replaces entirely.
- **Where the fit is weak:**
  - Cross-aggregate rules (the 7 "same product"/"post of this forum" guards) can only sit in a workflow, and the generated API also exposes the raw operation routes that bypass them.
  - Part mutation: tasks are rebuilt with fresh ids on every change.
  - Writing into another or a new tenant is impossible today (provisioning, registration).
- **Generated code:**
  - 348 files (translation) / 376 files (redesign). All six node projects typecheck clean (`tsc --noEmit` = 0 errors), but only after one rename.
  - **Defect:** an event field named `type` generates uncompilable TS (TS1117/TS2300 in agilepm).
  - **Defect:** the faithful translation compiles with **silently dead cross-deployable reactors** (no channel, no diagnostic).
- **Redesign:** the idiomatic version (default-deny auth, Scrum permissions, RabbitMQ channels, `versioned`, `auditable`) is 1268 code lines vs 1152, i.e. *longer*: it adds guarantees, it removes nothing. The largest real quality gains over the original are tenant-from-token isolation, default-deny authorization (upstream agilepm/collaboration authorize nothing), and agilepm's lost-update protection.

Files: `spikes/iddd/model.ddd` (idiomatic redesign, the current model), `spikes/iddd/translation/model.ddd` (faithful translation), `spikes/iddd/kernel.ddd` (shared-kernel VOs, imported by both).

## Mapping table

### Guards (260 distinct `assertArgument*` / `assertState*` / `throw` sites)

Every guard in scope was extracted, each `file + message` once (`grep` over the domain packages), and classified by rule:

| Class | Count | Loom construct |
|---|---|---|
| FITS | 219 | Non-null field/param types (wire schema + constructor); `check` field rules and VO `invariant`s (length, range, regex: `FullName`, `EmailAddress`, `Telephone`, `PostalAddress`, `BusinessPriorityRatings` 1..9); `when` gates (409) and `precondition`s (422) for state rules; aggregate `invariant`s (release/sprint dates, invitation dates, enablement window, internal-group-name format); tenantOwned **reference admission** for all 14 "same tenant" asserts, and the tenant stamp for all "tenantId must be provided". |
| WORKAROUND | 8 | See below. 7 are cross-aggregate rules moved into a `workflow` `precondition`. |
| EXTERN | 1 | Group recursion (`GroupMemberService.isMemberGroup`) → `commandHandler AddGroupToGroup … extern`. |
| MISSING | 1 | `TenantProvisioningService`: provision into the new tenant. |
| Wire (excluded) | 31 | Id-VO format/length (`ProductId` ≤36, `TaskId` ≤8, …): Loom ids are server-generated typed UUIDs. Password, authentication and authorization-service guards: delegated to OIDC. |

Per file:

| Upstream file | Guards | FITS | WORKAROUND | EXTERN | MISSING | Wire (excluded) |
|---|---|---|---|---|---|---|
| `iddd_identityaccess/.../domain/model/access/AuthorizationService.java` | 4 | 0 | 0 | 0 | 0 | 4 |
| `iddd_identityaccess/.../domain/model/access/Role.java` | 10 | 10 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/discussion/DiscussionDescriptor.java` | 2 | 2 | 0 | 0 | 0 | 0 |
| `iddd_collaboration/.../domain/model/forum/Discussion.java` | 7 | 7 | 0 | 0 | 0 | 0 |
| `iddd_collaboration/.../domain/model/forum/Forum.java` | 13 | 11 | 2 | 0 | 0 | 0 |
| `iddd_collaboration/.../domain/model/forum/Post.java` | 7 | 7 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/AuthenticationService.java` | 3 | 0 | 0 | 0 | 0 | 3 |
| `iddd_identityaccess/.../domain/model/identity/ContactInformation.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/EmailAddress.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/Enablement.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/FullName.java` | 5 | 5 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/Group.java` | 12 | 10 | 1 | 1 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/GroupMember.java` | 4 | 4 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/InvitationDescriptor.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/PasswordService.java` | 1 | 0 | 0 | 0 | 0 | 1 |
| `iddd_identityaccess/.../domain/model/identity/Person.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/PostalAddress.java` | 10 | 10 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/RegistrationInvitation.java` | 9 | 9 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/Telephone.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/Tenant.java` | 8 | 8 | 0 | 0 | 0 | 0 |
| `iddd_identityaccess/.../domain/model/identity/TenantId.java` | 1 | 0 | 0 | 0 | 0 | 1 |
| `iddd_identityaccess/.../domain/model/identity/TenantProvisioningService.java` | 1 | 0 | 0 | 0 | 1 | 0 |
| `iddd_identityaccess/.../domain/model/identity/User.java` | 9 | 5 | 0 | 0 | 0 | 4 |
| `iddd_identityaccess/.../domain/model/identity/UserDescriptor.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/Product.java` | 13 | 12 | 1 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/ProductBacklogItem.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/ProductDiscussion.java` | 5 | 5 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/ProductId.java` | 2 | 0 | 0 | 0 | 0 | 2 |
| `iddd_agilepm/.../domain/model/product/backlogitem/BacklogItem.java` | 25 | 23 | 2 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/backlogitem/BacklogItemDiscussion.java` | 5 | 5 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/backlogitem/BacklogItemId.java` | 2 | 0 | 0 | 0 | 0 | 2 |
| `iddd_agilepm/.../domain/model/product/backlogitem/BusinessPriority.java` | 1 | 1 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/backlogitem/BusinessPriorityRatings.java` | 4 | 4 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/backlogitem/EstimationLogEntry.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/backlogitem/Task.java` | 11 | 11 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/backlogitem/TaskId.java` | 2 | 0 | 0 | 0 | 0 | 2 |
| `iddd_agilepm/.../domain/model/product/release/Release.java` | 11 | 10 | 1 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/release/ReleaseId.java` | 2 | 0 | 0 | 0 | 0 | 2 |
| `iddd_agilepm/.../domain/model/product/release/ScheduledBacklogItem.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/sprint/CommittedBacklogItem.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/sprint/Sprint.java` | 12 | 11 | 1 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/product/sprint/SprintId.java` | 2 | 0 | 0 | 0 | 0 | 2 |
| `iddd_agilepm/.../domain/model/team/Member.java` | 6 | 6 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/team/MemberChangeTracker.java` | 3 | 3 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/team/ProductOwnerId.java` | 3 | 0 | 0 | 0 | 0 | 3 |
| `iddd_agilepm/.../domain/model/team/Team.java` | 7 | 7 | 0 | 0 | 0 | 0 |
| `iddd_agilepm/.../domain/model/team/TeamMemberId.java` | 3 | 0 | 0 | 0 | 0 | 3 |
| `iddd_agilepm/.../domain/model/tenant/TenantId.java` | 2 | 0 | 0 | 0 | 0 | 2 |

Non-FITS guards:

| Upstream guard | Class | Loom | 
|---|---|---|
| `forum/Forum.java`: `assertArgumentEquals(aPost.forumId(), forumId(), "Not a post of this forum.");` | WORKAROUND | cross-aggregate rule as a workflow precondition; the raw operation route bypasses it |
| `forum/Forum.java`: `assertArgumentTrue(isModeratedBy(aModerator), "Not the moderator of this forum.");` | WORKAROUND | workflow precondition; raw Post.alterPostContent route bypasses it |
| `identity/Group.java`: `assertArgumentFalse(aGroupMemberService.isMemberGroup(aGroup, toGroupMember()), "Group recurrsion.");` | EXTERN | recursive group membership: commandHandler AddGroupToGroup extern |
| `identity/Group.java`: `assertArgumentTrue(aUser.isEnabled(), "User is not enabled.");` | WORKAROUND | workflow precondition (needs the User loaded); raw Group route bypasses it |
| `identity/TenantProvisioningService.java`: `throw new IllegalStateException(` | MISSING | provisioning writes into the NEW tenant; Loom stamps the caller's tenant (organizationContext switch is "coming") |
| `product/Product.java`: `assertArgumentEquals(productId(), aBacklogItem.productId(), "The backlog item must belong to product.");` | WORKAROUND | cross-aggregate rule as a workflow precondition; the raw operation route bypasses it |
| `product/backlogitem/BacklogItem.java`: `assertArgumentEquals(aRelease.productId(), productId(), "Release must be of same product.");` | WORKAROUND | cross-aggregate rule as a workflow precondition; the raw operation route bypasses it |
| `product/backlogitem/BacklogItem.java`: `assertArgumentEquals(aSprint.productId(), productId(), "Sprint must be of same product.");` | WORKAROUND | cross-aggregate rule as a workflow precondition; the raw operation route bypasses it |
| `product/release/Release.java`: `assertArgumentEquals(productId(), aBacklogItem.productId(), "Must have same products.");` | WORKAROUND | cross-aggregate rule as a workflow precondition; the raw operation route bypasses it |
| `product/sprint/Sprint.java`: `assertArgumentEquals(productId(), aBacklogItem.productId(), "Must have same products.");` | WORKAROUND | cross-aggregate rule as a workflow precondition; the raw operation route bypasses it |

"Raw operation route bypasses it" is checked, not assumed. `api AgilePMApi has scaffoldApi(of: AgilePM)` serves `POST /api/backlog_items/{id}/commit_to` (`agile-pm-api/backlogItem.routes.ts`, route `commitToBacklogItem`). That route loads, calls `commitTo`, and saves. It never loads the Sprint and never checks the product. Reference admission only proves the sprint is in the caller's tenant. Making the operation `private` is refused (`loom.workflow-private-operation`: "'BacklogItem.commitTo' is private.  Workflows can only call public operations."), so a workflow-only operation cannot be written.

### Structural and behavioural elements (41)

| Upstream element (file) | Loom construct | Class | Note |
|---|---|---|---|
| `Tenant` as the tenancy root (`identity/Tenant.java`) | `tenancy using Tenant` + `tenant: user.tenantId` on the deployables; Tenant is the registry | FITS | |
| Tenant activate/deactivate + events (`Tenant.java`) | operations + `published event` | FITS | |
| `RegistrationInvitation` + availability (`RegistrationInvitation.java`) | entity part `invitations` + `function isRegistrationAvailableThrough` + part invariants | FITS | |
| offer / redefine / withdraw invitation (`Tenant.java`) | `when active` operations, map-rebuild of the part list | FITS | Same part-rebuild caveat as Task, but invitations are keyed by `invitationId` |
| Unique tenant name, unique username / group / role per tenant (`iam.sql`) | `unique (name)`, `unique (tenantId, x)` | FITS | `loom.unique-missing-tenant-scope` warns on a bare `unique (username)` |
| `TenantProvisioningService` (tenant + admin user + role in the NEW tenant) | `workflow provisionTenant` | MISSING | A create stamps the caller's tenant; "can't set 'tenantId' — it's a server-owned (internal) field"; `with organizationContext.org = t.id { }` does not parse |
| Self-registration by invitation (`IdentityApplicationService.registerUser`) | `workflow registerUser` | MISSING | Only into the caller's own tenant. Anonymous registration is refused: `loom.anonymous-route-tenant-data` ("An anonymous caller has no tenant…") |
| `User` + `Person` + `ContactInformation` + `Enablement` (`identity/*.java`) | `User is tenantOwned` + kernel VOs | FITS | Person merged into User |
| Passwords, `AuthenticationService`, `PasswordService`, encryption | none: OIDC | Wire | Not functionality Loom should own (target-language: "The identity provider's job", not planned) |
| Group add/remove user/group + events, internal-group event suppression (`Group.java`) | operations + `if !isInternalGroup { emit }` | FITS | |
| Nested-group recursion check (`GroupMemberService`) | `commandHandler AddGroupToGroup extern`, `AssignGroupToRole extern` | EXTERN | Recursive traversal over repository reads isn't expressible |
| `IsUserInRole` / `isGroupMember` queries (`AuthorizationService`, `GroupMemberService`) | `queryHandler … extern` | EXTERN | Same reason |
| Role owns an internal Group (`Role.java`) | members held directly on Role | WORKAROUND | Aggregate-in-aggregate flattened; group nesting via extern |
| Role assignment events (enriched with name/email) | `published event UserAssignedToRole { … }` | FITS | |
| `Member` / `ProductOwner` / `TeamMember` hierarchy (`team/*.java`) | `abstract aggregate Member` + `extends`, `ownTable` | WORKAROUND | Operations on the abstract base are refused, so `changeEmailAddress`/`changeName`/`enable`/`disable` are duplicated on both subtypes. `unique` must sit on the base (`loom.unique-tpc-not-hierarchy-wide` warns) |
| `MemberChangeTracker` out-of-order protection | VO + `canChange*` functions | FITS | |
| `Team` (PO + members) | aggregate, `ProductOwner id?`, `TeamMember id[]` | FITS | |
| Identity→AgilePM ACL listeners (TeamMemberEnabler/Disabler/NameChanged/EmailChanged) | stateless reactors `on(e: Identity.X)` | FITS | Redesign: carried over a RabbitMQ channel. **Translation: never delivered** (see Papercuts P1) |
| `Product` + `ProductBacklogItem` ordering (`Product.java`) | part list + `reorderFrom` via map | FITS | Upstream `Set` semantics → `if !backlogItems.any(…)` guard |
| Product discussion protocol (request/start/fail/initiate) | operations + preconditions | FITS | |
| `TimeConstrainedProcessTracker` (discussion timeout with retries) | `timerSource` + `channel Ticks` + sweep workflow with `ignoring tenantOwned` | WORKAROUND | Retry count / total-retries-permitted not modelled; the sweep is a cross-tenant read (`loom.tenancy-filter-bypass` warns) |
| `BacklogItem` lifecycle (schedule, commit, uncommit, remove, status elevation, done/regress) | operations | FITS | |
| `BacklogItemDiscussion` VO | flattened into `discussionAvailability` + `discussionDescriptor` | WORKAROUND | VO default refused: `loom.create-param-required-omitted` "whose default is not a compile-time constant" |
| `Task` mutation via `task(id).changeStatus(…)` | rebuild `tasks := tasks.map(t => … ? Task { … } : t)` | WORKAROUND | "Cannot assign 'task.status': 'task' is a `let` binding… changing a part or record selected into a local is not supported yet". The rebuild **regenerates the part id** (`Task._create({ id: Ids.newTaskId(), … })`), so every task edit deletes and reinserts the row |
| `TaskId` (generated, 8 chars) | caller-supplied `taskKey` | WORKAROUND | A part literal takes no `id` ("'P' has no field 'id'"), and there is no UUID/id generator intrinsic |
| `EstimationLogEntry` nested in Task | moved to a root-level part keyed by `taskKey` | WORKAROUND | Entity in entity is a parse error; `+=` through a selected part and list `+` are refused ("Operator '+' has incompatible operand types: left is 'L[]', right is 'L[]'") |
| `StoryPoints` enum with per-constant values | `function pointValue() = match { storyPoints == Zero => 0, … }` | FITS | Type-pattern arms refused: "'Zero' is a value of enum 'StoryPoints', not a type… use the predicate form" |
| `BusinessPriority*` + `BusinessPriorityCalculator` | VOs + `domainService` over `BacklogItems.all(OutstandingForProduct(p))` | FITS | |
| `Release` / `Sprint` + scheduled/committed parts | aggregates + parts | FITS | |
| `Forum` / `Discussion` / `Post` event-sourced (`EventStore*Repository`) | `persistedAs: eventLog` + `apply(e)` | FITS | |
| Typed ids between ES aggregates (`ForumId`, `DiscussionId`, `PostId`) | `string` fields | WORKAROUND | `loom.target-unsupported`: "references the tenantOwned 'Forum'… cannot check at write time… Persist this aggregate relationally" |
| Collaborator subclasses (Author/Creator/Moderator/Owner/Participant) | one `published valueobject Collaborator` | FITS | Upstream subclasses are type tags only |
| `CollaboratorService` (identity REST ACL user→Collaborator) | fabricated `Collaborator { identity, name: "", emailAddress: "" }` | WORKAROUND | Could likely be a `resource kind: api` call in the reaction; not attempted |
| `CreateExclusiveDiscussion` command + idempotent exclusive-forum lookup | reaction `on(e: Products.ProductCreated)` | FITS | Event, not a command (principle 11: a command never crosses a deployable); redelivery deduped by the consumer inbox |
| `DiscussionStarted` → AgilePM `initiateDiscussion` | reaction + `criterion ProductByDiscussionInitiation` | FITS | `if let owner = e.exclusiveOwner` refused (`loom.iflet-bad-source`), so the reaction correlates via a criterion |
| ES events across deployables | redesign: relay workflow re-emits `DiscussionStartedNotice` | WORKAROUND | `loom.target-unsupported`: "event-sourced aggregate 'Discussion' (emits 'DiscussionStarted', which a broker-bound channel carries)… compiles but does not behave" |
| Event `occurredOn` (every `DomainEvent`) | explicit `occurredOn: datetime` field + `now()` | WORKAROUND | No event metadata readable by a consumer |
| Named factories (`registerUser`, `provision`, `planBacklogItem`) | unnamed `create` + workflows | WORKAROUND | `loom.named-lifecycle-dropped`: "the named `create provision` reaches no backend… Only the canonical (unnamed) `create` is emitted" |
| Notification log + RabbitMQ exchange (all events published) | `channel … carries:` + `channelSource` (redesign) | FITS | Only declared events are published (an open-host feed of every event is not generated) |
| Repository finders (`productOfDiscussionInitiationId`, `allOutstandingProductBacklogItems`, …) | `criterion` + `Repo.all(C)` / `Repo.find(C)` | FITS | `find` inside a repository body is a parse error |
| Single-aggregate-per-transaction + eventual consistency (Sprint/BacklogItem via `BacklogItemCommitted`) | `transactional` workflow | FITS | Loom makes both sides atomic. This deliberately departs from Vernon's rule; it's defensible, but it is a design change |

Counting: the structural table has 24 FITS, 2 EXTERN, 12 WORKAROUND, 2 MISSING and 1 wire row (passwords). With the guards (219/1/8/1) that is 243/3/20/3. The guards' MISSING and the structural table's 2 MISSING give 3. The missing **workflow-only operation** is the language gap behind the 7 bypassable-precondition WORKAROUNDs and is listed under "Gaps vs target language", not counted again.

## Wire differences (adapter-bridgeable)

Excluded from the counts:
- Ids are server-generated UUIDs, not caller-built string VOs: 19 id-format guards.
- Errors are `problem+json` with 403/404/409/422, not `IllegalArgument`/`IllegalStateException`.
- OIDC bearer tokens replace `AuthenticationService`, `PasswordService`, `AuthorizationService` and the password rules of `User` (12 guards). Upstream exposes `GET /tenants/{t}/users/{u}/autenticatedWith/{password}`.
- The tenant comes from the token, not from the path or command (`/tenants/{tenantId}/…`, `aCommand.getTenantId()`).
- Events travel as CloudEvents on RabbitMQ, not upstream's `Notification` JSON on a RabbitMQ exchange or the `/notifications` REST log.
- Routes are `POST /api/<plural>/{id}/<op>` and `/api/workflows/<name>`, not application-service commands.
- AgilePM upstream has no HTTP API at all.

## Tenancy

What fits very well:
- `tenancy using Tenant` + `tenant: user.tenantId` + `is tenantOwned` replaces three things upstream does by hand:
  - The `TenantId` argument threaded through every repository method (`backlogItemOfId(tenantId, id)`).
  - The `tenantId` field and stamp on every aggregate.
  - The 14 distinct "must be of the same tenant" asserts. Reference admission probes every `X id` written by a save under the caller's read scope (`backlogItem.repository.ts` `save()`: `admit0..admitForeign0`). A foreign-tenant id is answered as a non-existent reference (23503 → 404/422). In the generated code every read carries `eq(tenantId, currentUser.operatingOrg)` (`read-scopes.ts`).
- Upstream gets its tenant from the client (`new TenantId(aCommand.getTenantId())`, `ProductApplicationService.java:60`; `@Path("/tenants/{tenantId}/…")` in `GroupResource`/`UserResource`). Loom takes it from the verified token.
- `unique (tenantId, x)` is nudged by `loom.unique-missing-tenant-scope`.
- Cross-tenant sweeps must be explicit: `loom.timer-tenant-read` refuses a timer reaction reading tenant data, and `ignoring tenantOwned` then warns `loom.tenancy-filter-bypass`.

What does not fit:
- **Writing into another tenant.** Provisioning a tenant with its admin user and role, and registering into a tenant by invitation, both need to act in an org other than the caller's. Today the created User/Role land in the *caller's* tenant (the platform admin's), silently. Writing `tenantId` is refused, and `with organizationContext.org = …` is a parse error. Target-language covers this ("The founder's membership", `with organizationContext.org = e.org { … }`: *coming*; anonymous intake into an org: *version 1*).
- **Event-sourced aggregates under tenancy** cannot hold typed `X id` references to each other (see table), so Forum/Discussion/Post links are strings without admission.
- **Roles and groups as tenant data vs claims.** Loom wants authorization from token claims (`currentUser.permissions`), while upstream's Identity context *is* the IdP. The redesign keeps Identity's Role/Group aggregates as domain data and gates the API with permissions. The two are not connected: assigning `ScrumProductOwner` in Identity does not grant `agilepm.scrumProductOwner` in the token. That join is IdP configuration, outside Loom. Target-language's per-org `roles { }` catalogue and `has membership` are *coming*.

## Gaps vs target language

Each WORKAROUND/MISSING checked against `docs/target-language.md` (its "When" column):

| Gap | target-language row | When |
|---|---|---|
| Workflow-only operations; raw routes bypass cross-aggregate rules | `api X { route … }`: "unfold and delete a line to stop serving it"; `api X from` goes away | coming |
| Provision / register into another or a new tenant | `with organizationContext.org = … { }`, "The founder's membership" | coming |
| Anonymous registration into a tenant | anonymous intake via org-less row + `with organizationContext.org` | version 1 |
| Role/Group membership as tenant data | `roles { }` catalogue, `has membership` | coming |
| Assign through a selected part (`task.status := …`), part identity kept | none | not covered |
| Entity nested in an entity; list `+` | none (only "Parts are contained and saved with their aggregate", today/changing) | not covered |
| Value-object field default | none | not covered |
| Operations on an abstract base | "Abstract aggregates, `extends`, TPC / TPH" | today, changing (no mention of base behaviour) |
| Event metadata (`occurredOn`) | "Event tenancy … per-message envelope metadata" (org only) | coming (org only; no time) |
| Id generator for parts / caller keys | none | not covered |
| Typed ids between event-sourced aggregates under tenancy | "Event sourcing: `persistedAs: eventLog` on aggregates and workflows alike" | coming (doesn't address refs) |
| ES events on a broker channel (node) | none | not covered |
| ES `create` route cannot be gated (`loom.default-deny-es-create-ungateable`) | "`X.create(…)` on an event-sourced aggregate: always runs the create action" | coming (gate not addressed) |
| Process tracker retries | "reaction … retries with backoff" (for api calls only) | coming (not for domain timeouts) |
| Named factories | "A named `create` …" in workflow start routes | coming (workflows only) |
| Group recursion / IsUserInRole (EXTERN) | none | not covered |
| `CollaboratorService` ACL | `resource … kind: api` in a reaction | coming |

## Loom papercuts

Exact diagnostic text where there was one.

**Defects (generated code or silent behaviour):**

- **P1. Cross-deployable reactors silently dead.** `on(e: Identity.UserAssignedToRole)` in the `agilepm` deployable, with Identity on `identity`, compiles. agilepm even gets an inbox-deduped handler (`teamMemberEnablerOnUserAssignedToRole`). But with no channel carrying the event, nothing ever delivers it: the identity side dispatches in-process only, and compose has no broker. `loom.channel-consumer-unwired` only fires for events a *channel* carries. A model that is wrong should be an error (principles §5), and this one isn't even a warning.
- **P2. An event field named `type` breaks the TS build.** `event BacklogItemTypeChanged { backlogItem: BacklogItem id, type: BacklogItemType }` emits `readonly type: "BacklogItemTypeChanged"; … readonly type: BacklogItemType;`, giving `products/events.ts(37,12): error TS2300: Duplicate identifier 'type'` plus TS1117 and TS2322 in `backlogItem.ts`/`workflows.ts` (16 lines of errors). Upstream's field is `type`; renamed to `itemType`. It should be refused as reserved or renamed on the wire.
- **P3. Part rebuild regenerates ids.** `tasks := tasks.map(t => … ? Task { … } : t)` renders `Task._create({ id: Ids.newTaskId(), … })` (`products/backlogItem.ts`), so the repository deletes the old row and inserts a new one on every task edit. Together with "no assignment through a selected part", parts have no stable identity under mutation.

**Misleading or contradictory guidance:**

- **P4.** `loom.tenancy-root-create-ungated` advises "Add `requires <condition on currentUser>` to the create". A header `requires` is then refused: "'requires' is not allowed on a create. A lifecycle action has no LOADED instance…". It has to be the first body statement. (`loom.default-deny-ungated` does say "FIRST STATEMENT of the body".)
- **P5.** `policy { write Forum requires … }` is spliced into the event-sourced `create`, where it is refused: `loom.target-unsupported` "a `requires` in an event-sourced `create` cannot be enforced on deployable 'collaboration'". Meanwhile `loom.default-deny-es-create-ungateable` says "there is no `requires` you could add". Net effect: `POST /api/forums|discussions|posts` serve **any authenticated caller** and bypass the `startDiscussion`/`postToDiscussion` rules (closed forum, closed discussion). Warning only.
- **P6.** `loom.reactor-gate-unsatisfiable` is a warning although it states every event "will be refused with 403". It is a certain failure, so it should be an error.
- **P7.** A workflow `requires` that is weaker than the `write` policy of an aggregate it mutates gets no diagnostic. `commitBacklogItemToSprint` requires `scrumTeamMember`, but `s.commit()` hits `write Sprint requires … scrumProductOwner`, so team members get 403 at runtime (found in generated `host/workflows.ts`; the redesign aligns the Sprint gate by hand).
- **P8.** Multi-file: subdomains declared at root level in an imported file break `on(e: Ctx.Event)` ("Could not resolve reference to EventDecl named 'Identity.UserAssignedToRole'"). A second `system` block is refused. Result: one 1.6k-line file.
- **P9.** `language.md` says `&&` chains and `precondition` narrow nulls, then lists them as not narrowing. In practice:
  - `precondition sprint != null` does not narrow.
  - An `if x != null { …; x := null }` block does not narrow, because the assignment kills it.
  - `.where(i => i.p != null)` does not narrow the element type.
  Every emit of an optional field therefore needs its own `if x != null { emit … }`.
- **P10.** A bare `Tenant.create(...)` statement in a workflow gives `loom.workflow-unknown-binding` "references unknown let-binding 'Tenant'". It needs `let t = Tenant.create(…)`.

**Naming:**

- **P11.** A context-local name is shadowed by another context's: `Discussion.create(...); d.id` in Forums resolved to the Products VO `Discussion` ("'id' is not a member of 'Discussion'"). Renamed to `DiscussionRef`.
- **P12.** Rule names are one namespace per owner ("Rule name 'cannotBeCreatedReady' is already used in 'Product' — invariants, field checks and preconditions share one rule namespace per owner"). Upstream repeats messages, so names had to be invented.
- **P13.** Rule names humanise badly: `taskNameMustBeProvidedAndAtMost100` becomes the message "Task name must be provided and at most100".
- **P14.** `operation archived` clashes with field `archived` ("reuses the name of the field"). `log` is a keyword.

**Other limits:**

- **P15.** `loom.integration-repository-call` in a context `test`: there it must be `Team.find(id)`, while workflows use `Teams.get(id)`. Two read spellings.
- **P16.** `loom.repo-unknown-read` "repository 'BacklogItems' has no method 'findAll'". Use `.all(Criterion(...))`.
- **P17.** `loom.iflet-bad-source` on `if let owner = e.exclusiveOwner` (an optional event field). `if let` only binds repository results.
- **P18.** `loom.workflow-create-missing-field` for ES `createdOn`/`changedOn` that the create body sets via `apply`. Needed `= now()` defaults.
- **P19.** Timer `every:` is rejected in favour of `cron:` ("'every:' … is cleanly cron-expressible").

## Files and generate results

| | Translation (`translation/model.ddd`) | Redesign (`model.ddd`) |
|---|---|---|
| Lines / code lines | 1519 / 1152 (+ kernel 37 / 28) | 1659 / 1268 (+ kernel) |
| `ddd parse` | 0 errors, 5 warnings | 0 errors, 5 warnings (3× `default-deny-es-create-ungateable`, `tenancy-filter-bypass`, `unique-tpc-not-hierarchy-wide`) |
| `ddd scaffold` | 4 extern hatch files (identity handlers) | same |
| `generate system` | 348 files, ~70 s | 376 files (+ keycloak, rabbitmq broker-init) |
| `tsc --noEmit` identity / agilepm / collaboration | 0 / 0 / 0 errors (agilepm had 16 error lines before the P2 rename) | 0 / 0 / 0 |

Upstream for scale: agilepm 11,194 Java lines, identityaccess 8,012, collaboration 8,693 (forum 3,239), plus common 12,264. The model does not cover calendars, the REST layer or the notification plumbing, so this is not a like-for-like ratio.

Generated output was written to the session scratchpad: `/tmp/claude-0/s/396253037709/scratchpad/spikes/iddd-out` (translation) and `/tmp/claude-0/s/396253037709/scratchpad/spikes/iddd-out2` (redesign).

## Idiomatic redesign

The current `model.ddd` (the translation is preserved in `translation/model.ddd`; `diff` = 174 changed lines):

1. **`auth { enforcement: denyByDefault, oidc { … } }`** + `permissions` per subdomain (`administerPlatform`, `administerTenant implies viewIdentity`, `scrumProductOwner implies scrumTeamMember`, `moderate implies collaborate`) + one `policy { read X / write X requires … }` block per context + a `requires` line per client-facing workflow.
   - **Why:** upstream authorizes nothing in agilepm/collaboration, and Loom's default-deny refuses to compile without a decision: 110 `loom.default-deny-ungated` errors on the first try.
   - **Result:** one policy block per context (3–10 lines) gates every operation of its aggregates; per-operation `requires` would have been ~80 lines.
   - **What felt wrong:**
     - The write gate also runs inside reactors, so each gate needs `currentUser.isSystem ||` (P6).
     - Event-sourced creates can't be gated at all (P5), so ES operations carry per-operation `requires`.
     - Dead-letter admin routes need their own `read/write DeadLetter` rules in each context that produces events.
2. **Channels.**
   - `IdentityEvents`, `ProductEvents` and `ForumEvents` (`delivery: queue, retention: work`) are bound by `channelSource` to `storage bus { type: rabbitmq }` and listed in each deployable's `channels:`.
   - **Why:** fixes P1, matches upstream RabbitMQ, and gives outbox + inbox + retry + dead-letter.
   - **Limit:** an event-sourced aggregate's event cannot ride a broker on node, hence the relay workflow `DiscussionStartedRelay` re-emitting `DiscussionStartedNotice`. That is boilerplate a user would not guess.
3. **`versioned`** on all relational aggregates. Adds `If-Match`/409 on every operation route (23 occurrences in `backlogItem.routes.ts`). Workflow routes take no `If-Match` (they check the loaded version only).
4. **`auditable`** on Product and BacklogItem: who and when, stamped. It is refused anywhere in an inheritance hierarchy, so not on Member.
5. **Fidelity fixes found while reviewing** (applied to both models): `unique (name)` on Tenant (from `iam.sql`), and `Set` semantics for `Product`/`Release`/`Sprint` backlog parts.

Considered and rejected:
- `crudish` / `scaffoldHandlers`: a generic `update` would bypass every lifecycle rule, and upstream has no CRUD.
- `scaffold` pages: no UI in scope.
- Command/query records: `api from` already derives request records, and records would add lines without adding rules.
- Replacing Identity's Role/Group with claims: out of the coordinator's "not IdP modelling" brief, and `roles { }` is not shipped.

Classification changes from the redesign:
- Identity→AgilePM listeners and DiscussionStarted → AgilePM go from "FITS but undelivered" to FITS.
- ES-events-over-broker is a new WORKAROUND.
- Nothing became shorter; the model gained 116 code lines (+10%), all of them guarantees that upstream lacks.

## Where Loom adds quality

### (a) Guarantees the original lacks or has only partly

Verified against the Java; items the original has somewhere are marked as such and not credited.

| Guarantee | Original | Loom (generated) | Credit |
|---|---|---|---|
| Tenant isolation from a trusted source | Tenant comes from the caller: `new TenantId(aCommand.getTenantId())` (`agilepm/application/product/ProductApplicationService.java:60`, `SprintApplicationService`), `@Path("/tenants/{tenantId}/users")` (`identityaccess/resource/UserResource.java:36`) with no authentication on the resource | Tenant from the verified token. Every read `AND tenant_id = operatingOrg` (`products/read-scopes.ts`), every write stamped, foreign references refused at save (`backlogItem.repository.ts` `admit*`) | **Yes** |
| Authorization | None in agilepm or collaboration (`grep isUserInRole\|authoriz` → no hits in `main`); identity REST resources have no `@RolesAllowed`/`SecurityContext` | Default-deny: every route either has a gate or is refused at compile time; 403 before load | **Yes** (redesign) |
| Lost-update protection | identityaccess: Hibernate `<version>` (`*.hbm.xml`), so already present. agilepm: an in-process `ReentrantLock` per tenant, taken only at `save` (`LevelDBBacklogItemRepository.java:130-151`, `LevelDBUnitOfWork.lock`). That gives no version check (load→save races lose updates) and no cross-process lock | `row_version` compare on every save (`ConcurrencyError` → 409) + `If-Match` with `versioned` | **agilepm only** |
| Database constraints | identityaccess: `iam.sql` uniques. agilepm: LevelDB, none | FKs, enum `CHECK`s, VO null-consistency `CHECK`, `unique (tenant_id, …)`, indexes (`migrations/contexts/Products/*.sql`) | **agilepm only** |
| Versioned migrations | Static `iam.sql` / `collaboration.sql`; agilepm none | Migration chain per context (`migrate add`, destructive-change gate) | **Yes** (modest) |
| Published contract | agilepm/collaboration: no HTTP API. identityaccess: JAX-RS, no schema | OpenAPI per deployable (`contracts/*.openapi.json`), zod validation at the boundary | **Yes** |
| Audit (who/when) | None | `auditable` on Product/BacklogItem | Yes, but opt-in |
| Outbox | **Present**: every event stored in the `EventStore` in the same unit of work, then published by `NotificationPublisher` (`agilepm/application/ApplicationServiceLifeCycle.java`, identity likewise) | `__outbox` + relay | **No** |
| Consumer idempotency | **Mostly present by design**: `MemberChangeTracker` timestamps, the exclusive-forum lookup (`ForumApplicationService.startExclusiveForumWithDiscussion`), `Set<CommittedBacklogItem>` | Generic `__inbox` dedupe per consumer | **No** (generic, but not new) |
| Invariants on every write | **Present**: asserts in every setter | `_assertInvariants()` after every op | **No** |
| Conformance probes / generated e2e | n/a | Available (`ddd conform`, `test e2e`) but **not exercised in this spike** | Not claimed |

### (b) Defects in the original

Found by doing the translation, **not** by a Loom diagnostic: no diagnostic pointed at an upstream defect.

1. `Team(TenantId, String, ProductOwner)` always throws a `NullPointerException` (`team/Team.java`). The constructor calls `setProductOwner` before `setTenantId`, and `setProductOwner` runs `assertArgumentEquals(this.tenantId(), …)`, where `tenantId()` is still null and `AssertionConcern.assertArgumentEquals` calls `anObject1.equals(...)`. Only the 2-arg constructor is used, in tests.
2. The "commit backlog item to sprint" use case is half-wired. `BacklogItem.commitTo(Sprint)` is called only from tests. `SprintApplicationService.commitBacklogItemToSprint` updates only the Sprint, and `RabbitMQBacklogItemCommittedListener` reacts to `BacklogItemCommitted`, which no production path raises. So in production a BacklogItem never becomes `COMMITTED`. Loom's `transactional` workflow forced both sides to be named in one place, which is how this surfaced.
3. Messages disagree with the rules they guard:
   - `Role.java`: `assertArgumentLength(aName, 1, 250, "Role name must be 100 characters or less.")`.
   - `Sprint.java`: the retrospective check says "The goals must be 5000 characters or less.".
   - `PostalAddress.java`: postal code 5..12 says "12 characters or less".
4. Tenant isolation, upstream style, is only as good as each caller (see (a)): a client that sends another `tenantId` reads and writes that tenant.

## Code review: original vs generated (BacklogItem slice)

The slice covers:
- the lifecycle rules (`commitTo`, the status transitions, marking done via `estimateTaskHoursRemaining`);
- the command "commit backlog item to sprint", end to end;
- tenancy, the event, and the schema.

| | Original (Java) | Loom |
|---|---|---|
| Domain | `BacklogItem.java` 693 + `Task.java` 303 + rest of the `backlogitem/` package (events, VOs) → 3,529 lines / 36 files | `.ddd`: BacklogItem aggregate 287 lines (230 code) + 20 event lines + 10-line workflow. Generated `products/backlogItem.ts` 466 |
| Persistence | `LevelDBBacklogItemRepository.java` 246 | `backlogItem.repository.ts` 225 (generated) + migration (generated) |
| Application / API | `SprintApplicationService` 51 + command 44; **no HTTP** | `backlogItem.routes.ts` 1,117 + workflow route in `host/workflows.ts` (generated) |
| Human-written | ≈ 4,000 lines | ≈ 260 `.ddd` lines |

**Readability.**
- *Domain class:* a TS reviewer would accept `backlogItem.ts`. Private fields with getters, one method per operation, precondition throws at the top, `_assertInvariants()` at the end.
- *Generated expressions are noisy:*
  - `pointValue()` is a 10-deep nested ternary.
  - `.first` renders as an IIFE (`((__c) => { if (__c.length === 0) throw … })(…)`).
  - `inspect` is one 1,500-character line.
  - `.reduce((acc, x) => acc + ((t) => t.hoursRemaining)(x), 0)`.
- *Repository:* a reviewer would push back on the per-child upsert loop, on hydrating every row by hand three times (`findById`, `findManyByIds`, `all`), and on the `findById` that opens a nested transaction inside the workflow's transaction.

**Correctness and safety**, per concern:
- *Rule on every path:* **No.**
  - The workflow `commitBacklogItemToSprint` checks same-product and updates both aggregates.
  - The generated `POST /api/backlog_items/{id}/commit_to` calls `aggregate.commitTo(...)` directly. A team member can commit an item to another product's sprint, and the Sprint's committed list is not updated (inconsistent state).
  - The same holds for `schedule_for`, `/api/sprints/{id}/commit`, `/api/products/{id}/planned_product_backlog_item` and, on collaboration, the ungateable ES creates.
  - Upstream's domain methods take the other aggregate as an argument, so they cannot be called without it.
- *Tenant isolation:* **Yes**, on every read and write:
  - Every root read is `and(eq(id), backlogItemScope())`, and every save admits `product`, `release`, `sprint` and `task.volunteer`.
  - Child-table reads (`tasks`, `estimation_log_entries`) and the `UPDATE … WHERE id AND row_version` carry no tenant predicate. They are reached only through a scoped root load, so this is acceptable but not defence-in-depth (no RLS policies in the migration).
- *Transactions:* **Yes.** The workflow is one `db.transaction`; repositories nest savepoints. Upstream commits Sprint and BacklogItem in separate units of work, so it is eventually consistent by design.
- *Concurrency:* **Yes** on operation routes (`If-Match` → expected version → `UPDATE … WHERE row_version = expected`, 0 rows → `ConcurrencyError` 409). On workflow routes only the loaded version is checked: it is race-safe within the request, but a stale client is not detected.
- *Event delivery:* **Weaker than upstream for this slice.**
  - `BacklogItemCommitted` is carried by no channel and has no listener, so it takes the *inline* path: dispatched in-process after commit, at most once, to a no-op dispatcher.
  - Upstream stores every event in its event store in the same unit of work and publishes all of them.
  - Loom only makes durable the events something declares interest in. That is defensible, but an open-host event feed needs an explicit channel per event.
- *Boundary validation:* **Yes.**
  - zod schemas on each route body (`UuidString` ids, enums), field checks duplicated as `.refine` on request schemas.
  - Domain invariants run again after the op; DB `CHECK`s for enums.
- *Authorization:* **Yes** (redesign). `write BacklogItem` gate before load (403). P7: the workflow gate is narrower than the Sprint write gate unless aligned by hand.
- *Error responses:* `problem+json`, with `precondition` → 422, `when` → 409, not-found and inadmissible references → 404, version → 409. Clean.
- *Schema:*
  - `backlog_items` gets FK-backed parts (`tasks`, `estimation_log_entries` `ON DELETE CASCADE`), enum CHECKs and a business-priority all-or-nothing CHECK.
  - Indexes on `(tenant_id, id)`, `product`, `release`, `sprint`.
  - The parse output suggests missing indexes for `status` and `discussion_initiation_id`; none were added automatically.

**What the generated code does worse than the original:**
1. Bypassable cross-aggregate rules (above). This is the most serious.
2. Task edits delete and reinsert the row with a new id (P3), so a task's identity is not stable. Upstream `TaskId` is stable.
3. `today()` renders as `new Date(new Date()).toISOString().slice(0, 10)`, a UTC date. Upstream's `EstimationLogEntry.currentLogDate()` truncates in the JVM's local zone, so near midnight the log keys differ.
4. Not all events are published (above).
5. Read paths hydrate every child row for list endpoints (`all()` loads all tasks and log entries for the page). Upstream LevelDB does the same, so this is not a regression, but it costs N+1 queries per save: one upsert per child.

**Typecheck:**
- Redesign: `npm install && npx tsc --noEmit` in `agilepm`, `identity` and `collaboration` all exit 0.
- Translation before the `type` → `itemType` rename: agilepm **failed** (TS1117, TS2300, TS2322, TS2717 in `products/events.ts`, `products/backlogItem.ts`, `host/workflows.ts`; P2).
- Nothing was booted. No compose run, no e2e, no conformance probes.
