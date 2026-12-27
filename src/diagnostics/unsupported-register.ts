// ---------------------------------------------------------------------------
// The `*-unsupported` register (M-T9.27).
//
// Every diagnostic code in `src/` carrying an `-unsupported` / `-backend`
// suffix is WORK — either now (`gap`) or later (`scope`).  That invariant is
// the point of this file.
//
//   gap    — a target hasn't implemented it yet.  A TODO.  DRAINS TO ZERO.
//   seam   — the gate's membership set already names EVERY shipping target
//            (or is empty), so it can fire only for a target that does not
//            exist yet, or for a deployable that hosts no backend at all.  Not
//            work on any shipping target; kept as the seam the NEXT
//            backend/frontend gates on until it ports (Wave C2's coordinator
//            commit, 2026-09-13 — see LATENT ROWS below).
//   scope  — a declared v1 limit with a named successor.  Owned by a mission;
//            becomes a `gap` when that mission starts, or is renamed out (as
//            below) if the limit is re-justified as permanent.
//
// WHAT DOES NOT BELONG HERE.  The suffix reads like one family — "this target
// can't do this yet" — which is exactly how a permanent-shaped artifact (a
// stable `loom.*` identity, documented beside real rules, matched in tests like
// real rules) comes to stand in for a temporary condition.  A code that is NOT
// work does not carry the suffix and does not get a row:
//
//   * semantically impossible or deliberately refused — `-invalid`
//     (`projection-groupby-join`: a join is a by-id load AFTER the query, so it
//     cannot compose with `group by`);
//   * parses and does nothing — `-no-effect`;
//   * not in a closed vocabulary, or a plain misuse error — `-unknown`
//     (`auth-ui-on-backend` is a misuse error; `ui-handler-unsupported` a closed
//     statement vocabulary).
//
// Leaving those here would stall any drain sprint on rows nothing can close.
//
// The lasting lesson: NO NAMING CONVENTION separates these.  The classification
// is a reviewed field, not something derivable from the code name — which is
// why `kind` is written down per row.
//
// `verified` marks rows whose classification a human has confirmed against the
// emission site.  Rows land `false` and are promoted on review.
//
// LATENT ROWS — the `seam` kind.  Some gates' Sets (PROJECTION_READ_FRAMEWORKS,
// TABLE_FILTER_FRAMEWORKS, …) name every shipping FRONTEND, so the gate
// fires for nothing that exists; and some backend gates fire only for a
// context no backend deployable hosts at all.  The frontend gates are kept as
// the seam the NEXT frontend gates on until it ports, the pattern
// the projection-read capability row documents at ui-framework-checks.ts.  (There is deliberately no
// BACKEND support set naming all five backends: such a set gates nothing, and
// when partial support appears the validator code is the honest place for
// it.  A backend gate that remains does so for its reachable no-backend arm.)
// Their rows stay too,
// because the code IS still emitted in `src/` and that invariant demands a
// row — but they are `kind: "seam"`, not `gap`, so `openGaps()` (and the
// `MAX_OPEN_GAPS` pin) counts only rows a SHIPPING target has left undone.
// Until Wave C2 they sat under `gap` with "latent seam" / "dormant" /
// "unreachable backstop" in their `what` (24 of 51 rows); the plan's exit
// criterion is `MAX_OPEN_GAPS` = 0 LIVE rows, which the prose marker could
// not express.  A seam row drains only when the gate itself is deleted (a
// decision about the seam) or when a new target ports and the row becomes a
// live `gap` for it; `latentSeams()` lists them, pinned exactly in the test.
//
// GATED BY `test/system/unsupported-register.test.ts`: every suffixed code in
// `src/` must appear here and every row must still be emitted, so a new gap
// cannot be minted silently and a drained one cannot linger.  When a `gap`
// closes, DELETE ITS ROW in the same PR.
// ---------------------------------------------------------------------------

/** How a `*-unsupported` code relates to work — now or later.  See the header.
 *  A code that is NEITHER (impossible, refused, or a plain rule) does not
 *  belong in the suffix at all — rename it, per the header. */
export type UnsupportedKind = "gap" | "seam" | "scope";

export interface UnsupportedEntry {
  /** The `loom.*` diagnostic code. */
  code: string;
  kind: UnsupportedKind;
  /** `src/<file>.ts#<declaration>`: the top-level declaration that raises the
   *  code.  Named by symbol, not line, so an unrelated edit elsewhere in the
   *  file cannot move the citation; the register test resolves it and requires
   *  the declaration to emit this row's code. */
  site: string;
  /** One line: what the code refuses. */
  what: string;
  /** Owning work item, where one exists: a GitHub issue or PR (`#NNNN`).  A
   *  `gap` without one is unowned work. */
  mission?: string;
  /** Classification confirmed against the emission site by a human. */
  verified?: boolean;
}

export const UNSUPPORTED_REGISTER: readonly UnsupportedEntry[] = [
  {
    code: "loom.theme-token-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/theme-token-checks.ts#validateThemeTokens",
    what:
      "A `theme {}` token the deployable's design does not honour (`src/util/theme-tokens.ts`): " +
      "the semantic colours on most packs, every token on shadcnVue, Feliz and Flutter.  A pack " +
      "that wires the token drops it from the refusal.",
    mission: "#6548",
    verified: false,
  },
  // -------------------------------------------------------------------------
  // gap — real parity TODOs.  This is the sprint backlog.  Drains to zero.
  // -------------------------------------------------------------------------
  {
    code: "loom.paged-list-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/projection-backend-checks.ts#validatePagedQueryHandlerShape",
    what:
      "`let r = Repo.all()  return r` in a paged queryHandler over an aggregate whose list read " +
      "is not paged in SQL (event-log, document, embedded, an inheritance member, an abstract " +
      "base): the handler pages through the derived list read, which Elixir does not page for " +
      "those shapes.  Lifting it completes ruling 299." +
      "  Elixir is frozen, so the limit stands with no owning work while it is.",
  },
  {
    code: "loom.observe-persistence-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/observe-checks.ts#validateObservers",
    what:
      "an `observe` member on an aggregate a `persistence: mikroorm` node deployable hosts: the " +
      "observer step renders in the drizzle repository's save and delete only.  A context with a " +
      "read observer (`is readAudited`, `is disclosureAudited`) is refused there too " +
      "(`read-observe-checks.ts`): a read is recorded through the drizzle repositories only",
    mission: "#7261",
  },
  {
    code: "loom.disclosure-dead-letter-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/read-observe-checks.ts#validateDisclosures",
    what:
      "a disclosure-audited context that opens its dead letters while a parked event holds a " +
      "`sensitive(…)` field: a read of a dead letter's `payload` is not recorded",
    mission: "#8376",
  },
  {
    code: "loom.datasource-several-databases-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/workflow-send-checks.ts#checkDelivery",
    what:
      "a workflow `send` to another database of a `persistence: mikroorm` deployable (the " +
      "effect-keyed send renders on drizzle only)",
    mission: "#7843",
  },
  {
    code: "loom.workflow-send-outbox-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/workflow-send-checks.ts#checkDelivery",
    what:
      "a workflow `send` to a context on another storage of the same deployable: it needs the " +
      "command outbox.  A send to another deployable is refused for good (ruling 783: ask " +
      "through the api, tell through events) and its text says so",
    mission: "#6232",
  },
  {
    code: "loom.elixir-match-stmt-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/elixir-match-stmt-checks.ts#validateElixirMatchStatements",
    what:
      "FIVE narrow sub-shapes of the statement `match` in a body an elixir deployable emits, " +
      "`scope` under **D-ELIXIR-IF-BRANCH**.  The statement ITSELF " +
      "renders: an operation rebinds `record` through a value-producing `case` " +
      "(`vanilla/match-stmt-emit.ts`), a domain service's tail `case` is its value, and a " +
      "workflow / handler / reactor body runs it as one `{:ok, _} <- (case … end)` with-clause.  " +
      "What is left: `#return-in-arm`, `#guard-in-arm`, `#arm-statement` and `#event-sourced` " +
      "(an event-sourced command body or `persistedAs: eventLog` workflow handler) — each a change to how " +
      "a Phoenix body is built — and `#multi-success`: a union subject with two " +
      "success variants, whose `{:ok, value}` tuples carry no tag on Phoenix (the expression " +
      "`match` reads the same untagged tuple), so telling them apart needs the success value " +
      "tagged at every `or`-returning producer." +
      "  Elixir is frozen, so the limit stands with no owning work while it is.",
  },
  {
    code: "loom.containment-part-repeated-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/repeated-containment-checks.ts#validateRepeatedContainments",
    what:
      "an aggregate stored as tables that contains one part type more than once, twice in the " +
      "root or in the root and inside another part.  A part's table keys its rows by their parent " +
      "and has no column for the clause they belong to.  The embedded, document and event-sourced " +
      "shapes hold each clause apart and accept it, except (`#mixed`) one in the root and one " +
      "inside another part, whose class would need its parent in one place and not in the other.",
    mission: "#8682",
  },
  {
    code: "loom.assign-into-part-unsupported",
    kind: "scope",
    site: "src/language/validators/value-sites.ts#checkAssignInto",
    what:
      "an assignment whose path goes into a contained part — `bill.city := t`, `bill.tags += t`, " +
      "or deeper — in an operation or an `apply`.  A part's class has no write to one of its " +
      "fields that runs the part's invariants.  Replacing the part (`bill := Bill { … }`) works, " +
      "and gives it a new id.",
    mission: "#8653",
  },
  {
    code: "loom.assign-through-local-unsupported",
    kind: "scope",
    site: "src/language/validators/statements.ts#checkAssignThroughLocal",
    what:
      "an aggregate-operation assignment whose path writes through a local — `let task = " +
      "tasks.where(…).first; task.status := Done`, or the same through a parameter.  An " +
      "assignment target is a path rooted at a stored member of `this` (`PathIR`), so a write " +
      "to one element of a containment selected into a local has no representation for the " +
      "five backends to render.  The successor is a target rooted at the local, rendered as a " +
      "write to the selected part on every backend.",
    mission: "#5179",
    verified: false,
  },
  {
    code: "loom.workflow-return-type-unsupported",
    kind: "scope",
    site: "src/language/validators/structural.ts#checkWorkflowCreateReturn",
    what:
      "a routed entry point's result that is (or has a success variant that is) a value " +
      "object / decimal / money / date / datetime, and a workflow `create`'s plain (non-union) " +
      "aggregate or payload result.  Shipped: `X id` / `string` / `int` / `long` / `bool`, the " +
      "create's own workflow (`return this`, its instance state), and `T or E` unions whose " +
      "success variants are those or payloads or aggregates (answered as `<Agg>Response`).  " +
      "(The `persistedAs: eventLog` refusal is a permanent rule with its own code, " +
      "`loom.workflow-return-event-sourced`.)",
    mission: "#4572",
    verified: false,
  },
  {
    code: "loom.api-call-principal-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/resource-capability-checks.ts#validateApiCallPrincipal",
    what:
      "a typed call to an api whose server requires auth, made with no request principal " +
      "to forward: from an event reactor (an event-triggered create, an `on(…)`, a timer " +
      "tick or a broker consumer), or from a deployable that authenticates no one.  Every " +
      "backend forwards only the caller's own credential; a service credential is not " +
      "emitted yet.",
    mission: "#4804",
    verified: false,
  },
  {
    code: "loom.auth-ui-unsupported-framework",
    kind: "seam",
    site: "src/ir/validate/checks/ui-framework-checks.ts#validateAuthUiFramework",
    what: "`auth: ui` ships on every frontend; the seam a NEW one gates on",
    mission: "#3328",
  },
  {
    code: "loom.context-test-unsupported",
    kind: "seam",
    site: "src/language/validators/test-placement.ts#checkTestPlacement",
    what:
      "context-level `test` whose target context no backend deployable hosts — every backend " +
      "renders context integration tests, so only a frontend-only host warns",
    mission: "#3378",
  },
  {
    code: "loom.policy-scope-inheritance-unsupported",
    kind: "gap",
    // Raised by `push(…)` in policy-scope-checks.ts; this is the capability
    // table's verdict that names it for the shareable × hierarchy cells.
    site: "src/util/target-capabilities.ts#SHARE_RULES_ON_HIERARCHY",
    what:
      "a composing policy rule — a row rule, an `own` / `when` level, or the share rules a " +
      "`shareable` aggregate unfolds to — on an aggregate in an inheritance hierarchy: the " +
      "composed scope would need per-subtype hosting on the shared or per-concrete table",
    mission: "#5074",
  },
  {
    code: "loom.exists-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/exists-checks.ts#checkContext",
    what:
      "an `exists <Agg> as … where …` query predicate over the filtered row's own aggregate (a " +
      "self-correlated EXISTS needs a second alias of the same table), or an `exists` with an " +
      "event-sourced, document/embedded or inheritance-hierarchy aggregate on either side (no " +
      "plain relational state table to subquery or read) — on every backend alike; and, on a " +
      "host that cannot spell it, a reference-collection membership inside an `exists`",
    mission: "#5163",
  },
  {
    code: "loom.projection-abstract-source-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/projection-backend-checks.ts#validateAbstractProjectionSources",
    what:
      "a query-time projection reading an abstract aggregate that has no polymorphic read (an " +
      "intermediate `sharedTable` abstract, or one no concrete extends), on every backend; and a " +
      "per-row read of, or `join` onto, any abstract base on the frozen dotnet / java / python " +
      "backends, whose emitters have no base find",
  },
  {
    code: "loom.projection-cross-context-source-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/projection-backend-checks.ts#validateCrossContextRepositoryProjections",
    what:
      "a per-row (repository-sourced) query-time projection reading an aggregate declared in " +
      "ANOTHER context, on python / .NET: their repository emitters synthesise the source " +
      "find only from projections in the aggregate's own context, so the route called a method " +
      "never emitted.  node, java and elixir resolve the home context and emit it; the direct-table " +
      "arms work everywhere.",
    mission: "#4595",
  },
  {
    code: "loom.dapper-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/orm-adapter-checks.ts#validateDapperSupport",
    what:
      "the .NET Dapper residue after full EF parity: an AGGREGATING query-time projection over a " +
      "document/event-sourced source, and a dataSource `tablePrefix:` (`#schema-ignored`, " +
      "migration-checks.ts `validateTablePrefixSupport`) — the repositories name every " +
      "table unprefixed.  Dapper applies the shared MigrationsIR as versioned migrations " +
      "(`dapper-migrations.ts`) in the binding's schema." +
      "  Dapper (.NET) is frozen, so the limit stands with no owning work while it is.",
  },
  {
    code: "loom.component-children-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/ui-framework-checks.ts#validateComponentChildrenSupport",
    what:
      "an EXTERN user component invoked WITH CHILDREN on angular.  The WALKED half DRAINED in " +
      "wave C2 packet 2h: Loom emits that class and stamps its selector, so its call site is " +
      "`<app-x [p]='…'>children</app-x>` with the class in the page's standalone `imports: []`, " +
      "and the children land in the body's `Slot { }` (`<ng-content>`).  What is left is the " +
      "`extern` flavour, and it is a LANGUAGE limit rather than an Angular TODO: an extern " +
      "component is a hand-written Angular class whose `@Component({ selector })` is the " +
      "author's, so Loom cannot spell a tag for it and must invoke it through `<ng-container " +
      "[ngComponentOutlet]=…>`, which has no content-projection channel (`ngComponentOutletContent` " +
      "takes pre-built DOM nodes, TS-side only).  Addressing it by tag needs a SURFACE — a " +
      "selector clause on `extern from` — which is D-ANGULAR-EXTERN-CHILDREN's successor, " +
      "M-T1.33.  Raised as a WARNING, not an error: #2734 made the same drop visible at the call " +
      "site with a degradation comment in the emitted Angular, so the comment documents the loss " +
      "in the output while this diagnostic tells the author at compile time — and neither half " +
      "refuses a model that has always generated.  Angular is frozen, so the limit stands " +
      "with no owning work while it is.",
    verified: true,
  },
  {
    code: "loom.page-form-locals-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/ui-framework-checks.ts#validateFormLocalCollisions",
    what:
      "two forms on ONE page whose generated page-local bindings collide.  Every JS frontend " +
      "splices a form's mutation hook + form handle in as page-scope consts named by the design " +
      "pack's `form-of-decls`/`form-op-decls` templates, and react/svelte/vue name them BARE " +
      "(`create`, `form`, `register`, `handleSubmit`), so a second form redeclares them — react " +
      "and svelte fail the generated build (TS2300), vue DEDUPES and silently submits the first " +
      "form's mutation with the first form's schema.  ANGULAR IS NOT COVERED — it emits the " +
      "shape correctly: its locals are aggregate-scoped, and #2734 gave a second same-aggregate " +
      "form an ordinal suffix (`itemCreate2`, `onSubmitItem2`), so every declaration appears " +
      "exactly once.  Drained by threading that same per-FORM ordinal through the ~68 " +
      "react/vue/svelte pack templates that hardcode those names; that PR deletes this gate, " +
      "this row, and lowers the pin.",
    mission: "#3933",
  },
  {
    // ONE code for every row of the per-target capability table
    // (`src/util/target-capabilities.ts`); each refused row carries its own
    // reason as `loom.target-unsupported#<slug>`.  The table, not this row,
    // classifies each cell — `test/system/target-capability-table.test.ts`
    // proves every supported cell renders and every refused one is raised.
    code: "loom.target-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/target-capability-checks.ts#refused",
    what:
      "a construct × position, or a feature pair, its target cannot render, per the capability " +
      "table.  `DataGrid` on flutter and phoenixLiveView is a settled never (D-DATAGRID-TARGETS); " +
      "the `#feature-composition-broken` / `#feature-composition-unwitnessed` cells are gaps, " +
      "each lifted by a corpus fixture that runs the pair on that backend (#4028), and so is a " +
      "`tenantOwned` event-sourced aggregate on node's mikroorm (`#tenant-owned-event-sourced`, #4686), " +
      "and a reference to a `tenantOwned` target persisted by a non-relational save " +
      "(`#reference-admission-unrealized`, #5565), a criterion read over a tenant-scoped event " +
      "stream on .NET (`#tenant-event-retrieval-unscoped`, #7859), and a save-time precondition on a " +
      "`shape: document` aggregate (`#save-precondition-unrendered`)",
    mission: "#3592",
    verified: true,
  },
  {
    code: "loom.event-sourcing-backend-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/storage-inheritance-checks.ts#validateEventSourcedStorage",
    what:
      "`persistedAs: eventLog` storage ships on every backend — fires only when no backend " +
      "deployable hosts the context",
  },
  {
    // The TARGET-AGNOSTIC half, promoted out of the Feliz row below in wave C2
    // packet 2i (audit F66).  Every frontend resolves a `match await` subject to
    // an aggregate instance op and renders nothing else — the four JS walkers
    // emitted `await Promise.reject(…)` from a clean `.ddd`, LiveView threw at
    // codegen, and only Feliz / Flutter said so, behind a platform check.
    code: "loom.async-effect-subject-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/store-checks.ts#validateStores",
    what:
      "`match await <subject>` whose subject is not an aggregate INSTANCE operation.  The " +
      "reachable population was CENSUSED in wave C2 packet 2l by spelling every candidate " +
      "subject and parsing it, and it is exactly THREE shapes: (1) `match await " +
      "<api>.<Workflow>(args)` — a workflow run, which is the only DRAINABLE one and the real " +
      "work behind this row (a different route shape, `POST /workflows/<wf>`, with its own " +
      "result projection on each of the seven frontend emitters); (2) `match await " +
      "<api>.<Agg>.all` — a collection READ, which has no command to await; (3) `match await " +
      "<state field>`.  (2) and (3) are nonsense the statement form could not otherwise " +
      "refuse, because a `StmtIR.variant-match`'s `subjectType` is the typing pass's answer " +
      "and so cannot reach `loom.match-non-union-subject` — so the row " +
      "will NOT reach zero by building; when the workflow subject lands, what is left is a " +
      "permanent refusal and the row re-classes `scope`.  Two shapes a reader might expect " +
      "here are NOT this row's: a dotted workflow (`<api>.<Workflow>.run(…)`) and a " +
      "domain-service call are both refused earlier, by scope resolution (\"Aggregate 'X' not " +
      'found in api"), so they never reach the classifier',
    mission: "#3328",
  },
  {
    code: "loom.ui-body-feature-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/ui-body-vocabulary-checks.ts#validateUiBodyVocabulary",
    what:
      "the per-target frontend body vocabulary (`UI_BODY_FEATURE_RENDERERS`): on Feliz a " +
      "block lambda or an action value inside an action, a `match await` nested in an arm / in a " +
      "store action / beside other statements, and a find read with a composite " +
      "parameter, a non-aggregate return or an argument not in scope in `init`; on Flutter a " +
      "nested or store-action `match await`; and the string regex " +
      "`.matches(…)` on every frontend but LiveView.  Every cell is generated by " +
      "`ui-body-vocabulary-census.test.ts`, which pins why each refusal is still needed",
    mission: "#4087",
  },
  {
    code: "loom.feliz-async-effect-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/store-checks.ts#validateStores",
    what:
      "`match await` on Feliz in a COMPONENT host — the Feliz generator projects async effects " +
      "only on pages (the trigger id comes from the host page's route `:id`), so a component " +
      "action's effect would be silently dropped.  The SUBJECT half moved to the " +
      "target-agnostic `loom.async-effect-subject-unsupported` (F66)." +
      "  Feliz is frozen, so the limit stands with no owning work while it is.",
  },
  {
    code: "loom.field-mask-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/storage-inheritance-checks.ts#validateFieldMask",
    what:
      "`mask unless` read redaction ships on every backend — fires only when no backend " +
      "deployable hosts the context",
  },
  {
    code: "loom.flutter-async-effect-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/store-checks.ts#validateStores",
    what:
      "`match await` in a COMPONENT action.  RE-CLASSED `gap` -> `scope` under " +
      "**D-FLUTTER-COMPONENT-BINDINGS**: `match await <api>.<Agg>.<op>()` on an INSTANCE " +
      "operation posts to `/<coll>/$id/<op>`, so it needs the ROUTE `id` — and a component " +
      "has no route by construction.  The only candidate binding (a component param spelled " +
      "`id` inherits its caller's route arg) makes `id` a magic parameter NAME whose meaning " +
      "depends on where the caller happens to sit, so the decision refuses it.  Measured on " +
      "this tree by bypassing the filter: the component path has no `variant-match` arm at " +
      "all and reaches `renderNotifierStmt`'s internal floor THROW (the page path intercepts " +
      "the kind one level up), so this row guards a codegen crash rather than a degradation.  " +
      "M-T1.34 closes the `ref`-backed half of the same family (a component holding a " +
      "Riverpod `WidgetRef` — stores, `currentUser`, reads) and re-narrows this gate's " +
      "message to name the `id` as the only remaining cause.  Flutter is frozen, so the limit " +
      "stands with no owning work while it is",
  },
  {
    code: "loom.flutter-primitive-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/ui-framework-checks.ts#validateFlutterPrimitiveSupport",
    what:
      "every page primitive now renders on Flutter — FLUTTER_UNRENDERED_PRIMITIVES " +
      "(src/util/flutter-deferred-primitives.ts) is EMPTY, so the gate is a dormant re-arm net",
    mission: "#3328",
  },
  {
    code: "loom.flutter-action-body-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/ui-framework-checks.ts#validateFlutterActionBodies",
    what:
      "ONE Flutter action-body shape left, down from two: a `match await` on one of the five " +
      "STANDARD aggregate ops (the async-effect emitter resolves its op through " +
      "`agg.operations`, which holds only DECLARED ones).  The `toast(…)` VIEW-EFFECT arm is " +
      "DRAINED (wave C2 packet 2l): a Riverpod Notifier still holds no BuildContext, so it " +
      "reaches the live ScaffoldMessenger through a generated `lib/toast.dart` bridge — a " +
      "`GlobalKey<ScaffoldMessengerState>` installed on MaterialApp, the same shape " +
      "`navigate(…)` has used since Wave C1 packet 1e-ii, emitted use-driven off one marker so " +
      "a non-toasting app stays byte-identical.  A realtime handler's toast is IN the widget " +
      "tree (`AppRealtime`) and deliberately keeps `ScaffoldMessenger.maybeOf(context)`.  Both " +
      "shapes emitted a `// TODO(flutter full-parity)` comment into the Dart before Wave C1 " +
      "1d-ii — the action was wired and silently did nothing." +
      "  Flutter is frozen, so the limit stands with no owning work while it is.",
  },
  {
    code: "loom.frontend-prop-type-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/ui-framework-checks.ts#validateFrontendPropTypes",
    what:
      "a declared `component` param / `extern` function signature type the shared TypeScript " +
      "prop layer has no spelling for. The three shapes this row was opened for — `money`, " +
      "`File`, a `valueobject` — LANDED in wave C2 (packet 2k) on all four TS-prop " +
      "frontends: `money` spells `Decimal` (decimal.js, requested through a sentinel so the " +
      "file keeps its single default import), `File` and a `valueobject` spell their wire " +
      "shape STRUCTURALLY (there is no emitted `FileRef` alias, and a `<VO>Schema` lives " +
      "inside whichever aggregate's api module reaches it, so neither has an import path a " +
      "prop could name). Angular's private `angularWireType` copy, which answered `unknown` " +
      "for all three instead of throwing, spells the same three now. What is left is the " +
      "CARRIER kinds — `union`, `genericInstance`, `none` — which every backend now emits (the " +
      "backend generic-carrier / union gates were deleted once all five shipped them); this " +
      "row stays latent: a seam for the next type kind, which is what this kind is for. `FRONTEND_PROP_PRIMITIVES` now holds every member of `PrimitiveName`, " +
      "pinned by test/ir/frontend-prop-type-support.test.ts against the emitters themselves",
    mission: "#3328",
  },
  {
    code: "loom.frontend-collection-op-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/ui-collection-display-checks.ts#checkFrontendCollectionOps",
    what:
      "EIGHT of the seventeen stdlib collection ops over a collection receiver in a " +
      "walker-rendered page/component/store expression. The nine that RESHAPE a collection " +
      "(count / where / any / all / map / sortBy / take / skip / join) render on all six " +
      "frontends, Phoenix LiveView included. The eight refused are the ones the " +
      "frontends genuinely disagree about, all on REPRESENTATION: `sum`/`min`/`max`/`avg` " +
      "fold arithmetic and money is a decimal.js/Elixir `Decimal` object on JS+HEEx but a " +
      "native scalar on feliz/flutter; `first`/`firstOrNull` differ on partiality and on the " +
      "optional type (`undefined` vs a raising `List.head`; `T | null` vs `'T option`); " +
      "`distinct`/`contains` need value equality, which flutter's wire models have no " +
      "`operator ==` for. Target-agnostic — no per-framework carve-out remains",
    mission: "#3328",
  },
  {
    code: "loom.if-stmt-page-body-unsupported",
    kind: "scope",
    // Owner: **D-PAGE-BODY-EXPRESSION** ruled the limit permanent in substance —
    // a page body is an expression tree on all six frontends and the ternary /
    // value-`match` spellings already render everywhere — and pointed the row at
    // M-T1.20, which already IS the register of frontend refusals accepted in
    // `.ddd`.  Unlike its neighbours there, this one is not per-target: all six
    // refuse it, which is what makes it a surface decision rather than a port.
    site: "src/ir/validate/checks/if-stmt-checks.ts#validatePageBodyIf",
    what:
      "the `if` STATEMENT in a `ui` page / component / store body, on EVERY frontend.  A page body " +
      "is an expression tree — a condition is a VALUE there (`cond ? a : b`, `match`) — and no " +
      "frontend emitter (JS walker / Feliz update / Flutter notifier / HEEx handler) has a " +
      "statement-position conditional.  A declared limit of the page surface, not a per-target gap: " +
      "it would be lifted by a decision to give page bodies statement-form control flow " +
      "(**D-PAGE-BODY-EXPRESSION** declined to)",
    mission: "#3328",
    verified: true,
  },
  {
    code: "loom.mikroorm-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/migration-checks.ts#validateTablePrefixSupport",
    what:
      "on MikroORM: a dataSource `tablePrefix:` (`#schema-ignored`) — the entities name every " +
      "table unprefixed and reach the binding's schema through the connection's " +
      "`search_path`, which cannot apply a prefix.  The adapter applies the shared migration " +
      "chain, so declared migration steps and a `schema:` placement are honoured",
    mission: "#4551",
  },
  {
    code: "loom.audit-store-persistence-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/table-name-checks.ts#validateHostedTableCollisions",
    what:
      "on MikroORM: two contexts of one deployable that both use the audit store — each keeps its " +
      "own `audit_entries` table in its own schema, and the entities name a table without its " +
      "schema.  Drizzle names the schema and renders both",
    mission: "#4551",
  },

  {
    code: "loom.polymorphic-id-ref-unsupported",
    kind: "gap",
    site: "src/language/validators/inheritance.ts#checkInheritance",
    what:
      "a `<Base> id` reference to a TPC (`ownTable`) abstract base — no single table to key the " +
      "FK against; an all-shared TPH base IS allowed (mixed strategy has its own code).  The " +
      "REPRESENTATION is now ruled (**D-POLYMORPHIC-ID-REPRESENTATION**, wave C2 packet 2n): a " +
      "plain id column, NO foreign key and NO discriminator, read through the delegating " +
      "polymorphic base reader M-T5.7 already ships.  Measured with the gate bypassed, the " +
      "SCHEMA needs no change at all — `migrations-builder`'s M-T4.4 filter already drops an FK " +
      "whose target table does not exist, and a TPC base owns none, so node emits " +
      "`payment_id UUID NOT NULL` + its index and nothing else.  What is left is TWO IDENTITY " +
      "TYPES: java (`src/generator/java/index.ts`) and dotnet " +
      "(`src/generator/dotnet/context-scaffolding-emit.ts`) both skip `<Base>Id` for an abstract " +
      "TPC base while their entity/configuration emitters REFERENCE it, so both fail to compile; " +
      "node / python / elixir are already correct.  Drain condition: emit those two, narrow the " +
      "sibling `loom.polymorphic-id-ref-mixed-strategy` predicate to a `sharedTable` base (it " +
      "fires on a PURE TPC hierarchy once this arm goes), and settle the id-FOLLOW path " +
      "(`id-follow.ts` bulk load, a query-time `join <Base>`), which packet 2n did not exercise",
    mission: "#3372",
  },
  {
    code: "loom.provenanced-backend-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/storage-inheritance-checks.ts#validateProvenancedStorage",
    what:
      "the provenance runtime (lineage column + history flush) ships on every backend — fires " +
      "only when no backend deployable hosts the context",
  },
  {
    code: "loom.saving-shape-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/datasource-checks.ts#validateSavingShapeSupport",
    what:
      "re-classified from a live latent seam to a dormant one: every platform key already in " +
      "PLATFORM_SAVING_SHAPES (dotnet/node/elixir/python/java) lists all three SavingShape values, so `supported.includes(shape)` cannot " +
      "fail for any of them — and a platform NOT yet in the map is SKIPPED " +
      "(`if (!base) continue`), not flagged, so this isn't even the seam a brand-new backend " +
      "gates on the way PROJECTION_READ_FRAMEWORKS-shaped rows are.  An unreachable backstop for the day " +
      "a platform is registered with a genuinely partial shape list",
    mission: "#3388",
  },
  {
    code: "loom.store-lifetime-target-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/store-checks.ts#validateStores",
    what:
      "a persisted store field with no total F# (feliz) or Dart (flutter) codec.  BOTH halves " +
      "narrowed across wave C2 (feliz in packets 2i + 2l, flutter in packet 2j) to exactly the " +
      "cells that would need a RECORD codec the store path does not emit — `File`, `valueobject`, " +
      "`entity` and arrays of them.  Feliz: `datetime`/`guid` grew " +
      "`System.DateTime.TryParse`/`System.Guid.TryParse` arms, an enum rides F# as `string`, list " +
      "elements cover every scalar, and packet 2l added the `optional` arm (a `'T option` cell) at " +
      "EVERY tier.  Flutter: a nullable scalar and a `json` cell persist, but a nullable cell is " +
      "still refused at the `url` tier for a measured reason (no null-distinguishing `copyWith` " +
      "sentinel in the shared state class) — Feliz has no such cause, since its `StoreUrlChanged` " +
      "arm rebuilds the record field from the loader, so `felizPersistCodec` takes no tier at all.  " +
      "That tier difference is now the ONLY disagreement between the two tables and is pinned in " +
      "both directions by test/ir/util/persist-codec-divergence.test.ts; every TYPE agrees." +
      "  Feliz and Flutter are frozen, so the limit stands with no owning work while it is.",
  },
  {
    code: "loom.table-filter-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/ui-collection-display-checks.ts#checkTableFilterSupport",
    what:
      "`Table { filter: <state> }` on a framework with no filter seam.  LATENT seam for a NEW " +
      "frontend: `TABLE_FILTER_FRAMEWORKS` now names every `framework:` the grammar admits.  " +
      "The six `walkBody` targets declare `renderFilteredRows` + `renderFilterInput`, and wave " +
      "HEEx's `renderTable` override renders the same pair — the bound " +
      '`<.input type="search">` (same `data-testid="table-filter"` the React seam uses) plus ' +
      "`DataTable.filter_rows/2` around the bound rows, which walks every row value " +
      "case-insensitively exactly as React's `Object.values(row)` filter does.  No server-side " +
      "`list/4` filter param was needed: the client leg filters the bound list, and a " +
      "SERVER-paged table's filter is refused by the sibling code " +
      "`loom.table-filter-server-paged`, which is where that slice is tracked",
    verified: true,
  },
  {
    code: "loom.modal-controlled-op-form-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/ui-collection-display-checks.ts#checkControlledModalOpForm",
    what:
      "`Modal { open: <stateBool>, OperationForm { … } }` on react / vue / svelte / flutter, " +
      "where `emitModal` only reaches the state-controlled path when there is NO form child and " +
      "otherwise degrades the WHOLE modal to a comment.  Angular and Feliz fork the primitive " +
      "and render the form, and HEEx's `renderModal` handles it, so this is a per-target gap, " +
      "not a rejected shape.  Drains when the four render the controlled shell around the " +
      "recorded OperationFormState",
    mission: "#7256",
  },
  {
    code: "loom.toast-message-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/ui-action-body-checks.ts#checkToastMessages",
    what:
      "an `on <chan>.<Event> { toast(<expr>) }` message outside the subset all FOUR realtime " +
      "renderers implement.  NARROWED 2026-09-02: a member access CHAIN of any depth off the " +
      "event binding (`e.order.id`) now renders on all four, so what remains refused is a " +
      "conversion (`string(e.at)`), a method call (`e.name.toUpper()`), a ternary, and a chain " +
      "rooted at anything but the binding (`currentUser.email`).  Not latent and not " +
      "per-target: the four `switch`es are arm-for-arm identical (`_frontend/realtime.ts`, " +
      "`feliz/realtime.ts`, `elixir/realtime-liveview.ts`, `flutter/realtime.ts`) and each " +
      "still THROWS on the remainder, so the gate replaces a codegen abort.  Drains when the " +
      "renderers grow the general expression path (they would then share the walker's " +
      "expression emitter rather than four hand-written subsets)",
    mission: "#7257",
  },
  {
    code: "loom.ui-gate-expr-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/ui-framework-checks.ts#validatePageGateExprs",
    what:
      "a page `requires <expr>` gate outside the client-evaluable subset all THREE closed gate " +
      "renderers implement (`_frontend/gate-expr.ts` for React/Vue/Svelte/Angular, " +
      "`feliz/auth-gate.ts`, `flutter/auth-gate.ts`).  The exact twin of the " +
      "`toast-message-unsupported` row above, found by the same method: the three `switch`es " +
      "are arm-for-arm identical and each THROWS on the remainder, so a gate carrying a " +
      'conversion (`string(currentUser.role) == "admin"`), a call, a list, a `match` or a ' +
      "non-currentUser ref reported `0 error(s), 0 warning(s)` and then aborted `ddd generate " +
      "system` with a raw `Error: UI gate: expression kind 'convert' is not supported in a UI " +
      "gate` — measured on svelte, CR1-f.  NOT latent: phoenixLiveView is excluded because it " +
      "renders the page gate through the general HEEx expression renderer, which is precisely " +
      "the shape the other six lack.  Drains when the gate renderers route through the " +
      "frontends' own expression emitters instead of three hand-written subsets — the same " +
      "drain condition, and the same seam, as M-T1.10",
    mission: "#7258",
  },
  {
    code: "loom.tph-backend-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/storage-inheritance-checks.ts#validateInheritanceStorage",
    what:
      "sharedTable (TPH) storage ships on every backend — fires only when no backend " +
      "deployable hosts the context",
    mission: "#3372",
  },
  {
    code: "loom.ui-projection-read-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/ui-framework-checks.ts#validateUiProjectionReadFramework",
    what:
      "a KEYED or FOLDED projection read from a page/component — not ui-consumable on ANY target " +
      "(ui-checks.ts:1538).  The per-framework half is fully ported: PROJECTION_READ_FRAMEWORKS " +
      "names all seven frontends, so that arm is latent",
    mission: "#3319",
  },
  {
    code: "loom.ui-realtime-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/ui-framework-checks.ts#validateUiRealtimeSupport",
    what:
      "an `on <channel>.<Event>` handler on a ui whose FRAMEWORK has no realtime consumption — " +
      "latent: every shipping ui framework (react/vue/svelte/angular/feliz/flutter and Phoenix " +
      "LiveView) declares `handler:live-event@ui` supported in its capability table, so " +
      "this fires only for a frontend that does not exist yet.  A non-serving backend is not " +
      "a second arm: every shipping backend serves realtime, and the two ways to reach a non-serving target are " +
      "already phase-④ errors in `validators/deployable.ts` (no `targets:`, or a frontend target)",
    mission: "#3328",
    verified: true,
  },
  {
    code: "loom.vanilla-document-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/datasource-checks.ts#validateVanillaDocumentScope",
    what:
      "elixir `shape: document`, the residue after CRUD + scalar finds/ops landed: a PROVENANCED " +
      "op, or a body/find predicate reading a dereferenced cross-aggregate entity, a " +
      "value-object/private/service/resource call, or a REFERENCE collection (`X id[]`).  The " +
      "DERIVED-read clause drained in wave C2 packet 2a: a `this-derived` read has no stored " +
      "`data` key, which is what the refusal reasoned from, but `render-expr.ts` INLINES the " +
      "derived's defining expression (an Elixir struct carries no computed field either — #1765), " +
      "so the read is emittable exactly when the referenced derived's OWN expression is — the gate " +
      "now recurses into it (cycle-guarded) instead of refusing outright." +
      "  Elixir is frozen, so the limit stands with no owning work while it is.",
  },

  // -------------------------------------------------------------------------
  // scope — a declared v1 limit with a named successor.  Mission-owned; not
  // sprint work until its mission starts.
  // -------------------------------------------------------------------------
  {
    // The frozen targets' honest half: a construct added after the freeze is
    // rendered on the reference pair only.  Each construct it refuses is a
    // fixture a frozen target's manifest row has lost — the unfreeze debt.
    code: "loom.target-frozen-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/frozen-target-checks.ts#refuse",
    what:
      "a construct added after the target freeze (`src/util/post-freeze-constructs.ts`) on a " +
      "frozen platform, ui framework or design pack.  Lifted per target when it passes the " +
      "conformance gate and is unfrozen",
    mission: "#6842",
  },
  {
    code: "loom.entity-part-param-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/entity-part-param-checks.ts#validateEntityPartParams",
    what:
      "an entity-PART-typed parameter on a public action.  A declared limit, not a per-target " +
      "gap: materializing one means ruling on whether client-supplied parts REPLACE the " +
      "collection (new ids, history orphaned) or MERGE by id, which the DSL has never answered.  " +
      "Decision D-2 of the freight-audit fleet plan refuses it and defers that question to a " +
      "proposal; the value-object spelling is emitted correctly today and is what the message " +
      "points at.  Lifted by the proposal, or re-justified as permanent and renamed to -invalid",
    verified: true,
  },
  {
    code: "loom.criterion-unsupported-target",
    kind: "scope",
    site: "src/language/validators/criterion.ts#checkOneCriterion",
    what: "criteria over primitives/VOs/enums reserved for `from <Criterion>(args)`",
    mission: "#3370",
    verified: true,
  },
  {
    code: "loom.test-throw-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/test-throw-checks.ts#checkContext",
    what:
      "a unit-test `toThrow` that needs an invariant rejection from an operation of a " +
      "document-shaped aggregate on elixir.  Its unit tier runs a pure domain core that checks " +
      "an operation's invariants through the changeset; a document aggregate's pure record is " +
      "the stored `<Agg>.Data` embed, which that changeset does not take.  The other four " +
      "backends throw from the domain object.  Drains when the document pure core runs the " +
      "document changeset's invariants at the end of an operation." +
      "  Elixir is frozen, so the limit stands with no owning work while it is.",
    verified: true,
  },
  {
    // NOTE ON THE SIBLING CODE.  The OTHER half of this refusal —
    // `toThrow(<kind>)` in a `test e2e` body — is `loom.e2e-throw-kind-INVALID`
    // and deliberately has no row.  Over HTTP both rungs are a 422 whose only
    // discriminator is the RFC 7807 `detail` sentence, which an authored
    // `message` overwrites; that is a permanent semantic refusal, not work, so
    // per this file's header it carries `-invalid` (like its sibling
    // `loom.e2e-ui-throw-invalid` on the same matcher) and stays out of the
    // drain backlog.  THIS row is the half that IS work.
    code: "loom.throw-kind-integration-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/test-checks.ts#validateContextIntegrationTests",
    what:
      "`toThrow(precondition|invariant)` is refused in a CONTEXT-INTEGRATION test.  Unlike the " +
      "e2e half this is not a semantic limit — that rung runs in-process against a real DB and " +
      "throws the same domain error the unit tier reads.  It is refused because the rung ships " +
      "on the five UNIT emitters only, and each backend's separate `integration-tests.ts` would " +
      "silently DROP the argument (measured: the node leg emitted a bare `.rejects.toThrow()`). " +
      "Drains when the rung is carried through the five integration emitters too",
    mission: "#3376",
    verified: true,
  },
  {
    code: "loom.param-default-unsupported",
    kind: "scope",
    site: "src/language/validators/callable-sites.ts#checkDroppedParamDefaults",
    what:
      "a parameter default on a `domainService` operation, `commandHandler`, " +
      "`queryHandler`, `function` or `projection` — those lowerers pass `defaults: false`, so the default " +
      "would be silently dropped and every generated signature would still require the " +
      "argument.  Lifting it is a capability change on every target, not a fix at one site",
    mission: "#7259",
    verified: true,
  },
  {
    code: "loom.tenancy-registry-event-sourced-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/tenancy-checks.ts#validateTenancy",
    what: "the tenancy registry is stored as state: an event-stream read applies no tenant self-scope, so an event-sourced registry is refused until one has a use",
    verified: true,
  },
  {
    code: "loom.tenancy-registry-remote-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/tenancy-checks.ts#validateTenantSources",
    what: "a header or path `tenant:` source, and a `with currentTenant` block (#8692), resolve the tenant only on the deployable that hosts the registry; a remote resolve comes after `version 1`",
    mission: "#7552",
    verified: true,
  },
  {
    code: "loom.copy-e2e-test-unsupported",
    kind: "scope",
    site: "src/language/validators/value-sites.ts#checkValueSites",
    what:
      "`x with { … }` in a `test e2e` body, which reads the JSON the server sent and holds no " +
      "value of the model; a copy of that JSON would do",
    mission: "#8790",
  },
  {
    code: "loom.e2e-unsupported-statement",
    kind: "scope",
    site: "src/ir/validate/checks/test-checks.ts#validateE2ETest",
    what: "e2e bodies accept a closed statement set (expect/let/expression/…)",
    mission: "#3378",
    verified: true,
  },
  {
    code: "loom.retrieval-loads-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/query-checks.ts#validateRetrievals",
    what: "explicit `loads:` deferred — retrievals load the whole aggregate",
    mission: "#3370",
    verified: true,
  },
  {
    code: "loom.stamp-reads-aggregate-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/principal-guard-checks.ts#validateStampSupport",
    what:
      "a `stamp` whose value reads the aggregate's own fields / functions (`dueAt := now() + " +
      "hours(slaHours())`) on a document-shaped aggregate hosted by elixir: that path merges " +
      "stamps into the request attrs before any record exists, so there is nothing to read.  " +
      "Every other backend and the relational elixir path evaluate it against the instance." +
      "  Elixir is frozen, so the limit stands with no owning work while it is.",
    verified: true,
  },
  {
    code: "loom.tph-own-override-unsupported",
    kind: "scope",
    site: "src/language/validators/inheritance.ts#checkInheritance",
    what: "per-concrete ownTable override inside a TPH hierarchy",
    mission: "#3372",
    verified: true,
  },
  {
    code: "loom.workflow-load-array-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/workflow-checks.ts#validateWorkflowStatements",
    what: "workflow load of an array result — a `let` binds one row",
    mission: "#3376",
    verified: true,
  },
  {
    // Same SHAPE bound as the two rows above, on the third body kind: the
    // `reading` tier recognises a repository read only when it is the WHOLE
    // expression (`matchRepoRead` requires `suffixes.length === 1`).  A read in
    // MEMBER-RECEIVER position (`Accounts.byHolder(h).balance`) therefore never
    // becomes a `repo-read`: the service is typed `pure`, no read port is
    // threaded, and every backend emits the bare repository name.  Widening the
    // detector (and re-applying the remaining suffixes in
    // `lower-domain-service.ts`) retires this row.
    code: "loom.domain-service-read-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/domain-service-checks.ts#checkOperationBody",
    what: "a repository read used as a MEMBER RECEIVER in a domainService body — v1 binds it first",
    mission: "#3375",
    verified: true,
  },
  {
    code: "loom.auth-provider-unsupported",
    kind: "scope",
    site: "src/language/validators/auth.ts#checkAuthBlock",
    what: "`provider: cognito` (its access token names the client in `client_id`, not `aud`) and `provider: google` (an opaque access token)",
    mission: "#8760",
    verified: true,
  },
];

/** Rows that are actual work.  The sprint backlog; empty is the target state. */
export function openGaps(): readonly UnsupportedEntry[] {
  return UNSUPPORTED_REGISTER.filter((e) => e.kind === "gap");
}

/** Latent seams: gates whose membership set already names every shipping
 *  target.  Not work; they become `gap` rows for a NEW target the day it is
 *  registered, and drain only when the gate itself is deleted. */
export function latentSeams(): readonly UnsupportedEntry[] {
  return UNSUPPORTED_REGISTER.filter((e) => e.kind === "seam");
}
