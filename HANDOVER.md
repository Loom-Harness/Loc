# HOME-3 hand-over (29 December): #8924 d) with #8063, and the last searches by name

Session: https://claude.ai/code/session_01EvP37HDFNMF3qkwCTFFKge. Branch `claude/8924-foreign-names`, from
`064882e77`. No PR: a review comes first.

## Done

- `exists` derivations and checks, long widening and observer checks find a declaration by its
  context and name; four rows are gone from `declaration-home-census.test.ts`.
  `test/ir/namesake-lookups.test.ts` fails for observers and long widening when reverted. `exists`
  names its aggregate by a bare name (`[Aggregate:ID]`), so no model shows a difference there; the
  census is its only guard.
- Inbox keys (`src/ir/plan/consumer-inbox.ts`): a deployable that hosts several contexts searched
  the whole system for the declarer of a fold or workflow, so an unhosted namesake changed the key and
  it no longer matched the delivery's destination. It now asks the contexts the merge stands for.
- The registry's membership read names the membership's context, so a context's foreign types are now
  derived after the scopes are composed (`enrichments.ts`); before, a second enrichment pass gave a
  different model (`verify-ir.test.ts` holds this).
- The comparison test's extra context declares folds and workflows too.

## d): the rule, accepted by the coordinator on 29 December, not built

Two conditions came with the go:
- If the prefixed name (`SalesKind`) is taken too, refuse the model with a message that names both
  declarations. No numbered names.
- A union tag that changes because `contexts:` was reordered breaks clients: `ddd diff` reports it as
  breaking, shown with a test. The docs say that the order of `contexts:` decides who keeps the bare
  name.
Two hosted aggregates, workflows, handlers, services or records of one name stay refused; no issue
needed unless someone asks for it.

1. One pure view per deployable renames clashing declarations and all their references. Backend,
   OpenAPI document and the frontend generated against it read it.
2. Enum, value object, id: the bare name goes to the root, then hosted contexts in `contexts:` order,
   then what they reach elsewhere. Later ones are `SalesKind`.
3. OpenAPI component names and union tags follow the generated name. Field names and values, routes,
   operation ids, tables, constraints, migrations, event-stream `type`, problem codes and message ids
   keep the declared name. The broker envelope is `Sales.Placed` already.
4. Events: where two share a name, both go by context and name in dispatch, outbox, destination, inbox,
   dead letters and browser frame. A bare row from before the clash goes to its listener's only event
   of that name, or is parked if there are two.
5. Lifted on node + React for `loom.foreign-name-clash`, and for `loom.hosted-type-name-collision` of
   enum, value object and event. Two hosted aggregates, workflows, handlers, services or records of one
   name stay refused. Frozen targets answer `loom.target-frozen-unsupported`.

## d): how I would build it

- Seam: `viewForEmission` (`src/system/deployable-view.ts`); it already skips frozen targets and runs a
  whole-system rewrite (`withLongWidenings`), whose `At.here` shows how to track the context a node
  stands in. `renderSystemOpenApi` (`openapi.ts`, `deployableView`) and `briefs.ts` must take the same
  view. A `web` deployable takes the names of the backend it targets. Return the same object when
  nothing clashes.
- Simplest form of rule 4: rename BOTH events in the view (`SalesPlaced`, `BillingPlaced`), with
  `declaredAs` on the renamed event. Dispatch, outbox and inbox then need no emitter change, and the
  stored type is one word instead of `Sales.Placed`: say so to the coordinator, since the rule sent
  spells it with a dot. If `SalesPlaced` is itself declared, refuse, as above.
  Decided by the coordinator on 29 December: the stored type stays `Sales.Placed`, so what is stored
  takes the dotted name, not the renamed event's.
- Places that must read `declaredAs`: the stream `type` in `repository-eventsourced-builder.ts`,
  `emit/mikroorm-event-sourced.ts`, `event-stream-read.ts`, `emit/stored-event.ts`; the envelope type in
  `emit/channels.ts`; the bare rows from before the clash in `workflow/outbox.ts` (`reviveRelayed`,
  destinations).
- Names in the IR beside `TypeIR`: `enumName` / `enumCandidates`, a value-object constructor call's
  `name`, `emit.eventName`, `carries`, `ApplyIR.event`, `event`/`eventContext`,
  `eventRef`/`eventContext`, `UiNotificationIR`, `TimerSourceIR`, `foldSharedEvents`, `variantTag` on
  `return` and `fail`, and synthesized payload names (`unionInstanceName`).
- Three of these lose the context today: an `enum-value` reference and a value-object constructor call
  carry none (`enumValueRef` and `lowerBuilderCallAsCall` in `lower-expr.ts`), and `foldSharedEvents`
  is a list of bare names (`fold-tenancy.ts`, `fold-parts.ts`). Give them the context first, as its own
  commit. Node prints an enum value as `Kind.draft`, so the enum's name matters.
- `Sales.Order id` beside an own `Order`, with `Sales` hosted elsewhere: rename the foreign aggregate in
  the view, and let `tableOwnerName` (`src/ir/util/inheritance.ts`) answer `declaredAs`.
- The refusals to move: `src/language/validators/foreign-names.ts`, `ui-foreign-types.ts`,
  `system-compose-channel-checks.ts` (`#relayed-events`), `with-tenant-checks.ts` (`#link-event`),
  `hosted-type-name-checks.ts`. New construct in `post-freeze-constructs.ts` beside
  `event:namesake@deployable`. A frozen target accepts two foreign ids of one name today; keep that.
- Fixture: host `Sales` in `namesake-contexts.ddd` without its `Order`.

## Left of the searches by name

- `homesOf` (`mask-scope.ts`, `disclosures.ts`, `mask-filters.ts`, `read-observe-checks.ts`): after
  `claude/field-rules-everywhere` is on main.
- Registry, membership, partnership: `TenancyIR` holds bare names, and about 25 places compare with
  `registryName`; `membershipAggregateOf` takes the first namesake. `tenancy using` takes no qualified
  name. The models I tried with a namesake of the registry or the membership were refused. Fix: keep
  the context in `TenancyIR`, resolve in the block's own subdomain, compare both; then extend
  `test/_helpers/namesake-context.ts`, which still skips the names a `using` clause binds.
- `delivery.ts`: three lookups of a workflow or projection search the deployable's hosted contexts
  only. Two hosted workflows of one name are refused; I did not check two hosted projections.
- `OrgFounded` and other clause names written without a link: not looked at. The rest of the census's
  lists: not looked at.

## Proof

- `corpus-gen.mjs <root> <out.json>` hashes what node generates for every corpus and example model on
  both adapters (1,098 cells, 40 of them refused, about three minutes); `corpus-cmp.mjs a b` compares.
  Build a worktree of `main` with `npx tsc -b`, set `MODELS_ROOT` to it, and run each root's `out/`.
- On the final commit, `21bc1e441`: no cell differs from `064882e77`, and the unit project passes over
  test/ir, test/language, test/system, test/generator, test/platform and test/conformance (45,888
  passed, 111 skipped).
- With the old sources put back: `namesake-lookups.test.ts` fails 2 of 2, `unhosted-namesakes.test.ts`
  4 of 7 (`consumer-inbox.ts`).
- Not run: the corpus suite, the booted fixtures on either adapter, the leak sweep.
