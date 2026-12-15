# Spike: modular-monolith-with-ddd (Meetings, Administration, Payments) in Loom

Upstream: `kgrzybek/modular-monolith-with-ddd`, read-only at `/home/user/kgrzybek/modular-monolith-with-ddd` (paths below are relative to its `src/`).

## Summary

- **Fit: good for the rules, weaker for aggregate shape.** Almost every business rule maps to a `requires` gate, a `when` state gate, a `precondition`, an `invariant` or a `unique`. The friction comes from the aggregate shape upstream uses: changing a part in place, looping over a list, and `exists` over parts don't work.
- **Rules (44 `IBusinessRule` classes in scope: 39 Meetings/Administration + 5 Payments): 41 FITS, 0 EXTERN, 3 WORKAROUND, 0 MISSING.** Behaviour outside the rule classes adds 1 MISSING (iterating a list, here the host list) and 5 WORKAROUNDs (see the mapping table).
- **Parse:** `node bin/cli.js parse spikes/meetings/model.ddd` gives `0 error(s), 0 warning(s)`, plus 4 index suggestions.
- **Generate:** `generate system … -o /tmp/claude-0/s/396253037709/scratchpad/spikes/meetings-out` gives `0 error(s), 0 warning(s). Wrote 338 file(s)`.
- **Typecheck:** the generated node api passes `npx tsc --noEmit` with 0 errors, but only after modelling around 3 compiler defects (below). The generated React web app fails `tsc` with 2 errors (`Cannot find name 'control'`), which is a generator defect.

Wire differences (status codes, ids, error format, auth) are listed separately and kept out of the counts, as the coordinator asked.

## Mapping table

Legend: F = FITS, W = WORKAROUND, M = MISSING. "Status" notes are wire differences only.

### Administration (`Modules/Administration/Domain/MeetingGroupProposals/Rules/`)

| Upstream | Loom construct | Class | Note |
|---|---|---|---|
| MeetingGroupProposalCanBeVerifiedOnceRule | `accept()/reject() requires Verifier() when decisionCode == NoDecision` | F | 409, as upstream. |
| MeetingGroupProposalRejectionMustHaveAReasonRule | `precondition …: reason.trim().length > 0` | F | |

### Meetings: commenting, comments, likes (`Modules/Meetings/Domain/MeetingCommentingConfigurations/Rules`, `MeetingComments/Rules`)

| Upstream | Loom construct | Class | Note |
|---|---|---|---|
| MeetingCommentingCanBeDisabledOnlyByGroupOrganizerRule | `requires IsOrganizerOfMeetingGroup(this.meeting)` (policy with nested `exists` Meeting → MeetingGroupMember) | F | |
| MeetingCommentingCanBeEnabledOnlyByGroupOrganizerRule | same | F | |
| CommentCanBeAddedOnlyByMeetingGroupMemberRule | `requires IsMemberOfMeetingGroup(meeting)` on `create` | F | |
| CommentCanBeCreatedOnlyIfCommentingForMeetingEnabledRule | `requires CommentingEnabled(meeting)` on `create` | F | A create has no `when`, so this answers 403 rather than 409 (wire difference). |
| CommentCanBeEditedOnlyIfCommentingForMeetingEnabledRule | `operation edit … when CommentingEnabled(this.meeting)` | F | A policy with `exists` is accepted in `when`. |
| CommentCanBeLikedOnlyByMeetingGroupMemberRule | `requires exists MeetingComment … (exists Meeting … (exists MeetingGroupMember …))` | F | Triple-nested `exists` compiles to one SQL query. |
| CommentCannotBeLikedByTheSameMemberMoreThanOnceRule | `unique (comment, member)` | F | Enforced by the database. The 409 body is generic ("A resource with these values already exists."), so the rule's name and message are lost. |
| CommentTextMustBeProvidedRule | `invariant commentTextMustBeProvided` + `precondition editedCommentTextMustBeProvided` | F | Two names because rule names must be unique per owner (papercut 3). |
| MeetingCommentCanBeEditedOnlyByAuthorRule | `requires IsMe(author)` | F | |
| MeetingCommentCanBeRemovedOnlyByAuthorOrGroupOrganizerRule | `requires IsMe(author) \|\| IsOrganizerOfMeetingGroup(this.meeting)` | F | |
| RemovingReasonCanBeProvidedOnlyByGroupOrganizerRule | `requires reason == null \|\| reason == "" \|\| IsOrganizerOfMeetingGroup(…)` | F | |

### Meetings: proposals and groups (`MeetingGroupProposals/Rules`, `MeetingGroups/Rules`)

| Upstream | Loom construct | Class | Note |
|---|---|---|---|
| MeetingGroupProposalCannotBeAcceptedMoreThanOnceRule | `accept() requires IsSystem() when status != Accepted` | F | |
| MeetingCanBeOrganizedOnlyByPayedGroupRule | `workflow createMeeting`: `precondition …: g.isPaid()` | F | Upstream: `MeetingGroup.CreateMeeting`. |
| MeetingGroupMemberCannotBeAddedTwiceRule | `MeetingGroupMember` is its own aggregate with `unique (group, member)`; `rejoin() when !isActive`; `workflow joinMeetingGroup` does find, then rejoin or create | **W** | **Upstream:** each join is a new row (PK includes `JoinedDate`, `Structure/meetings/Tables/MeetingGroupMembers.sql`), checked against active members. **Modelled:** one row per (group, member), reactivated on re-join. **Lost:** the history of earlier membership periods. Members moved out of `MeetingGroup` because `exists` cannot look into parts (papercut 5). |
| MeetingHostMustBeAMeetingGroupMemberRule | creator: `createMeeting` precondition; extra hosts: `seatHost(m)` with `requires exists MeetingGroupMember …` | **W** | **Upstream:** `CreateNew` checks every id in the host list in one call. **Modelled:** the creator is checked at creation; each further host takes a separate `seatHost` call. **Lost:** atomic creation with all hosts, because a list parameter cannot be iterated (see "hosts list" below). |
| NotActualGroupMemberCannotLeaveGroupRule | `leave() when isActive` + `requires IsMe(member)` | F | |

### Meetings: meeting (`Meetings/Rules`, 21 classes)

| Upstream | Loom construct | Class | Note |
|---|---|---|---|
| AttendeeCanBeAddedOnlyInRsvpTermRule | `precondition` on `addAttendee`; a copy named `waitlistSignUpOnlyInRsvpTerm` on `signUpMemberToWaitlist` | F | Upstream reuses one class; Loom forces a second name. The RSVP window clipping (`SetRsvpTerm`) is `derived effectiveRsvpTerm`. |
| AttendeesLimitCannotBeChangedToSmallerThanActiveAttendeesRule | `precondition` in `changeMainAttributes` | F | |
| MeetingAttendeeMustBeAMemberOfGroupRule | `requires IsGroupMember(this.meetingGroup)` | F | |
| MeetingAttendeesLimitCannotBeNegativeRule | `valueobject MeetingLimits` invariant | F | Also checked at the wire boundary (zod `refine`, 422 with a field pointer). |
| MeetingGuestsLimitCannotBeNegativeRule | same | F | |
| MeetingAttendeesLimitMustBeGreaterThanGuestsLimitRule | same | F | |
| MeetingAttendeesNumberIsAboveLimitRule | `precondition` on `addAttendee` | F | |
| MeetingGuestsNumberIsAboveLimitRule | `precondition` on `addAttendee` | F | |
| MeetingCannotBeChangedAfterStartRule | `when notStarted()` on the 9 operations upstream guards | F | 409. |
| MeetingMustHaveAtLeastOneHostRule | `precondition` in `setAttendeeRole` (counts the hosts other than the one being demoted) | F | Placed where upstream checks it (`Meeting.cs:273`). See the defect under "Where Loom adds quality". |
| MemberCannotBeAnAttendeeOfMeetingMoreThanOnceRule | `precondition` | F | Keeps upstream's `IsActiveAttendee` semantics (only `!decisionChanged`). |
| MemberCannotBeMoreThanOnceOnMeetingWaitlistRule | `precondition` | F | |
| MemberCannotBeNotAttendeeTwiceRule | `precondition` | F | |
| MemberCannotHaveSetAttendeeRoleMoreThanOnceRule | `precondition` | F | The rule fits; the part update it guards is a workaround (below). |
| MemberOnWaitlistMustBeAMemberOfGroupRule | `requires IsGroupMember(…)` | F | |
| NotActiveMemberOfWaitlistCannotBeSignedOffRule | `precondition` | F | |
| NotActiveNotAttendeeCannotChangeDecisionRule | `precondition` | F | |
| OnlyActiveAttendeeCanBeRemovedFromMeetingRule | `precondition` | F | |
| OnlyMeetingAttendeeCanHaveChangedRoleRule | `precondition` in `setHostRole`; copy `onlyMeetingAttendeeCanBeSetAsAttendee` in `setAttendeeRole` | F | Second name forced (papercut 3). |
| OnlyMeetingOrGroupOrganizerCanSetMeetingMemberRolesRule | `requires isActiveHost(currentUser.memberId) \|\| IsGroupOrganizer(this.meetingGroup)` | F | |
| ReasonOfRemovingAttendeeFromMeetingMustBeProvidedRule | `precondition` | F | |

### Payments (`Modules/Payments/Domain/**/Rules`)

| Upstream | Loom construct | Class | Note |
|---|---|---|---|
| SeedWork/ValueOfMoneyMustNotBeNegativeRule | `invariant price.amount >= 0` on `PriceListItem` only | **W** | **Upstream:** checked by every Payments `MoneyValue.Of` (`SeedWork/MoneyValue.cs:20`). **Modelled:** one invariant on the price list. Payment values are non-negative only indirectly, because they must equal a list price. **Lost:** a type-level guarantee. Loom `Money` has no sign rule. |
| SeedWork/MoneyMustHaveTheSameCurrencyRule | Native: `Money` arithmetic on mixed currencies is 422 `problem.currency-mismatch` | F | Native behaviour; the model does no Money subtraction, so it is not exercised here. |
| SubscriptionPayments/PriceForSubscriptionMustBeDefinedRule | `let items = PriceListItems.all(ActivePrice(…), page: {limit: 2})` + `precondition …: items.count == 1` | F | Keeps upstream's "exactly one match". |
| SubscriptionPayments/PriceOfferMustMatchPriceInPriceListRule | `precondition …: items.first.price == priceOffer` | F | |
| SubscriptionRenewalPayments/PriceOfferMustMatchPriceInPriceListRule | same, `category Renewal` | F | |

### Behaviour outside the rule classes

| Upstream element | Loom construct or gap | Class | Note |
|---|---|---|---|
| `Meeting.CreateNew(…, hostsMembersIds)` seats a list of hosts | `seatFirstHost` + repeated `seatHost` calls | **M** | `for` loops iterate only a `Repo.all` result (`loom.workflow-foreach-source`); `+=` of a mapped list is refused. |
| Part mutation (`attendee.SetAsHost()`, `ChangeDecision()`, `Remove()`, `MarkFeeAsPayed()`, waitlist `MarkIsMovedToAttendees`) | Remove the part (`-=`), then add a copy (`+=`) | **W** | Changing a part selected into a local is unsupported (`docs/language-reference/06-behavior-and-statements.md`). **Lost:** part identity (each change creates a new child id, so a delete+insert in SQL). Every field must be copied by hand, which is error-prone. |
| `SubscriptionDateExpirationCalculator` (`AddMonths(1/6)`) | `days(30)` / `days(180)` | **W** | Calendar months are approximated. |
| Payments event sourcing (`SubscriptionPayment`, `SubscriptionRenewalPayment`, `Subscription`, `MeetingFee`, `PriceListItem`) | State-stored aggregates | **W** | An event-sourced `create` cannot carry `requires` on node, and `api from` serves every declared `create`. So `POST /subscriptions` would be open to anyone, bypassing payment and pricing. MeetingFee also hit `loom.target-unsupported` for holding `Meetings.Meeting id`. **Lost:** the event stream as the source of truth. |
| UserAccess (registration, roles, permissions, login) | Not ported. Loom OIDC: `user { memberId: Member id }`, `claims: { memberId: "member_id" }`; members create their `Member` profile; `permissions { proposalsVerify }`, `{ priceListManage }` | **W** | The IdP must carry the Loom `Member` id as a claim. Nothing in Loom wires the registration event to member creation (upstream: `NewUserRegistered` → `CreateMember`). |
| `MeetingGroupExpirationDatePolicy` + notification handler (SQL over `v_MeetingGroupMembers`) | `workflow PropagateSubscriptionToGroups`: `for r in MeetingGroupMembers.all(OrganizerRoles(e.member), page: {limit: 1000})` | F | The page cap is mine (`loom.findall-no-page` warning). |
| `ChangeSubscriptionExpirationDateForMember` upsert | `if let s = find … else create`, backed by `unique (member)` | F | |
| Comment vs reply events (`MeetingComment.cs:61-68`) | `observe onCreate when inReplyTo == null { emit … }` / `when inReplyTo != null { emit Reply… }` | F | |
| `MeetingFeePayment` aggregate, `CreateMeetingFeePayment` | Not modelled; `MeetingFee.markAsPaid()` stands in | out of scope | |
| Integration events between modules (outbox/inbox) | `published event` + workflow `on(e: Other.Event)`; node records listener-consumed events in `__outbox` and dedupes through `__inbox` | F | Same at-least-once guarantee upstream has. |

## Wire differences (adapter-bridgeable)

Kept out of the counts.

- **Status codes.** Upstream maps every broken business rule to 409 (`API/…/Configuration/Validation/BusinessRuleValidationExceptionProblemDetails.cs:11`). Loom answers 403 for `requires`, 409 for `when` state gates and `unique`, and 422 for preconditions and invariants. Both use problem+json.
- **Error body.** A 403 says only `"Forbidden"`, with no rule name. Upstream returns the rule message.
- **Ids.** Upstream shares Guids across modules: MeetingGroup id = proposal id, MemberSubscription id = member id, Payer id = user id. Loom generates a fresh id per aggregate and links explicitly (`proposal`, `member` fields with `unique`).
- **Routes.** `POST /api/meetings/{id}/add_attendee` vs `POST api/meetings/meetings/{meetingId}/attendees`. Loom also adds a `GET …/can_<op>` route per operation.
- **Auth.** OIDC Bearer/cookie instead of IdentityServer plus the role→permission tables.
- **Stricter or added behaviour.** `Subscription.expire()` returns 409 before the date (upstream: silent no-op). `cancel` and `changeMainAttributes` gain an organizer/host gate. `markAsPaid` gains a payer gate (see defects below).

## Gaps vs target language (`docs/target-language.md`)

| Gap | Target language | When |
|---|---|---|
| Iterating a list parameter (`for h in hosts`) | Not addressed. Row 272: "A workflow changes aggregates only through commands: no load-and-mutate, no `Agg.create(…)` in a body" changes the shape but says nothing about loops. | not addressed |
| Mutating a part in place | Not addressed. Row 85: "Parts are contained and saved with their aggregate." | not addressed |
| `exists` over a part collection | Not addressed. | not addressed |
| `addMonths` | "Date arithmetic (`addDays`, `addMonths`, `startOfMonth`, `toDays()`)…" | coming |
| Not serving a generated route (event-sourced `create`, `can_*`) | "`api X { route … }` An api is exactly its lines… The form `api X from <Subdomain>`… goes away"; "an api serves only the routes it lists" | coming |
| `requires` on an event-sourced `create` (node) | Not addressed. Row 120 "`X.create(…)` on an event-sourced aggregate — Always runs the create action" covers only the workflow-create refusal. | partly, coming |
| Check-then-act across rows (`joinMeetingGroup`, `createMeeting`) | "`transactional(serializable)` is the documented answer for check-then-act across rows" | coming |
| Money sign rule | "There is no built-in sign rule: a model that needs one writes `invariant total.amount >= 0`" | decided: not built in |
| Cross-context id sharing | "Holding another context's id (`Catalog.Product id`) — Allowed with no marker, and checked…" (references, not shared identity) | coming (partly relevant) |
| `if let` over an optional event field | Not addressed. | not addressed |
| A cross-aggregate state rule on `create` answering 409 (creates have no `when`) | Not addressed (wire difference only). | not addressed |

## Loom papercuts (exact diagnostics)

1. A local event named like a foreign one shadows the qualified reference: `Unknown type 'Administration.MeetingGroupProposalAccepted'`. Worked around by renaming the local event.
2. A nullable claim is never narrowed: `'Meeting.create' field 'creator' expects 'Member id' but got 'Member id?' — … a requires / precondition null test does not narrow it.` Worked around by making `memberId` non-optional.
3. `Rule name 'attendeeCanBeAddedOnlyInRsvpTerm' is already used in 'Meeting' — invariants, field checks and preconditions share one rule namespace per owner, because the name is the rule's i18n key. Rename one of them.` Reusing one rule class in several places is normal upstream (×4 renames).
4. `'join' is a Loom keyword, so it cannot be used as a name here.`
5. The message is misleading. `g.members.any(...)` inside an `exists` in an admitted gate position gave `loom.exists-outside-query … 'exists Grp as … where …' is admitted only where it can read the database … or as an application-layer gate`. The real cause is the part collection.
6. `Cannot add element of type 'Att[]' to/from collection of 'Att'.` and `loom.workflow-foreach-source … 'for h in ...' must iterate a 'let xs = Repo.all(...)' result (the only aggregate array in v1).`
7. A tenancy-themed refusal in a system with no tenancy: `loom.target-unsupported … aggregate 'MeetingFee' references the checked 'Meeting' ('meeting'): deployable 'api' (backend 'node') cannot check at write time that the referenced row belongs to the caller's tenant, so another tenant's id would be stored as given.`
8. `loom.retrieval-where-not-queryable … where-clause is not queryable (collection op '.contains')`. Target-language §6 says `ids.contains(col)` becomes SQL `IN`.
9. `loom.create-call-not-constructible … 'Meeting' is NOT CONSTRUCTIBLE … Its invariant activeHostCount() > 0 reaches outside the create input`.
10. `loom.distinct-non-scalar: .distinct requires a scalar or value-object element — it can't dedupe a collection of entities or id references.`
11. `loom.create-param-not-a-field … 'rsvpTerm' names a managed field`. A `stamp` turns the field server-owned.
12. `Event 'SubscriptionExpirationDateChanged' is emitted but no applier folds it` (event-sourced integration events need an applier).
13. `loom.target-unsupported … a requires in an event-sourced create cannot be enforced on deployable 'api' (backend 'node')`.
14. `loom.workflow-create-missing-field … workflow 'buySubscription': 'SubscriptionPayment.create(...)' is missing required field 'status'`. On an event-sourced aggregate whose declared `create` emits, the applier sets that field.
15. `loom.iflet-bad-source … 'if let f = ...' must bind 'Repo.find(<Criterion>)', 'Repo.find(id)' or 'Repo.findBy(…)'` (no `if let` over an optional event field).
16. There is no non-null assertion: `Expecting token of type ')' but found '!'`.
17. `Argument 1 of 'SubscriptionOf' expects 'Member id' but got 'guid'` (no guid→id conversion).
18. `with versioned` has no effect on node: the output is byte-identical with and without it, because every aggregate already gets `row_version`.
19. `loom.ui-id-ref-no-display` fires once per referenced aggregate (8 times in total) when a scaffolded ui is added.

Two diagnostics helped: `Published event 'Meetings.MeetingAttendeeAdded' carries 'AttendeeRole', which is internal to Meetings. Mark it published enum …`, and the v1 finding that `api from` served operations taking trusted bool parameters.

### Compiler defects (silent: they surface only in `tsc`)

1. A `stamp` from `currentUser.memberId` on a non-optional id renders `proposalMember: null` in the domain `create` (`TS2322 Type 'null' is not assignable to type 'MemberId'`, 3 sites). The stamp lands at INSERT, after the create body has already emitted the event carrying `null`.
2. A `managed` value-object field with a VO-literal default renders `decision: null` (`administration/adminMeetingGroupProposal.ts(99,7): TS2322`).
3. An optional `create` parameter read in the create body is passed as `undefined` (`meetings/meetingComment.ts(112,37): TS2345 … 'MeetingCommentId | null | undefined'`).
4. Web: an optional `Money` parameter of an operation or workflow form renders `control={control}` instead of `form.control`: `src/pages/meetings/detail.tsx(398,34)` and `src/pages/workflows/create_meeting.tsx(283,38): TS2304 Cannot find name 'control'`. **Not worked around; the web app does not typecheck.**

The model avoids defects 1–3 (create parameters pinned with `requires IsMe(x)`; flattened decision fields; an observer reads `this.inReplyTo`).

## Idiomatic redesign

The literal translation is kept as `model.v1-translation.ddd` (836 lines, 672 code lines). The redesign is `model.ddd` (1056 lines, 855 code lines). Code lines per subdomain:

| | v1 | v2 |
|---|---|---|
| Meetings | 529 | 570 |
| Administration | 53 | 55 |
| Payments | 65 | 206 |

What changed and why:

- **Named policies** (`IsMe`, `IsSystem`, `IsGroupMember`, `IsGroupOrganizer`, `IsMemberOfMeetingGroup`, `IsOrganizerOfMeetingGroup`, `CommentingEnabled`, `PaysFor`, `Verifier`). Inline `exists MeetingGroupMember` expressions dropped from 13 to 6, all now inside policies. The gates read like upstream rule names.
- **Nested-`exists` policies** removed the redundant `meetingGroup` fields from `MeetingComment` and `MeetingCommentingConfiguration`, and the check that callers pass a matching group. That check was a v1 bypass risk.
- **`with auditable`** replaced hand-written `createDate` stamps. Created and updated timestamps and actors now come for free.
- **`unique (group, member)` + `rejoin()` + `joinMeetingGroup` workflow** replaced the v1 `!exists` check-then-act on create, which was racy.
- **`observe onCreate when …`** gives the comment/reply event split. `observe onDelete` emits `MeetingCommentUnliked` on like removal.
- **Closed creation paths.** Creations that upstream runs only from reactions are closed to clients: `create { requires IsSystem() }`, or no declared `create`. In v1 the Administration proposal's create route was open to anyone.
- **Payments expanded** from Payer + Subscription to the price list, two payment kinds, subscription and meeting-fee flows, five workflows, and the price-list rules. This growth accounts for the larger line count.
- **Classification changes vs v1:** the reply event moved W→F; the "exactly one price" rule moved W→F; the Payments rules became coverable at all.

**What got shorter or clearer:** the gates. Each upstream rule became one line naming the rule, and the policies read as the domain's own vocabulary. The model did **not** get shorter overall. The part-update copies (`attendees -= a; attendees += MeetingAttendee { …14 fields… }`, 8 sites) are about 60 lines of pure ceremony, and no idiom removes them.

**Idioms that felt wrong or limiting:**

- **"Make it its own aggregate"** is the only answer whenever a rule asks about a part from outside, here the group members. That changes the domain's consistency boundary for a tooling reason.
- **`crudish` and `scaffold` don't fit** this behaviour-rich domain: every write is a named operation, so `crudish`'s generic update would be a bypass. The scaffolded UI was used only for screens.
- **Event sourcing** looks first-class, but on node an event-sourced aggregate cannot have a gated create or hold another context's id. Combined with `api from` serving every create, it was unsafe for Payments.
- **`api from` cannot omit a route.** The only way to hide a create is to not declare one.

## Where Loom adds quality

Each claim was checked against the upstream source. Claims are dropped where upstream already has the guarantee: an outbox and inbox (`BuildingBlocks/Application/Outbox`, `Infrastructure/Inbox`, `InternalCommands`), Swagger (`API/…/SwaggerExtensions.cs`), a startup check that every endpoint declares a permission (`AuthorizationChecker.CheckAllEndpoints()`, `Startup.cs:50`), migrations (DbUp `Database/DatabaseMigrator/Program.cs` + SSDT), and integration tests.

### (a) Guarantees upstream lacks

1. **Optimistic concurrency.** Upstream has no concurrency token anywhere (`grep RowVersion|IsConcurrencyToken|ConcurrencyCheck` over `src/` finds nothing), and Meetings' unit of work sets no isolation level. Two concurrent `AddAttendee` calls can both pass `MeetingAttendeesNumberIsAboveLimitRule` and overbook a meeting. Generated: every root update is `WHERE row_version = expected`, and otherwise raises `ConcurrencyError` → 409 `problem.version-conflict` (`api/meetings/meeting.repository.ts`, `save()`). The guard runs even when only parts changed, and `If-Match` is honoured.
2. **Set-level uniqueness in the database.** Upstream likes are a count check followed by an insert, on a table keyed only by `Id` (`Structure/meetings/Tables/MeetingMemberCommentLikes.sql`). Group membership is keyed by `(group, member, JoinedDate)` (`MeetingGroupMembers.sql:9`). Both race to duplicates. Loom's `unique` constraints give 409 `problem.unique-conflict`.
3. **Referential and enum integrity.** Among upstream's Meetings tables, only `MeetingCommentingConfigurations.sql` and `MeetingMemberCommentLikes.sql` declare foreign keys, and none have enum CHECKs. The generated schema has FKs for every `X id` (`ON DELETE RESTRICT`; parts `CASCADE`) and CHECKs for every enum and currency.
4. **Money precision.** Upstream Meetings stores fees as `DECIMAL(5, 0)` (`Structure/meetings/Tables/Meetings.sql:19`, `MeetingAttendees.sql:15`), which loses cents and caps at 99,999. Payments stores `DECIMAL(18, 2)` (`payments/Tables/MeetingFees.sql:6`), so the two modules disagree on the same fee. Loom has one `Money` type: `DECIMAL(19,4)` + currency everywhere.
5. **Audit columns.** Upstream Meetings has no created/updated timestamps or actors (grep finds none). Here they come from one capability word (`with auditable`), stamped from the principal (`api/platform/audit-stamp.ts`).
6. **Validation at the wire boundary.** `MeetingLimits` invariants also run as zod `refine`s, answering 422 with a field pointer. Upstream validates inside the domain only (409, no field pointer). This is a small gain.

`ddd diff`, conformance probes and traceability exist but were not exercised in this spike, so they are not claimed.

### (b) Upstream defects found while modelling

None of these were flagged by a Loom diagnostic; all were found by reading the source while writing the gates. Loom's contribution is that each fix is one line: a `requires`, an `invariant` or a `unique`.

- **Any member can cancel or edit any meeting.** `CancelMeetingCommandHandler.Handle` and `ChangeMeetingMainAttributesCommandHandler` do no ownership check, `Meeting.Cancel` and `ChangeMainAttributes` have no rule, and the `Member` role holds `CancelMeeting` and `EditMeeting` (`Database/…/Scripts/SeedDatabase.sql:136,145`).
- **Any member can mark any payment paid.** `MarkSubscriptionPaymentAsPaidCommandHandler` loads by id and calls `MarkAsPaid()`, and `RegisterPayment` is granted to `Member` (`SeedDatabase.sql:172`).
- **Edits drop the meeting's end date.** `ChangeMeetingMainAttributesCommandHandler.cs:24` passes `request.TermStartDate` twice to `MeetingTerm.CreateNewBetweenDates`, so the end date is lost.
- **A meeting can end up with zero hosts.** `MeetingMustHaveAtLeastOneHostRule` is checked only in `SetAttendeeRole` (`Meeting.cs:273`). `RemoveAttendee` on the last host, or the last host declining (`AddNotAttendee` → `ChangeDecision`), reaches zero hosts. I kept upstream placement for faithfulness. A Loom `invariant` would close it on every write.
- **A removed attendee still counts as active.** `MeetingAttendee.IsActiveAttendee` checks only `!_decisionChanged`, while `Remove()` sets `_isRemoved` (`MeetingAttendee.cs:98-106`). A removed attendee can therefore neither RSVP again nor be distinguished from an active one, and can be "removed" twice.

## Code review: original vs generated (Meeting slice)

**Slice:** the Meeting aggregate with its parts, value objects, rules and events, plus the `addAttendee` endpoint, persistence and schema.

| | Upstream (non-blank lines) | `.ddd` | Generated TS/SQL (non-blank) |
|---|---|---|---|
| Domain | `Domain/Meetings/*.cs` 618 + `Rules/` 340 + `Events/` 181 | Meeting aggregate 231 + VOs 23 + events 13 + policies 4 | `meetings/meeting.ts` 421, `value-objects.ts` 101 |
| App/API | AddMeetingAttendee command+handler 41, `MeetingsController.cs` 212 (all meeting ops) | `createMeeting` workflow 15 | `meetings-api/meeting.routes.ts` 928 (25 routes) |
| Persistence | EF config + repository 123 | none | `meeting.repository.ts` 339, `schema.ts` meeting tables 75 |
| Schema | 4 table scripts 67 | none | migration SQL ~103 |
| **Total** | **~1,580 hand-written** | **~286** | **~1,970 generated** |

### Readability

- The domain class (`meeting.ts`) is acceptable TypeScript: private fields, one method per operation, rules as named `DomainError`s with i18n keys.
- Arithmetic is buried in inline int32 overflow lambdas. For example, `addAttendee`'s limit check is a 600-character line: `((__v: number): number => { if (__v < -2147483648 || __v > 2147483647) throw DomainError.arithmeticOverflow(); return __v; })(…)`.
- The repository's rehydrate and upsert statements are single lines of 500–1,500 characters. The routes file repeats the same 30-line route block 25 times.
- A TypeScript reviewer would accept the domain file and push back on the routes and repository files. Upstream C# is idiomatic and far easier to read per rule (one 15-line class per rule).

### Correctness and safety (generated)

- **Rules.** Enforced on every path that reaches the aggregate, because a route only calls the domain method. The state gate is checked twice (route and method); harmless. Value-object invariants also run at the wire boundary.
- **Transactions.** `save()` wraps the root update, child upserts and outbox records in one transaction. The `requires` gate query and the load run **outside** that transaction, as upstream's do. That race on membership is still covered on the root by the `row_version` check, but not for the membership row.
- **Concurrency.** Better than upstream (see (a)1).
- **Authorization.** The `requires` gate runs before the state gate. A 403 body is a generic `"Forbidden"`; the gate expression goes to the log only. Fine.
- **Errors.** 403, 404, 409 and 422 problem+json, plus 409 for unique and version conflicts. An unexpected error is a 500 with `"internal"`.

### What the generated code does worse

1. **An `exists` gate loads whole aggregates.** `existsForMeetingCommentCreate0` (`meeting.repository.ts`) selects the full Meeting row, then all attendees, not-attendees and waitlist rows, and rehydrates objects, just to return non-null. That is 4 queries and a full object graph for a boolean. Upstream also loads the aggregate (`GetByIdAsync`), so this is equal in cost, but a `SELECT 1` was available.
2. **`save()` rewrites every child row.** Each save upserts every child row one statement at a time (`for (const child of aggregate.attendees) await tx.insert(...).onConflictDoUpdate(...)`), plus a select and delete per collection. A meeting with 200 attendees means about 200 round-trips per RSVP. EF Core change tracking writes only changed rows.
3. **Changing a part creates a new child id.** The forced remove/add part update gives each change a new child id, so audit and history by child id are meaningless, and FK-free identity relies on `(attendee, decisionChanged)` scans.
4. **Unneeded `can_<op>` routes.** Every operation gets an extra `GET /{id}/can_<op>` route (12 for Meeting) that nobody asked for. With `api from` they cannot be removed.
5. **Schema noise.** Every Money column carries a 180-code currency CHECK inline in the migration (`meeting_attendees_fee_currency_enum`).
6. **Workflow reads outside the transaction.** `createMeeting` reads the group's payment date and the creator's membership outside its write transaction (`host/workflows.ts`, `db.transaction` only around the saves), the same check-then-act as upstream. One gate is rendered as `currentUser.memberId === currentUser.memberId`: dead code from parameter substitution.
7. **Typecheck.** The api passes `tsc --noEmit` (0 errors, after modelling around defects 1–3). The web app fails with 2 errors (defect 4). `npm install` succeeded: 190 packages for the api, 121 for the web app.

## Files

- `/home/user/Loc/spikes/meetings/model.ddd`: the idiomatic redesign (the deliverable model).
- `/home/user/Loc/spikes/meetings/model.v1-translation.ddd`: the literal first translation (the line-count baseline).
- Generated: `/tmp/claude-0/s/396253037709/scratchpad/spikes/meetings-out` (338 files).

Commands and results:

- `node bin/cli.js parse spikes/meetings/model.ddd` → `0 error(s), 0 warning(s).` plus 4 index suggestions (`MeetingGroupMember.role`; `PriceListItem.countryCode`, `.period`, `.category`).
- `node bin/cli.js generate system spikes/meetings/model.ddd -o …/meetings-out` → `0 error(s), 0 warning(s). Wrote 338 file(s)`.
- `cd …/meetings-out/api && npx tsc --noEmit` → exit 0.
- `cd …/meetings-out/web && npx tsc --noEmit -p tsconfig.json` → 2 errors (TS2304 `control`).
