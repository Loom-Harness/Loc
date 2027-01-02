/** One entry per construct, in key order, so two new ones conflict only when
 *  their keys are neighbours. */
const SORTED = [
  /** The registry rung's access record: a switch of the operating tenant to a
   *  tenant other than the caller's home tenant needs a reason and writes the
   *  built-in `AccessRecord` (`src/ir/plan/access-record.ts`). */
  "aggregate:accessRecord@context",
  /** A built-in aggregate (`DeadLetter`; `src/util/builtin-aggregates.ts`)
   *  named anywhere in a context or a page: its reader and its operations'
   *  runtime effects render on the live targets only. */
  "aggregate:builtin@context",
  /** `Chart { …, label: … }`: the chart's name for screen readers, in place of
   *  the one made of its fields' labels. */
  "arg:chartLabel@ui",
  /** `CreateForm { of: …, then: … }`: what the page does after a create,
   *  in place of opening the new record. */
  "arg:createFormThen@ui",
  /** `FileLink { …, label: … }`: the link's text, in place of the file's own
   *  name. */
  "arg:fileLinkLabel@ui",
  /** `OperationForm { …, then: … }`: what the page does after the write, once
   *  the dialog has closed. */
  "arg:operationFormThen@ui",
  /** `SelectField { …, multiple: true }`: several values of a list state. */
  "arg:selectFieldMultiple@ui",
  /** A `SelectField` without `options:` over an enum, a bool or a reference: it
   *  offers that type's values (`offersOwnOptions`, `src/ir/plan/filter-controls.ts`). */
  "arg:selectFieldOwnOptions@ui",
  /** A `QueryView`'s `forbidden:` arm: what the page shows, in place of
   *  `error:`, when the server refuses the read (403). */
  "arm:forbidden@QueryView",
  /** An audited create or operation inside a loop or a branch of a command
   *  handler that saves the aggregate at its exit: one audit row per call,
   *  written after that save (`queuedAuditSubjects`,
   *  `src/ir/plan/handler-audit.ts`). */
  "audit:nestedCall@commandHandler",
  /** The audience in another access-token claim than `aud` (`audienceClaim:`,
   *  or a provider that names it elsewhere): the verifier reads that claim, and
   *  the provider's `token_use` (`tokenAudienceLines`,
   *  `src/generator/_auth/audience.ts`). */
  "auth:audienceClaim@system",
  /** A `send` route's binding block (`{ payload: raw body, signature: header
   *  "X-Signature" }`): the route reads the bound fields off the raw body and
   *  the headers (`routedParamSource`, `src/ir/util/routed-handler.ts`). */
  "binding:send@route",
  /** A page action called with arguments where a control stands
   *  (`onClick: ship(row.id)`): the control hands the action its payload at
   *  render time. */
  "call:actionArgs@page",
  /** A call on an api operation from a page or component
   *  (`SalesApi.shipOrder(…)`, `src/ir/plan/page-calls.ts`): the call is
   *  resolved against the api's routed operations and rendered through the
   *  operation's hooks. */
  "call:apiOperation@page",
  /** A call to an operation of an in-system api written as a statement in a
   *  workflow or handler body (`orders.shipOrder(id)`), its answer discarded:
   *  the typed call lowered into a `resource-call` statement. */
  "call:bareRemoteApi@workflow",
  /** `X.create(…)` on an event-sourced aggregate whose `create(…)` action
   *  declares parameters: the call binds to the action's parameters and runs
   *  the action (`declaredCreateParams`, `src/language/factory-call.ts`). */
  "call:createAction@eventLog",
  /** An operation or `create` calling an operation of its own aggregate that has a
   *  `requires` or reads the caller: the gate is judged ahead of the body or at the
   *  call (`src/ir/enrich/called-gates.ts`). */
  "call:gatedOperation@body",
  /** A command handler or workflow body calling an operation whose `requires`
   *  or `when` holds an in-app `exists`: the call evaluates the gate through
   *  the quantified aggregate's repository (`guardedOpCalls`,
   *  `src/ir/validate/checks/exists-checks.ts`). */
  "call:guardedOp@body",
  /** `let o = Order.get(id) ignoring …`: the load past a capability's filter, written by
   *  the author.  The one `has handlers` writes for `restore` renders as the plain load
   *  (`src/ir/enrich/widened-loads.ts`). */
  "clause:ignoring@load",
  /** `isolationLevel: <level>` on a command handler: the handler's transaction pins
   *  the level (`bodyIsolation`, `src/ir/plan/workflow-transaction.ts`). */
  "clause:isolation@commandHandler",
  /** `rowSecurity:` on a context's state resource: the policies, and a tenant set on
   *  every transaction (`src/ir/plan/row-security.ts`). */
  "clause:rowSecurity@resource",
  /** `index: [Task.search(title, note)]`: the index a word search is served by
   *  (`wordVectorSql`, `src/util/word-search.ts`). */
  "clause:searchIndex@resource",
  /** A part type contained more than once where only the live target tells the clauses
   *  apart: by its rows in an aggregate stored as tables, or in the root and inside another
   *  part (`partKeys`, `src/ir/plan/part-keys.ts`). */
  "contains:repeated@aggregate",
  /** A `port` declared in a context (target-language.md §10): its adapter
   *  binding, the calls on it and their effect key render on the live
   *  targets only (`src/ir/plan/ports.ts`). */
  "decl:port@context",
  /** A default that a new event-sourced aggregate starts a field at: the events of a
   *  `create` leave the field to it (`startDefault`, `src/ir/plan/first-value.ts`). */
  "default:firstValue@eventLog",
  /** A default that a new workflow instance starts a state field at, other than the zero
   *  of its type (`isStateZero`, `src/ir/plan/state-zero.ts`). */
  "default:firstValue@workflowState",
  /** A value object as the initial value of a store field
   *  (`place: Place = Place { … }`, `src/ir/util/store-init.ts`). */
  "default:storeValueObject@ui",
  /** A default on a stored event's field: a logged payload lacking the field
   *  reads it on replay (`src/ir/plan/stored-events.ts`). */
  "default:storedEvent@replay",
  /** The `signIn()` effect in a page or component `action` body: it starts the
   *  sign-in and returns to the page (`src/ir/util/session-effects.ts`). */
  "effect:signIn@action",
  /** The `signOut()` effect in a page or component `action` body: it ends the
   *  session of a ui behind `auth: ui` through the generated session module
   *  (`src/ir/util/session-effects.ts`). */
  "effect:signOut@action",
  /** An event a deployable hears from another context, whose name a third context
   *  declares too: which declaration a name stands for there is
   *  `eventHomes` (`src/ir/util/event-key.ts`), and a broker consumer passes over
   *  the other one. */
  "event:namesake@deployable",
  /** `exists <Agg>` over an aggregate of another context on the same database:
   *  the subquery and the in-app gate read that context's rows inside its read
   *  scope (`src/ir/validate/checks/exists-checks.ts`). */
  "expr:existsCrossContext@query",
  /** A query `where` testing a column against a list parameter
   *  (`ids.contains(this.id)`, `src/ir/util/list-membership.ts`). */
  "expr:listMembership@query",
  /** `list + item`: a new list, one item longer (`LIST_PLUS_ITEM`,
   *  `src/util/collection-ops.ts`). */
  "expr:listPlusItem@body",
  /** `matches(q, this.title, …)` in a query condition (`src/ir/util/word-search.ts`):
   *  every word asked starts a word of one of the fields. */
  "expr:matches@query",
  /** `Money(m)` over a built-in `Money`: the page shows `m.amount` with the
   *  code `m.currency` (`moneyDisplayValue`, `src/ir/plan/money-ops.ts`). */
  "expr:moneyDisplay@ui",
  /** `Money.zero(c)` and a `.sum` over `Money` (`moneyZero`, `moneySumPlan`,
   *  `src/ir/plan/money-ops.ts`). */
  "expr:moneyFold@body",
  /** An operator over the built-in `Money` (`src/util/money-algebra.ts`):
   *  the currency check, then the amount arithmetic (`moneyOpPlan`,
   *  `src/ir/plan/money-ops.ts`). */
  "expr:moneyOp@body",
  /** A query `where` with a leaf the parameters alone decide (`type == null`,
   *  `isParamTerm`, `src/ir/util/param-term.ts`): evaluated per call. */
  "expr:paramTerm@query",
  /** `snapshot(x)` / `changes(a, b)` (`src/ir/plan/snapshot.ts`): an aggregate's
   *  snapshot record and the field-level difference of two. */
  "expr:snapshot@body",
  /** `x with { field: value }`: a value object or a payload record with some
   *  fields replaced (`lowerWithExpr`, `src/ir/lower/lower-expr.ts`). */
  "expr:with@body",
  /** A paging field in a paged query handler's own record (`query ListBig
   *  { page: int  pageSize: int }`): it declares the route's paging parameter
   *  (`pagingControls`, `src/ir/util/paged-run.ts`). */
  "field:pagingControl@queryRecord",
  /** A folded projection over shared and tenant events: what the shared ones
   *  write is kept in a table of its own (`src/ir/plan/fold-parts.ts`). */
  "fold:sharedEvents@projection",
  /** A command a workflow sends whose handler creates or removes a row behind
   *  the aggregate's own `requires`: the handler, and the route it answers,
   *  run that gate (`callGates` at the `request` door,
   *  `src/ir/plan/gate-ladder.ts`). */
  "gate:lifecycle@sentHandler",
  /** A `rateLimited(…)` clause on a handler or command create
   *  (`src/ir/plan/rate-limit.ts`): the database counter and the 429. */
  "gate:rateLimited@entry",
  /** `policy { read <resource> requires … }` — a read gate on a resource,
   *  run ahead of a handler that reads it (`bodyReadResources`). */
  "gate:read@resource",
  /** A `requires` gate on a hand-written (`extern`) command or query handler
   *  (its gates-only body) or `extern` operation: the wrapper checks it before
   *  the hand-written code runs (`handlerHatch(…).steps`, `src/ir/plan/handler-hatch.ts`). */
  "gate:requires@extern",
  /** One deployable writing the audit (or provenance) history of contexts in
   *  more than one schema: each context keeps its own history table in its
   *  own schema (`src/ir/plan/history-tables.ts`), and a frozen backend maps
   *  one table per deployable. */
  "history:multiSchema@deployable",
  /** A projection `join` whose key is on an earlier join's row (`join Region as
   *  r on c.region`), which no backend rendered before
   *  (`src/ir/util/join-read.ts`). */
  "join:chained@projection",
  /** `unique (…) ignoring tenantOwned`: a key on tenant-owned data unique
   *  across every tenant (`uniqueKeyFields`, `src/ir/plan/unique-key.ts`). */
  "key:ignoringTenant@unique",
  /** A `frame:` on a ui or an area, a `subframe:` on an area, or the `Frame` /
   *  `Subframe` / `Nav` / `NavSection` / `NavLink` primitives in their markup or
   *  a page or component body: the frame around every routed page, the sub-frame
   *  inside it, and their menus (`src/ir/plan/page-frame.ts`). */
  "markup:frame@ui",
  /** `mask unless` on a folded projection's column: the projection's rows are
   *  redacted where they leave (`projectionRowMasks`,
   *  `src/ir/plan/mask-points.ts`). */
  "mask:projectionRow@projection",
  /** A `match` on an enum value (`match status { Draft => … }`): it lowers to
   *  the `==` tests it stands for (`overEnum`, `src/ir/lower/lower-enum-match.ts`). */
  "match:enumValue@body",
  /** A `match` on a value typed by a named union (`payload Change = Add or
   *  Drop`): a frozen backend names the matched variants after the inline union
   *  (`matchedType`, `src/ir/lower/lower-types.ts`). */
  "match:namedUnion@body",
  /** An `Ok => …` match arm in a page: the success arm of an operation that
   *  answers nothing (`awaitedAnswer`, `src/ir/plan/awaited-result.ts`). */
  "match:okArm@ui",
  /** `match await` on a routed write that is no aggregate operation: a create,
   *  a destroy, a `commandHandler` or a workflow start (`awaitedWrite`,
   *  `src/ir/plan/awaited-result.ts`). */
  "match:routedWrite@ui",
  /** An `internal` or `secret` field of an event, a folded projection or a
   *  workflow's state (`isNeverRead`, `src/ir/util/wire-access.ts`): the reads
   *  of the reference leave it out. */
  "member:hiddenField@row",
  /** An `internal` / `secret` field on a value object: the live serializers
   *  leave it off every wire (`forApiRead` over the value object's fields). */
  "member:hiddenField@valueObject",
  /** An `internal` operation: every body may call it and no api serves it
   *  (`src/language/served-operation.ts`). */
  "member:internalOperation@aggregate",
  /** An `observe` member on an aggregate: its body runs after the write of
   *  its join points, in the save's transaction (`observersOf`,
   *  `src/ir/plan/observers.ts`). */
  "member:observe@aggregate",
  /** An `observe onRead | onDisclose` member, on a context or an aggregate: its
   *  body runs before an answer is sent (`readObserversAt`,
   *  `src/ir/plan/read-observers.ts`). */
  "member:observeRead@context",
  /** An operation declared on an entity part, called by the aggregate's own bodies
   *  (`EntityPartIR.operations`). */
  "member:operation@entityPart",
  /** A member named by a word only the one name rule admits: an operation,
   *  function, `create` or enum value called by a grammar keyword or a
   *  contract verb (`operation find()`, `enum E { import }`).  Only the live
   *  targets are checked to spell them. */
  "name:keyword@member",
  /** Two enums, value objects, ids or events of one name in one deployable
   *  (`src/ir/plan/shared-names.ts`). */
  "name:shared@deployable",
  /** `money * money`, `rate / money`: a product or quotient of two exact decimals,
   *  whose digits outrun a frozen backend's working precision. */
  "op:exactProduct@body",
  /** A page that shows without sign-in, `requires true` on a ui with `auth: ui`
   *  (`src/ir/plan/public-pages.ts`). */
  "page:public@ui",
  /** A create param naming no field that the create's body reads: input only,
   *  carried on the request and never stored (`inputOnlyCreateParams`,
   *  `src/ir/plan/input-only-create.ts`). */
  "param:inputOnly@create",
  /** A link from a ui with a tenant switcher to a link-only route: the URL
   *  carries the tenant in the query, which the route reads
   *  (\`src/ir/plan/link-tenant.ts\`). */
  "param:linkTenant@route",
  /** A level rule that narrows (`own`, `when`, `where`) on an aggregate with no
   *  tenant: its floor is every row, so the caller's reach is a filter of its
   *  own (`AggregateIR.reachSlot`). */
  "policy:levelWithoutTenant@context",
  /** The registry rung (`allow [write] on <Registry> when …`): the callers
   *  its `when` admits reach every tenant's registry row, an arm of the row scope
   *  that stands without the tenant floor (`src/ir/util/row-scope.ts`). */
  "policy:registryRung@context",
  /** A hand-written (`extern`) handler in a context where a rule decides who
   *  may write a row (`write X requires …`, `allow write …`, `deny write …`, a
   *  share): its body changes a row through the repositories it is handed
   *  (`handlerHatch(…).ctx`, `src/ir/plan/handler-hatch.ts`). */
  "policy:writeRule@externHandler",
  /** `DateField { …, bind: day }`: a day input outside a form. */
  "primitive:DateField@body",
  /** `DateRangeField { …, from: …, before: … }`: two days, as the two ends of a
   *  filter. */
  "primitive:DateRangeField@body",
  /** `FilterBar { page: …, … }`: the controls of a list
   *  (`src/ir/plan/filter-controls.ts`). */
  "primitive:FilterBar@body",
  /** `InstanceView { of: … }`: the state fields of the workflow instance a
   *  routed read answers (`src/ir/plan/instance-view.ts`). */
  "primitive:InstanceView@body",
  /** The tenant switcher \`OrgSwitch {}\` in a page, component or frame
   *  (\`src/ir/plan/tenant-switch.ts\`). */
  "primitive:OrgSwitch@body",
  /** A query handler reading an event-sourced row's stored events
   *  (`Accounts.events(id)`, `src/util/event-stream.ts`): the stream read and
   *  its `<Aggregate>Event` elements render on the live targets only. */
  "read:eventStream@queryHandler",
  /** An audited aggregate's history in a system with a `tenantMembership`
   *  aggregate: each entry's actor is resolved when the trail is read, from the
   *  viewed tenant's memberships (`src/ir/plan/history-actor.ts`). */
  "read:historyActors@context",
  /** A projection whose `from` source carries a `mask unless` field, or whose
   *  row a mask nulls in part (`projectionReadMasks`,
   *  `src/ir/enrich/projection-read-masks.ts`). */
  "read:maskedSource@projection",
  /** A `tenantMembership` aggregate: every request into a tenant needs the
   *  caller's active membership there, and `currentUser.role` is that
   *  membership's role, not a token claim (`src/ir/plan/membership-role.ts`). */
  "read:membershipRole@principal",
  /** A read of a base in the middle of a `sharedTable` hierarchy, from a written route,
   *  a test or a page (`baseReadFor`, `src/ir/enrich/read-scope.ts`). */
  "read:middleBase@api",
  /** A queryHandler that returns `AuditEntry paged` over `X.history(id)`: one
   *  row's audit trail, a page at a time (`pagedRowRead`,
   *  `src/ir/util/paged-run.ts`). */
  "read:pagedHistory@queryHandler",
  /** A paged queryHandler over a workflow's instances (`W.instances()`) or a
   *  projection's rows (`P.all()`), a page at a time (`returnedListRead`,
   *  `src/ir/util/paged-run.ts`). */
  "read:pagedList@queryHandler",
  /** A projection reading another context's aggregate under its read gate,
   *  or joining an aggregate with a `mask unless` field: the read applies the
   *  producer's read contract (`producerReadContract`, `src/ir/plan/gathered-read.ts`). */
  "read:producerPolicy@projection",
  /** A queryHandler body reading a query-time projection (`P.all()`,
   *  `P.get()`, `P(args).all()`): the handler calls the reader the
   *  projection's derived route calls.  The reads the `handlers` macro
   *  writes are not refused: a frozen backend omits them and answers the slot
   *  through the derived route (`src/system/deployable-view.ts`). */
  "read:queryProjection@queryHandler",
  /** `currentUser.permissions` in a system whose `roles { }` catalogue grants
   *  permissions: a member's permissions are their role's grants, and without
   *  membership the token role's grants join the token's
   *  (`src/ir/plan/effective-permissions.ts`). */
  "read:roleGrants@principal",
  /** A handler that tests `currentUser` before it reads it (`handlesVisitors`,
   *  `src/ir/util/principal-presence.ts`): on a `requires true` route it knows a
   *  signed-in caller. */
  "read:visitorPrincipal@handler",
  /** A broadcast event of a row-ruled source: a browser receives only its
   *  name and source id (`src/ir/plan/row-ruled-events.ts`). */
  "realtime:rowRuledNotice@channel",
  /** A `response <W>Instance` record that leaves out the state field its
   *  workflow is keyed by: the instance is found by a key it is not answered
   *  with (`instanceWireShape`, `src/ir/enrich/enrichments.ts`). */
  "record:keylessInstance@workflow",
  /** A reference to a base type whose subtypes' read scope the save asks
   *  (`referencedRows`, `src/ir/plan/ref-scope.ts`). */
  "ref:base@aggregate",
  /** An `X id` in a workflow's state, its stream's events or a folded row, whose target's
   *  read scope the save asks (`stateReferences`, `src/ir/plan/ref-scope.ts`). */
  "ref:state@workflow",
  /** An `X id unchecked` field of an aggregate or part: the reference is
   *  stored as given — no admission probe, no foreign key — and following it
   *  yields `X?` (`src/ir/plan/ref-scope.ts`). */
  "ref:unchecked@aggregate",
  /** An `X id` inside a value object an aggregate or part stores, whose target
   *  is scoped by tenant: the save checks the row it names. */
  "ref:valueObject@aggregate",
  /** A `softDeletable` tenant registry: its soft-deleted row is a closed tenant,
   *  refused on every entry and dropped by delivery (`closableRegistry`,
   *  `src/ir/plan/closed-tenant.ts`). */
  "registry:closable@deployable",
  /** A route's `reply { … }` block (`{ content: raw body "text/csv", name:
   *  attachment }`): the route writes result-record fields to the raw body, the
   *  response headers and the attachment's file name. */
  "reply:route@api",
  /** A command or query handler, or a workflow `create`, that answers from the
   *  branches of its last statement: an `if let … else` whose branches
   *  `return`, a `match` that does for a result with no expected failure, or a
   *  `return` reading a `let` of its own arm (`terminalReturns`,
   *  `src/language/handler-return.ts`; `branchAnswer`,
   *  `src/ir/plan/branch-answer.ts`). */
  "result:branchReturn@entry",
  /** A hand-written (`extern`) command or query handler declaring a `T or E`
   *  result: the wrapper rolls a declared error back and answers it at its
   *  status (the call step's `declaredErrors`, `src/ir/plan/handler-hatch.ts`). */
  "result:declaredError@externHandler",
  /** A command or query handler answering an inline union with more than one
   *  non-`error` variant (`int or string`, `int or Unsettled or string`): the
   *  tagged `type` wire tells the variants apart, which the frozen backends'
   *  handler results do not carry. */
  "result:multiSuccess@handler",
  /** A returned `match` of a union result with another `match` — written, or a
   *  union-typed value re-dispatched — in one of its arms
   *  (`ReturnVariantIR.arms`, `EntryResultLeaf.nested`). */
  "result:nestedMatch@return",
  /** A hand-written (`extern`) query handler answering `T paged`: its request
   *  carries the paging controls (`writtenPageControls`,
   *  `src/ir/util/paged-run.ts`). */
  "result:pagedExtern@queryHandler",
  /** A command or query handler, or a workflow `create`, whose answered
   *  `return match { cond => value, …, else => value }` yields different
   *  variants of a `T or E` result: each arm answers its own tag
   *  (`EntryResultLeaf.cond`, `src/ir/util/entry-result.ts`). */
  "result:perArmMatch@entry",
  /** A named command `create` beside the workflow's own start, routed at
   *  `/workflows/<workflow>/<name>` (`commandStarts`). */
  "route:namedStart@workflow",
  /** A `route … send <Ctx>.<Record>` whose record a workflow `create`
   *  catches, at a path other than that workflow's own command route: the
   *  route starts the workflow (`routedStart`, `src/ir/plan/route-handler.ts`). */
  "route:workflowStart@api",
  /** A `send` of a query from a command or query handler. */
  "send:query@handler",
  /** A workflow `send` of a record whose one catcher is another workflow's
   *  `create`: the send starts that workflow (`workflowStartFor`,
   *  `src/ir/plan/workflow-start.ts`). */
  "send:workflowStart@workflow",
  /** `state persist: url { … }` on a page: the address holds the fields
   *  (`src/ir/util/url-state.ts`). */
  "state:persistUrl@page",
  /** `advance <duration>` in a `test e2e` body: the generated runtime carries
   *  the test clock, moved through a hook the reference renders
   *  (`src/ir/plan/test-clock.ts`). */
  "stmt:advance@e2e",
  /** A `fail` ahead of a handler's or workflow `create`'s own answer (an `if`
   *  branch, a loop, an arm other statements follow): the body stops there,
   *  rolls back and answers the error (`isEarlyFail`,
   *  `src/language/handler-return.ts`).  A `fail` that is the body's last
   *  answer renders everywhere. */
  "stmt:earlyFail@entry",
  /** `for x in xs { … }` in an aggregate operation or `apply`, over a list the
   *  body holds (`for-each`, `src/ir/types/stmt.ts`). */
  "stmt:for@body",
  /** `Agg.create(…) ignoring X`: the named capability's stamp is skipped for
   *  that row, and the call supplies the fields
   *  (`src/ir/plan/imported-stamps.ts`). */
  "stmt:ignoring@create",
  /** A contained part changed in place (`l.qty := q`, `bill.city := t`), and the
   *  selection of one by its id (`lines.get(id)`): `partWritesOf`,
   *  `src/ir/plan/part-writes.ts`. */
  "stmt:partWrite@body",
  /** An `update` with `patch(…)` whose body does more than gates and the
   *  patch: the frozen backends' update seam runs the patch alone. */
  "stmt:patch@operationBody",
  /** `settle`, `expect(settle).toPark()` and `fail send X` in a `test e2e`
   *  body: the delivery hooks the reference renders
   *  (`src/ir/plan/test-delivery.ts`). */
  "stmt:settle@e2e",
  /** `for o in Org.all() { … }` in a tenant-less body: the platform reads every
   *  open tenant's id, page by page (`src/ir/plan/tenant-loop.ts`). */
  "stmt:tenantLoop@workflow",
  /** An aggregate operation raising an event in another tenant (an `emit`
   *  inside its `with currentTenant = …` block): the save checks it
   *  against the partner rows and keeps its tenant
   *  (`aggregateCrossOrgEmits`, `src/ir/plan/cross-tenant-emit.ts`). */
  "stmt:withTenant@operation",
  "stmt:withTenant@workflow",
  /** A statement in a state-based `create` body that changes the new row (an
   *  assignment, `+=`, a branch, a call): the body runs on the row before its
   *  invariants are judged (`createBodyWrites`, `src/ir/util/op-gates.ts`). */
  "stmt:write@createBody",
  /** A deployable that keeps state in more than one Postgres database
   *  (`databasesOf`, `src/ir/util/databases.ts`): one connection per
   *  database, each context's code on its own. */
  "storage:severalDatabases@deployable",
  /** Two or more `tenancy using` blocks: each deployable is generated from its
   *  own tenancy's view of the system (`src/ir/util/tenancy-view.ts`). */
  "tenancy:several@system",
  /** A deployable whose `tenant:` source is a `header` or a `path`: the
   *  request names its tenant and passes the tenant-switch gate with no home tenant
   *  (`tenantSourceOf`, `src/ir/plan/tenant-source.ts`). */
  "tenant:namedSource@deployable",
  /** A `bytes(max: N)` field on a request record: the request door reads it
   *  as a raw body or a base64 JSON string and refuses one over its maximum. */
  "type:bytes@record",
  /** A `decimal(p, s)` with a size of its own (`src/util/exact-decimal.ts`): its
   *  column, its wire form and its check against the declared digits. */
  "type:exactDecimal@model",
  /** A `long` that crosses the wire (`longUsesOf`, `src/ir/plan/long-surface.ts`):
   *  a decimal string over the int64 range.  A frozen target holds and writes a
   *  JSON number, which is a different contract. */
  "type:long@wire",
  /** `mask unless` on a folded projection's column: the projection's rows are
   *  redacted where they leave (`projectionRowMasks`,
   *  `src/ir/plan/mask-points.ts`). */
  /** A payload-family record flowing into another one with the same fields
   *  (`structuralCrossings`, `src/ir/plan/structural-crossings.ts`): a frozen
   *  backend's host types keep the two records apart. */
  "type:structuralRecord@body",
  /** `on <Projection>.updated(k)`: a folded projection's completion notice. */
  "ui:readModelNotice@ui",
  /** A queue's `stats()` verb (`QueueStats`, `src/util/queue-stats.ts`). */
  "verb:stats@queue",
] as const; // ---------------------------------------------------------------------------
// Constructs added after the target freeze — rendered on the live targets
// only, refused on every frozen one.
//
// The reference pair (`platform: node`, React with the `shadcn` pack) renders
// every construct.  A frozen target (`TargetFacts.frozen`,
// `FrameworkFacts.frozen`, `PackFamilyFacts.frozen` in
// `src/platform/target-facts.ts`) takes no new rendering, so a construct that
// lands after the freeze is listed here and nowhere under a frozen target's
// directory:
//
//   1. its key joins the list below, in key order;
//   2. its detector joins `POST_FREEZE_ROWS`
//      (`src/ir/validate/checks/frozen-target-checks.ts`) — a `Record` over the
//      union, so the key cannot ship without one;
//   3. a new leaf it needs goes on the contract's LIVE half (`LiveExprLeaves`,
//      `LiveStmtLeaves`, `LiveWorkflowStmtLeaves`, `LiveWalkerSeams`), which
//      only the live targets' tables are typed with — they fail to typecheck
//      until they render it, and the frozen tables are untouched;
//   4. a new pack primitive is required only of the live packs
//      (`POST_FREEZE_PRIMITIVES`).
//
// Phase ⑦ then raises `loom.target-frozen-unsupported` wherever a model uses
// the construct on a frozen target, so the frozen emitter's missing leaf is
// unreachable on a validated model.  A frozen target is unfrozen by passing
// the conformance gate, at which point it renders these constructs and the
// list shrinks for it.
// ---------------------------------------------------------------------------

/** A construct the frozen targets do not render.  Spelled like a capability
 *  key: `<kind>:<name>@<position>` (`expr:undo@body`, `primitive:Tour@body`). */
export type PostFreezeConstruct = (typeof SORTED)[number];

/** Every post-freeze construct, in key order. */
export const POST_FREEZE_CONSTRUCTS: readonly PostFreezeConstruct[] = SORTED;

/** Pack primitive-template ids a post-freeze primitive adds.  A frozen pack
 *  does not declare them; the required-template gate asks them of the live
 *  packs only. */
export const POST_FREEZE_PRIMITIVES: readonly string[] = [
  "primitive-frame",
  "primitive-subframe",
  "primitive-nav",
  "primitive-nav-section",
  "primitive-nav-link",
  "primitive-choice-field",
  "primitive-date-range-field",
  "primitive-draft-field",
  "primitive-filter-bar",
];

/** The primitives of a frame and its menus (`markup:frame@ui`). */
export const FRAME_PRIMITIVES: readonly string[] = [
  "Frame",
  "Subframe",
  "Nav",
  "NavSection",
  "NavLink",
];

/** Every page primitive a frozen target refuses by construct, by call name. */
export const POST_FREEZE_CALLS: readonly string[] = [
  ...FRAME_PRIMITIVES,
  "DateField",
  "DateRangeField",
  "FilterBar",
  "InstanceView",
  "OrgSwitch",
];
