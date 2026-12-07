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
    code: "loom.elixir-bound-mutating-call-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/call-result-checks.ts#validateElixirBoundMutatingCalls",
    what:
      "A `mutating` domain-service call bound with `let` in a workflow / handler body an " +
      "elixir deployable emits — `let r = Transfer.run(…)`.  The other four backends render it " +
      "as the call plus a binding and save the mutated arguments at exit or in the non-error " +
      "arms of the `match` over it; Phoenix inlines a mutating service clause by clause, which " +
      "computes no value to bind.  A bound aggregate op call is rendered",
    mission: "#5933",
    verified: false,
  },
  {
    code: "loom.paged-list-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/projection-backend-checks.ts#validatePagedQueryHandlerShape",
    what:
      "`let r = Repo.all()  return r` in a paged queryHandler over an aggregate whose list read " +
      "is not paged in SQL (event-log, document, embedded, an inheritance member, an abstract " +
      "base): the handler pages through the derived list read, which Elixir does not page for " +
      "those shapes.  Lifting it completes ruling 299",
    mission: "#6349",
  },
  {
    code: "loom.projection-read-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/history-read-checks.ts#validateHistoryReads",
    what:
      "`P.all()` / `P.get(k)` in a queryHandler body over a QUERY-TIME projection (computed per " +
      "read, no row table).  The body read covers folded projections, whose rows every backend " +
      "reads through one shared reader; the query-time family needs its per-backend query " +
      "builders lifted the same way",
    mission: "#6267",
  },
  {
    code: "loom.route-send-binding-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/api-checks.ts#validateSendRoute",
    what:
      'a `send` route\'s binding block (`{ payload: raw body, signature: header "…" }`): it ' +
      "parses and validates, but the raw body needs the `bytes` type and each backend's " +
      "raw-body plumbing, so a route that uses it is refused",
    mission: "#6367",
  },
  {
    code: "loom.workflow-run-resume-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/workflow-send-checks.ts#checkReactionRuns",
    what:
      "a reactor that makes api calls keeps a run that resumes forward (`reactionRun`); its " +
      "first form records no path, so a call under a branch or a loop, a `step` block, a " +
      "stateful workflow, an aggregate read before a call and used after it, and a " +
      "`persistence: mikroorm` deployable are refused",
    mission: "#7033",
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
    code: "loom.route-send-workflow-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/api-checks.ts#validateSendRoute",
    what:
      "a `send` route whose record a workflow `create` catches: the explicit-route emitters " +
      "reach command and query handlers only, until each backend's dispatch starts a workflow",
    mission: "#6347",
  },
  {
    code: "loom.ui-multi-backend-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/ui-backend-binding-checks.ts#validateUiBackendBindings",
    what:
      "a `ui` may declare several api parameters and bind each to a DIFFERENT backend " +
      "(`ui: U { O: apiOne, T: apiTwo }`), and the model layer accepts it — but a frontend is " +
      "generated against the ONE backend in `targets:`: enrichment copies only that backend's " +
      "`contextNames` onto the frontend, and the emitted client reads a single `API_BASE_URL`.  " +
      "So the second handle's api module was never written while its page still imported one " +
      "(`TS2307`), and every request that did go out went to the `targets:` backend, which does " +
      "not serve that contract.  Refused rather than emitted half-wired.  The drain is per-handle " +
      "api clients + a base URL per handle (`VITE_API_BASE_URL_<HANDLE>`), which touches the " +
      "shared `api/*.hbs` client/config templates, the four JSX frontends' api-module builders and " +
      "`composeService`; the frontend context set must also union each bound source deployable's " +
      "contexts (`enrichDeployables`), which is a two-line change already proven to make the " +
      "two-backend fixture typecheck",
    mission: "#3333",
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
      "(an event-sourced command body or `eventSourced` workflow handler) — each a change to how " +
      "a Phoenix body is built — and `#multi-success`: a union subject with two " +
      "success variants, whose `{:ok, value}` tuples carry no tag on Phoenix (the expression " +
      "`match` reads the same untagged tuple), so telling them apart needs the success value " +
      "tagged at every `or`-returning producer",
    mission: "#3367",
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
      "(The `eventSourced` refusal is a permanent rule with its own code, " +
      "`loom.workflow-return-event-sourced`.)",
    mission: "#4572",
    verified: false,
  },
  {
    code: "loom.tenancy-registry-remote-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/tenancy-checks.ts#validateRegistryHosting",
    what:
      "a backend deployable hosting a context that reads `organizationContext.ancestors` " +
      "without hosting the registry's context.  The ancestors walk reads the registry's " +
      "table, and no registry copy is generated for another deployable.",
    mission: "#4956",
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
    code: "loom.audited-backend-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/storage-inheritance-checks.ts#validateAuditedOperationSupport",
    what:
      "audit-record emission (`operation … audited`, `audited create|destroy`) ships on every " +
      "backend — fires only when no backend deployable hosts the context",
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
      "plain relational state table to subquery or read) — on every backend alike",
    mission: "#5163",
  },
  {
    code: "loom.projection-cross-context-source-unsupported",
    kind: "scope",
    site: "src/ir/validate/checks/projection-backend-checks.ts#validateCrossContextRepositoryProjections",
    what:
      "a per-row (repository-sourced) query-time projection reading an aggregate declared in " +
      "ANOTHER context, on node / python / .NET: their repository emitters synthesise the source " +
      "find only from projections in the aggregate's own context, so the route called a method " +
      "never emitted.  java and elixir resolve the home context and emit it; the direct-table " +
      "arms work everywhere.",
    mission: "#4595",
  },
  {
    code: "loom.dapper-unsupported",
    kind: "gap",
    site: "src/ir/validate/checks/orm-adapter-checks.ts#validateDapperSupport",
    what:
      "the .NET Dapper residue after full EF parity: an AGGREGATING query-time projection over a " +
      "document/event-sourced source, and a dataSource `tablePrefix:` (`#schema-ignored`, " +
      "migration-checks.ts `validateTablePrefixSupport`) — the repositories name every " +
      "table unprefixed.  Dapper applies the shared MigrationsIR as versioned migrations " +
      "(`dapper-migrations.ts`) in the binding's schema",
    mission: "#3388",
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
      "refuses a model that has always generated.",
    mission: "#5933",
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
    mission: "#3317",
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
      "(`#reference-admission-unrealized`, #5565), and a save-time precondition on a " +
      "`shape: document` aggregate (`#save-precondition-unrendered`, #6704)",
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
    kind: "gap",
    site: "src/ir/validate/checks/store-checks.ts#validateStores",
    what:
      "`match await` on Feliz in a COMPONENT host — the Feliz generator projects async effects " +
      "only on pages (the trigger id comes from the host page's route `:id`), so a component " +
      "action's effect would be silently dropped.  The SUBJECT half moved to the " +
      "target-agnostic `loom.async-effect-subject-unsupported` (F66)",
    mission: "#3328",
  },
  {
    code: "loom.field-mask-unsupported",
    kind: "seam",
    site: "src/ir/validate/checks/storage-inheritance-checks.ts#validateFieldMask",
    what:
      "`mask unless` read redaction ships on every backend — fires only when no backend " +
      "deployable hosts the context",
    mission: "#5933",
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
      "message to name the `id` as the only remaining cause",
    mission: "#5933",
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
    kind: "gap",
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
      "tree (`LoomRealtime`) and deliberately keeps `ScaffoldMessenger.maybeOf(context)`.  Both " +
      "shapes emitted a `// TODO(flutter full-parity)` comment into the Dart before Wave C1 " +
      "1d-ii — the action was wired and silently did nothing",
    mission: "#3332",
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
    mission: "#5933",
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
    kind: "gap",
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
      "both directions by test/ir/util/persist-codec-divergence.test.ts; every TYPE agrees",
    mission: "#3328",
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
      "`LoomTable.filter_rows/2` around the bound rows, which walks every row value " +
      "case-insensitively exactly as React's `Object.values(row)` filter does.  No server-side " +
      "`list/4` filter param was needed: the client leg filters the bound list, and a " +
      "SERVER-paged table's filter is refused by the sibling code " +
      "`loom.table-filter-server-paged`, which is where that slice is tracked",
    mission: "#3317",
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
    mission: "#5933",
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
    mission: "#5933",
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
    mission: "#5933",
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
    kind: "gap",
    site: "src/ir/validate/checks/datasource-checks.ts#validateVanillaDocumentScope",
    what:
      "elixir `shape: document`, the residue after CRUD + scalar finds/ops landed: a PROVENANCED " +
      "op, or a body/find predicate reading a dereferenced cross-aggregate entity, a " +
      "value-object/private/service/resource call, or a REFERENCE collection (`X id[]`).  The " +
      "DERIVED-read clause drained in wave C2 packet 2a: a `this-derived` read has no stored " +
      "`data` key, which is what the refusal reasoned from, but `render-expr.ts` INLINES the " +
      "derived's defining expression (an Elixir struct carries no computed field either — #1765), " +
      "so the read is emittable exactly when the referenced derived's OWN expression is — the gate " +
      "now recurses into it (cycle-guarded) instead of refusing outright",
    mission: "#3388",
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
    kind: "gap",
    site: "src/ir/validate/checks/test-throw-checks.ts#checkContext",
    what:
      "a unit-test `toThrow` that needs an invariant rejection from an operation of a " +
      "document-shaped aggregate on elixir.  Its unit tier runs a pure domain core that checks " +
      "an operation's invariants through the changeset; a document aggregate's pure record is " +
      "the stored `<Agg>.Data` embed, which that changeset does not take.  The other four " +
      "backends throw from the domain object.  Drains when the document pure core runs the " +
      "document changeset's invariants at the end of an operation",
    mission: "#6023",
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
      "`queryHandler` or `function` — those lowerers pass `defaults: false`, so the default " +
      "would be silently dropped and every generated signature would still require the " +
      "argument.  Lifting it is a capability change on every target, not a fix at one site",
    mission: "#5933",
    verified: true,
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
      "Every other backend and the relational elixir path evaluate it against the instance.",
    mission: "#3840",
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
    code: "loom.sensitive-wire-unsupported",
    // `scope`, not `gap`, since **D-SENSITIVE-INSPECT-ONLY** (wave C2 packet 2f).
    // Live and true on every backend — NO backend masks on the wire.
    // `sensitive(...)` reaches exactly one consequence, the synthesized `inspect`
    // printing `<redacted>` (enrichments.ts), while the response DTO carries the
    // value in cleartext on all five.  What the re-class says is that this is a
    // DECLARED limit with a named successor rather than a row a drain sprint can
    // close: M-T3.8's three phases are a type-system change, a masking arm in
    // five DTO emitters, and a sink census with no chokepoint — and the failure
    // mode of doing four fifths of that is indistinguishable from success in any
    // test that asserts by shape.  The warning already names the surface that
    // redacts TODAY (`mask unless`), so the author is not surprised.  Drains when
    // M-T3.8 lands; delete this row and the check module in that PR.
    kind: "scope",
    site: "src/ir/validate/checks/sensitivity-checks.ts#validateSensitiveWireSupport",
    what:
      "a `sensitive(...)` field that a caller actually receives — no backend masks it on the " +
      "wire, and none classifies it at a log / event / resource sink; only the debug " +
      "`inspect` redaction ships",
    mission: "#3350",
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
