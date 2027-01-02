// Recursive body walker.
//
// Walks a page's body `ExprIR` and emits TSX for hand-written
// custom layouts that don't dispatch to one of the scaffold
// archetypes (List / Detail / Form / etc.).  Unlocks pages like:
//
//   page Welcome {
//     route: "/welcome"
//     body: Stack(
//       Heading("Welcome to Acme"),
//       Text("Pick a destination from the sidebar."),
//       Button("Go to orders")
//     )
//   }
//
// v0 stdlib (closed set):
//
//   Stack(...children)            → Mantine <Stack>...</Stack>
//   Heading("text", level: N)     → Mantine <Title order={N}>text</Title>
//   Text("text")                  → Mantine <Text>text</Text>
//   Button("label", ...)          → Mantine <Button>label</Button>
//   Card("title", content)        → Mantine <Card> with optional title
//                                    + <Card.Section>{content}</Card.Section>
//
// Each emitter follows the contract:
//   - First positional arg is the component's primary content (text /
//     label / title), unwrapped from its `ExprIR { kind: "literal" }`
//     when it's a string literal.
//   - Subsequent positional args are children (rendered recursively).
//   - Named args are picked off by hand per emitter (e.g. Heading
//     reads `level`).
//
// What v0 does NOT cover:
//   - Event handlers (onClick: () => navigate(...)).  Buttons emit
//     unwired in v0; click handling lands with the action / state
//     IR threading work.
//   - Nested arrays as children (e.g. `items: [...]`).  Spec syntax
//     is positional-only at this layer.
//   - Per-pack rendering.  v0 hardcodes Mantine output; a future
//     change opens this through the template-pack layer (one
//     stdlib emitter per pack).
//
// What this module exports:
//   - `walkBody(body, target, pack, …)` — { tsx, imports } where
//     `tsx` is the markup expression and `imports` the per-source
//     named-import map the page file needs.  Framework-divergent
//     emission routes through the WalkerTarget; the react entry
//     (`walkBodyToTsx` in src/generator/react/body-walker.ts)
//     threads `tsxTarget`, the svelte generator threads
//     `svelteTarget`.
//   - `isWalkableLayoutBody(body)` — predicate the page emitter
//     uses to decide whether to dispatch to the walker.

import { type ApiRead, handleReadsOf } from "../../ir/plan/api-answers.js";
import { wholeReadKeys } from "../../ir/plan/grid-read.js";
import { listEqualityPlan } from "../../ir/plan/list-equality.js";
import { PAGED_META_MEMBERS } from "../../ir/stdlib/generics.js";
import { variantTag } from "../../ir/stdlib/unions.js";
import type {
  ActionIR,
  AggregateIR,
  ExprIR,
  PageApiSent,
  ParamIR,
  StmtIR,
  TypeIR,
  UiApiParamIR,
} from "../../ir/types/loom-ir.js";
import { collectionOpSite, isCollectionReceiver } from "../../ir/util/collection-op-site.js";
import { walkExprDeep, walkStmtChildren, walkStmtsDeep } from "../../ir/util/walk.js";
import { errorTypeUri } from "../../util/error-defaults.js";
import { provableStringType } from "../../util/expr-body-type.js";
import { snake } from "../../util/naming.js";
import { RFC7807_MEMBERS } from "../../util/problem-members.js";
import { DURATION_UNIT_MS } from "../../util/temporal.js";
import { WALKER_LAYOUT_PRIMITIVES } from "../../util/walker-primitive-names.js";
import { apiReadMemberType } from "../_frontend/optional-member.js";
import { sentThroughRoutes } from "../_frontend/routes-module.js";
import { isValueObjectEquality } from "../_frontend/value-equals.js";
import type { LoadedPack } from "../_packs/loader.js";
import {
  PROVENANCE_LINEAGE_FIELD,
  PROVENANCE_VALUE_FIELD,
  provenancedFieldNames,
} from "../_payload/provenanced-wire.js";
import { escapeHtmlAttr } from "./a11y-emit.js";
import {
  type ActionMutationState,
  accessErrorType,
  bindAccess,
  type DataAccess,
  detectDataAccess,
  type OpGateState,
  renderAccessSite,
  renderBoundMethodCall,
  renderRouteLink,
} from "./data-access.js";
import { giveUp, giveUpText, wrapLoneRootComment } from "./give-up.js";
import { localizedModelTextNode } from "./i18n-emit.js";
import { storeAwaitingMember, storeMemberLocal } from "./js-target-helpers.js";
import { nameFrom, refusalToast, typeFrom } from "./name-from.js";
import { emitUserComponent, renderQueryView } from "./primitives/controls.js";
import { isReferencePair } from "./reference-pair.js";
import { WALKER_PRIMITIVES } from "./registry.js";
import { wirePackChromeImport } from "./render-primitive.js";
import { readPartValue, viewOverAnswer } from "./shared/api-answer.js";
import { describeReceiver, positionalArgs } from "./shared/args.js";
import { wholeListFact } from "./shared/whole-list.js";
import { STORE_NOW, type StateNow, withinAction } from "./state-now.js";
import type {
  ChildSlot,
  DataBinding,
  InterpolationAbsence,
  LiveWalkerSeams,
  RenderPosition,
  WalkerTarget,
  WalkScope,
} from "./target.js";
import {
  emptyWalkerModel,
  type WalkerAggregate,
  type WalkerField,
  type WalkerHome,
  type WalkerModel,
  type WalkerOperation,
  type WalkerWorkflow,
  walkerAggregatesOf,
} from "./walker-model.js";

export {
  type ActionMutationState,
  type OpGateState,
  renderActionMutationArg,
  STANDARD_AGG_OPS,
} from "./data-access.js";
export type { DataBinding } from "./target.js";

/** A MODEL-DERIVED identifier (a page/component param, a shell local, a `let`
 *  binding), spelled the way the active target's embedded language needs it.
 *
 *  Every JSX target emits it bare — a Loom identifier is always a legal JS one —
 *  so the seam is optional and defaults to the name unchanged.  Only Feliz
 *  implements it, because F# has ~70 keywords a Loom field or param may legally
 *  be named after (F-022). */
export function targetIdent(ctx: WalkContext, name: string): string {
  return ctx.target.escapeIdent?.(name) ?? name;
}

/** The callee of a call to a function another module holds, as the target
 *  references it.  Records an extern function's use for a shell that writes its
 *  own import lines. */
function importedCallee(ctx: WalkContext, name: string): string | undefined {
  const extern = ctx.externFunctions?.has(name) === true;
  if (extern) ctx.usedExternFunctions?.add(name);
  return ctx.target.importedCallee?.(name, extern);
}

/** Read of a `derived <name>: T = expr` binding, in whatever position.
 *
 *  A derived value is spelled like a state cell on the JSX frontends (both are
 *  plain locals / computed refs), which is why this defaulted to
 *  `renderStateRead` for its whole life.  On Feliz and Flutter it is not: state
 *  lives in a named container (`model.<F>` / `state.<f>`) that a derived binding
 *  is NOT a member of, so those targets override `renderDerivedRead` to the bare
 *  name.  Routing every derived read through here is what lets them do that
 *  without every other target changing a byte. */
function renderDerived(ctx: WalkContext, name: string, position: RenderPosition): string {
  const ref = {
    field: { name, type: { kind: "primitive" as const, name: "string" as const } },
    name,
  };
  return ctx.target.renderDerivedRead !== undefined
    ? ctx.target.renderDerivedRead(ref, position)
    : ctx.target.renderStateRead(ref, position);
}

/** Per-source named-import map — `from` module → set of named
 *  exports the page needs from it.  Per-source rather than a single
 *  `Set<MantineImport>`, so primitives ported through the pack contract can
 *  declare their own imports (shadcn pulls `@/components/ui/button`,
 *  lucide-react, etc., not just Mantine).
 *
 *  The page-shell consumer iterates the map and emits one `import`
 *  line per source. */
export type ImportMap = Map<string, Set<string>>;

// The page-top import-block renderers (renderImportLines,
// renderApiHookImports) live in walker/import-lines.ts.

export interface WalkResult {
  tsx: string;
  /** Extern functions called from the body — the shell emits one
   *  conformance-shim import line per name. */
  usedExternFunctions?: Set<string>;
  /** Named page/component `action`s referenced from the body — the shell
   *  emits one hoisted handler function per name from the IR's `actions`
   *  list (named-actions-and-stores.md, Proposal A Stage 1). */
  usedActions?: Set<string>;
  /** Stores referenced from this body, keyed by store name to the set of
   *  members (state fields read + actions called) actually used (named-
   *  actions-and-stores.md §3, Stage 5).  The page/component shell reads
   *  this to import each used store's hook (`import { useCart } from
   *  "../stores/cart"`) and hoist one selector binding per used member
   *  (`const lines = useCart((s) => s.lines)`). */
  usedStores?: Map<string, Set<string>>;
  imports: ImportMap;
  /** Names of route params the walker actually used
   *  while emitting (e.g. `Heading(name)` referenced `name`).  The
   *  page-shell generator destructures only the used names from
   *  `useParams()` so unused declarations don't trigger TS warnings. */
  usedParams: Set<string>;
  /** True when any walked node emitted JSX that
   *  references the `navigate` symbol (e.g. `Button("…", to: …)`).
   *  The page-shell adds `import { useNavigate }` and a
   *  `const navigate = useNavigate();` line when set. */
  usesNavigate: boolean;
  /** True when any walked node emitted JSX that needs
   *  a `useState` hook in scope (state-field refs in the body or
   *  `setX(...)` calls in event handlers).  The shell emits a
   *  `useState` import + per-field `const [x, setX] = useState(...)`
   *  declarations when set. */
  usesState: boolean;
  /** True when any walked node emitted a currentUser-gated
   *  action button (an `Action(<instance>.<op>)` whose operation's
   *  `requires` predicate is wholly client-evaluable).  The React page
   *  shell binds `const currentUser = useSession().user` + imports
   *  `useSession` when set, so the body's button gates resolve it. */
  usesCurrentUser: boolean;
  /** True when any walked node emitted JSX that
   *  references React Router's `Link` component (e.g.
   *  `Anchor("…", to: …)` → `<Anchor component={RouterLink}>`).
   *  The shell adds `Link as RouterLink` to the existing
   *  react-router-dom import — the alias keeps the slot free for
   *  design packs whose own primitive is named `Link` (MUI,
   *  chakra) without an identifier collision. */
  usesRouterLink: boolean;
  /** True when any walked node referenced the magic route `id`
   *  identifier (`{ kind: "id" }` — e.g. `Sales.Order.byId(id)` on a
   *  `/orders/:id` detail page).  The page-shell binds a local `id`
   *  from the route's `:id` param (each frontend its own way:
   *  `useParams` / `route.params` / `$page.params` / the Angular
   *  `ActivatedRoute` snapshot) so the reference resolves. */
  usesRouteId: boolean;
  /** True when a `Table` emitted a client-side sort via the
   *  `renderSortedRows` seam that references the shared `sortRows`
   *  helper (M-T1.1).  The page-shell adds `import { sortRows } from
   *  "../lib/table-sort"` when set — targets whose `renderSortedRows`
   *  inlines the sort (React) leave it false. */
  usesTableSort: boolean;
  /** True when a `Table` emitted a client-side filter via the
   *  `renderFilteredRows` seam that references the shared `filterRows`
   *  helper (M-T1.1).  The page-shell adds `import { filterRows } from
   *  "../lib/table-sort"` when set — React inlines the filter and leaves
   *  it false. */
  usesTableFilter: boolean;
  /** True when a `DataGrid` emitted through the `renderDataGridChild` seam
   *  (M-T1.1).  Only the targets whose grid needs a MODULE-LEVEL preamble read
   *  it: Feliz emits its `@tanstack/table-core` interop bindings once per
   *  `App.fs` and adds the package to the emitted `package.json`.  The JSX
   *  targets import per-component and leave it unread. */
  usesDataGrid: boolean;
  /** The default tab value of the first `Tabs` on the body, when any — the
   *  shell declares the controlled tab state (`const __activeTab__0 = ref(<default>)`)
   *  for targets that v-model the tab group (Vue/Vuetify). Undefined when the
   *  body has no `Tabs`; targets with uncontrolled tabs (React) ignore it. */
  tabsDefault?: string;
  /** Names of user-defined components the walker
   *  invoked while emitting (e.g. `WelcomeBox("Alice")` →
   *  `<WelcomeBox name="Alice" />`).  The shell emits per-name
   *  imports from `@/components/<Name>`. */
  usedUserComponents: Set<string>;
  /** True when the walked tree referenced `Slot()`
   *  (the children-prop placeholder).  Component shells with this
   *  set add a `children?: React.ReactNode` prop to their typed
   *  Props interface. */
  usesChildren: boolean;
  /** The body's data bindings (`data-access.ts`), one per distinct read or
   *  call, keyed by the name the body's access sites read.  The target's shell
   *  declares them through `renderDataBindings`. */
  dataBindings: Map<string, DataBinding>;
  /** Non-null when the body contained a `CreateForm(of: <Agg>)`
   *  primitive.  Shell consumes this to emit `useForm` / `Controller`
   *  imports, mutation hook, `defaultValues`, and the `onSubmit`
   *  handler that wraps the form's `<form onSubmit={…}>`. */
  formOfs: FormOfState[];
  /** OPTIONAL opaque per-target sink.  A target that needs to hand
   *  richly-typed per-primitive metadata to its own page-shell parks it here
   *  (typed `unknown` so the shared core stays framework-neutral) and casts it
   *  back on the read side.  Today only the Angular target uses it — its
   *  render seams accumulate the six per-primitive form/action spec lists into
   *  an `AngularWalkerSink` (`angular/walker/sink.ts`), which the Angular
   *  page-shell drains.  Other frameworks leave it `undefined`. */
  sink?: unknown;
  /** Every static `testid:` literal encountered while
   *  walking the body, plus the synthesised testid bases the walker
   *  generates on the user's behalf (e.g. `<form-namespace>-input-
   *  <field>` for each `CreateForm(of:)` field, `<form-namespace>-submit`
   *  for the submit button).  The walker-side page-object emitter
   *  reads this set to surface one typed `Locator` getter per
   *  testid in the generated `e2e/pages/<page-snake>.ts` class. */
  collectedTestids: Set<string>;
  /** `Action(<instance>.<op>)` mutation wiring.  Each entry tells the
   *  shell to declare `const <localVar> = <hookName>(<idExpr>)` at
   *  function top and import the hook from `<prefix>api/<aggCamel>`. */
  actionMutations: ActionMutationState[];
  /** Fully-rendered `<script setup>` handler lines a target hoisted out of
   *  template position (Vue's `DestroyForm`: its `window.confirm(...)` handler
   *  can't live in a `@click` template expression, so it lands here and the
   *  page shell emits it after the route-id / mutation declarations it reads).
   *  Optional — only the hoisting targets write it. */
  hoistedHandlers?: string[];
  /** Fully-rendered declarations a primitive hoisted to MODULE scope — emitted
   *  between the import block and `export default function <Page>()`.
   *
   *  Distinct from `hoistedHandlers`, which lands *inside* the component.  A
   *  primitive needs this when what it emits cannot legally live in the page
   *  component at all: `DataGrid` emits its own child component, because
   *  `useReactTable` is a hook and the grid renders inside `QueryView`'s
   *  conditional slot (hooks can't run there), while a component declared
   *  *inside* the page would be a fresh identity every render and remount its
   *  subtree.  Optional — only hoisting primitives write it. */
  hoistedModuleDecls?: string[];
  /** Whole SIBLING FILES a primitive emitted, keyed by path relative to the
   *  generated project root.  The frontend orchestrator writes each into its
   *  output map alongside the page file.
   *
   *  `hoistedModuleDecls` suffices where a second component can share the
   *  page's file — React/TSX.  It cannot on Vue or Svelte: an SFC and a
   *  `.svelte` file hold exactly ONE component each, so `DataGrid`'s child has
   *  nowhere to go but its own file.  Same accumulator discipline as
   *  `hoistedModuleDecls` (created EAGERLY on the root context). */
  hoistedComponentFiles?: { path: string; content: string }[];
  /** True when any walked node emitted a `CodeBlock`
   *  primitive.  The React generator's orchestrator aggregates this
   *  across every page in the deployable and threads the result into
   *  the shell's `index.html` template, which conditionally injects
   *  the highlight.js CDN + auto-init script.  Pages without
   *  CodeBlock skip the CDN payload entirely. */
  usesCodeBlock: boolean;
  /** True when any walked node emitted a standalone `FileUpload`
   *  primitive.  Only the Angular page-shell reads it — to emit the
   *  `onFileUploadTo` component method + its `WritableSignal`/`api`/
   *  `FileRef` imports; harmless (unread) on the other frontends. */
  usesFileUpload: boolean;
}

/** Component names the React walker accepts as the TOP-LEVEL `body:`
 *  of a page or component.  Used by `isWalkableLayoutBody` to fast-
 *  fail dispatch when a body is no page element: it renders no page, which
 *  `src/system/give-up-report.ts` reports.  Exported so the
 *  conformance completeness guard
 *  (`test/conformance/showcase-completeness.test.ts`) can assert the
 *  showcase fixture exercises every walker primitive. */
export const STDLIB_LAYOUT_COMPONENTS: ReadonlySet<string> = WALKER_LAYOUT_PRIMITIVES;

export function isWalkableLayoutBody(
  body: ExprIR | undefined,
  userComponents: ReadonlyMap<string, readonly ParamIR[]> = new Map(),
): boolean {
  if (!body) return false;
  const walkable = (e: ExprIR | undefined): boolean => isWalkableLayoutBody(e, userComponents);
  // Only RESULT positions are followed — the value a page body evaluates to —
  // never call arguments, or any body containing a nested call would count.
  switch (body.kind) {
    case "call":
      // A stdlib layout primitive, or a user-defined component (resolved via
      // the supplied map).
      return STDLIB_LAYOUT_COMPONENTS.has(body.name) || userComponents.has(body.name);
    case "paren":
      return walkable(body.inner);
    case "ternary":
      // `body: loading ? Empty("…") : Stack(…)` — walkable when either branch is.
      return walkable(body.then) || walkable(body.otherwise);
    case "coalesce":
      return walkable(body.left) || walkable(body.fallback);
    case "match":
      // The documented wizard pattern (page-metamodel.md §7/§12): walkable when
      // any arm is, in either the predicate form (`arms`) or the variant form
      // (`variantArms`).  react and svelte gate on this predicate, so a `false`
      // here drops the page with no file and no diagnostic.
      return (
        body.arms.some((a) => walkable(a.value)) ||
        (body.variantArms ?? []).some((a) => walkable(a.value)) ||
        walkable(body.otherwise)
      );
    case "exists":
    case "action-ref":
    case "authz-filter":
    case "binary":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "id":
    case "lambda":
    case "list":
    case "literal":
    case "member":
    case "method-call":
    case "modelText":
    case "new":
    case "object":
    case "ref":
    case "this":
    case "unary":
      return false;
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
}

export function walkBody(
  body: ExprIR,
  /** Framework target the walk renders against — owns every
   *  framework-divergent seam (state / api / match / navigate +
   *  markup).  `walkBodyToTsx` (src/generator/react/body-walker.ts)
   *  threads `tsxTarget`; the Svelte walker threads `svelteTarget`. */
  target: WalkerTarget,
  /** Loaded design pack — drives per-pack rendering of the primitives. */
  pack: LoadedPack,
  /** Names of the page's route params; refs to these
   *  names emit as `{name}` JSX expressions (resolved by
   *  `useParams()` at render time). */
  paramNames: ReadonlySet<string> = new Set(),
  /** Names of the page's `state {}` fields; refs in
   *  body position emit as `{name}` JSX expressions (resolved by
   *  `useState` in the shell), and `:=` assignments in event-
   *  handler lambdas lower to the React `setX(...)` setter. */
  stateNames: ReadonlySet<string> = new Set(),
  /** User-defined components known to this UI.  When
   *  the walker sees a `call` whose name matches a key here, it
   *  emits `<Name prop1={arg1} … />` (mapping positional args to
   *  the component's declared param names) instead of the
   *  "unknown component" placeholder.  Required for cross-component
   *  composition (one component invoking another). */
  userComponents: ReadonlyMap<string, readonly ParamIR[]> = new Map(),
  /** The apis the ui names.  Body refs of the form
   *  `<Api>.<aggregate>.<op>` get
   *  detected by the walker, hoisted to a hook call at page top,
   *  and rewritten to the local hook variable. */
  apiParams: ReadonlyArray<UiApiParamIR> = [],
  /** The declared aggregates behind the walk.  No seam reads them — every
   *  target resolves aggregates through `model` — and every caller passes
   *  none. */
  domainAggregates: ReadonlyMap<string, AggregateIR> = new Map(),
  /** What the walk knows about the bounded contexts the ui reaches
   *  (`walker-model.ts`): the type scope a form's fields resolve in, the
   *  repository finds a read calls, the readable projections. */
  model: WalkerModel = emptyWalkerModel(),
  /** Workflows reachable from this UI's deployable.
   *  `WorkflowForm(runs: <wf>)` looks up the workflow's IR here (param
   *  list for form dispatch, owning BC for enum resolution). */
  workflowsByName: ReadonlyMap<string, WalkerWorkflow> = new Map(),
  /** In-scope instance variable → aggregate name (current body's
   *  aggregate-typed params), powering `Action(<instance>.<op>)`. */
  paramTypes: ReadonlyMap<string, string> = new Map(),
  /** Page name → route path, for `Action`'s `then: navigate(<Page>)`. */
  pageRoutes: ReadonlyMap<string, string> = new Map(),
  /** Extern frontend function names declared on this ui. */
  externFunctions: ReadonlySet<string> = new Set(),
  /** Page/component `derived` binding names — refs resolve to the hoisted
   *  computed (read like state); the shell hoists each as
   *  `useMemo`/`computed`/`$derived`. */
  derivedNames: ReadonlySet<string> = new Set(),
  /** True when the hosting frontend deployable has `auth: ui` — the
   *  verified session user is available client-side, so currentUser-only
   *  operation `requires` gates can hide their action buttons.  False (the
   *  default, and Svelte's omitted arg) → no button is gated and output
   *  stays byte-identical. */
  authUi = false,
  /** i18n key prefix for this body — `page.<Page>` / `component.<Comp>`
   *  (M-T1.11 React runtime).  Set by the React walk only when the UI has
   *  extractable strings; every other caller omits it → text renders raw
   *  (byte-identical). */
  i18nPrefix: string | undefined = undefined,
  /** The walk's opaque per-target sink (see `WalkEnv.sink`).  A target that
   *  needs per-walk state before the first seam runs seeds it here; every
   *  other caller takes the empty default. */
  sink: unknown = {},
  /** See `WalkEnv.routeBase`. */
  routeBase: string | undefined = undefined,
  /** The menu-link gates by route (`navLinkGates`): a `NavLink` to a gated
   *  page renders only while the gate passes.  Empty off `auth: ui`. */
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
  /** See `WalkEnv.storeReserved`. */
  storeReserved: ReadonlySet<string> | undefined = undefined,
  /** See `WalkEnv.awaiting`. */
  awaiting: ReadonlyMap<string, string[]> = new Map(),
  /** See `WalkEnv.visitors`. */
  visitors = false,
  /** See `WalkEnv.stateNow`. */
  stateNow: StateNow | undefined = undefined,
): WalkResult {
  const apiParamNames = new Map<string, string>();
  for (const p of apiParams) apiParamNames.set(p.name, p.apiName);
  const ctx: WalkContext = {
    target,
    ...(target.framework === "react"
      ? { wholeReads: wholeReadKeys(body), handleReads: handleReadsOf(body) }
      : {}),
    imports: new Map(),
    pack,
    ...(routeBase !== undefined ? { routeBase } : {}),
    ...(storeReserved !== undefined ? { storeReserved } : {}),
    paramNames,
    paramTypes,
    pageRoutes,
    navGates,
    awaiting,
    ...(stateNow !== undefined ? { stateNow } : {}),
    authUi,
    ...(visitors ? { visitors } : {}),
    i18nPrefix,
    usedParams: new Set(),
    usesNavigate: false,
    usesTableSort: false,
    usesTableFilter: false,
    usesDataGrid: false,
    stateNames,
    derivedNames,
    usesState: false,
    usesCurrentUser: false,
    usesRouterLink: false,
    usesRouteId: false,
    userComponents,
    usedUserComponents: new Set(),
    usesChildren: false,
    apiParamNames,
    dataBindings: new Map(),
    lambdaParams: new Map(),
    shellLocals: new Set(),
    aggregatesByName: walkerAggregatesOf(model),
    domainAggregates,
    model,
    workflowsByName,
    projectionsByName: model.readableProjectionSet,
    listShapedProjections: model.listShapedProjections,
    formOfs: [],
    // Shared opaque per-target sink.  One object on the root context (a
    // container the walker never inspects) so child contexts — built by
    // `{ ...ctx }` spread — carry the same object reference; a target seam that
    // fills it from a nested walk therefore lands in the sink the root's
    // `WalkResult` returns.  Only the target knows the shape (Angular fills an
    // `AngularWalkerSink`).
    sink,
    // Same shared-reference discipline as `sink`: created once here so every
    // `{ ...ctx }` child spread carries the SAME array, and a primitive hoisting
    // from a nested walk (a DataGrid inside a QueryView's `data:` lambda) lands
    // in the array this root's `WalkResult` returns.
    hoistedModuleDecls: [],
    // Same shared-reference rationale as `hoistedModuleDecls` above: a Vue
    // `DestroyForm` inside a `QueryView` `data:` lambda hoists its handler from
    // a child spread.
    hoistedHandlers: [],
    hoistedComponentFiles: [],
    actionMutations: [],
    collectedTestids: new Set(),
    usesCodeBlock: false,
    usesFileUpload: false,
    externFunctions,
    usedExternFunctions: new Set(),
    usedActions: new Set(),
    usedStores: new Map(),
  };
  const tsx = wrapLoneRootComment(target, walk(body, ctx, 0, "value"));
  // PACK-DECLARED chrome (`pack.json`'s `chrome` map) reaches the page through
  // a `.hbs` this walk rendered, so no emitter here registered the `t` those
  // bindings resolve against — the string lives in the template, behind the
  // pack's own conditionals.  Ask the rendered body instead.  One place rather
  // than per primitive: the body is the superset of every pack fragment the
  // walk produced (primitives, form fields, modals).
  wirePackChromeImport(ctx, tsx);
  return {
    tsx,
    imports: ctx.imports,
    usedParams: ctx.usedParams,
    usesNavigate: ctx.usesNavigate,
    usesTableSort: ctx.usesTableSort ?? false,
    usesTableFilter: ctx.usesTableFilter ?? false,
    usesDataGrid: ctx.usesDataGrid ?? false,
    tabsDefault: ctx.tabsDefault,
    usesState: ctx.usesState,
    usesCurrentUser: ctx.usesCurrentUser,
    usesRouterLink: ctx.usesRouterLink,
    usesRouteId: ctx.usesRouteId,
    usedUserComponents: ctx.usedUserComponents,
    usesChildren: ctx.usesChildren,
    dataBindings: ctx.dataBindings,
    formOfs: ctx.formOfs,
    sink: ctx.sink,
    actionMutations: ctx.actionMutations,
    hoistedHandlers: ctx.hoistedHandlers,
    hoistedModuleDecls: ctx.hoistedModuleDecls,
    hoistedComponentFiles: ctx.hoistedComponentFiles,
    collectedTestids: ctx.collectedTestids,
    usesCodeBlock: ctx.usesCodeBlock,
    usesFileUpload: ctx.usesFileUpload,
    usedExternFunctions: ctx.usedExternFunctions ?? new Set(),
    usedActions: ctx.usedActions ?? new Set(),
    usedStores: ctx.usedStores ?? new Map(),
  };
}

// The walk context is split into two halves so the input/output
// boundary is type-enforced:
//
//   - `WalkEnv`  — read-only lookups threaded top-down. Lambda
//     sub-scopes override `lambdaParams`/`shellLocals` by spreading
//     a fresh env; the rest is shared by reference.
//   - `Sink`     — mutable accumulators the emitters write into and
//     the page shell reads after the walk (imports, used-flags,
//     formOfs, collected testids, …). Always shared by reference;
//     never spread/copied, or writes made inside a sub-walk would be
//     silently dropped.
//
// Per-primitive emitter modules take `(env: WalkEnv, sink: Sink)` so
// each one advertises exactly what it reads vs. writes. The shared
// core still threads a single `WalkContext` (= `WalkEnv & Sink`),
// which is structurally assignable to either half.

/** Read-only lookups threaded through the walk. */
/** One record an api read answered: what a form of a write to it prefills from. */
export interface HeldRecord {
  readonly fields: readonly WalkerField[];
  /** The aggregate whose record it is, when it is one's own response. */
  readonly aggregate?: string;
  /** The read's operation id; its hook answers the record's type. */
  readonly read: string;
  /** What the binding renders as: another binding of its name does not. */
  readonly access: string;
  /** The ids it was read by, as rendered. */
  readonly ids: readonly { readonly aggregate: string; readonly value: string }[];
}

export interface WalkEnv {
  /** The framework target the walk renders against.  Owns every
   *  framework-divergent seam (state / api / match / navigate plus
   *  the markup seams — comments, conditional children, style
   *  attribute, text escaping); the shared walker consults it
   *  instead of hardcoding TSX forms.  `walkBodyToTsx` threads
   *  `tsxTarget`; the Svelte walker threads `svelteTarget`. */
  target: WalkerTarget;
  /** The TypeScript type of an action's payload, for a shell that spells every
   *  type; unset, a handler types only a scalar payload. */
  payloadType?: (t: TypeIR) => string;
  /** The names a store member's local stays clear of, where the shell plans them
   *  for the whole file (`storeReservedNames`); unset, the page's own state,
   *  parameters and derived values. */
  storeReserved?: ReadonlySet<string>;
  pack: LoadedPack;
  /** The base path the bundle is served under (`/kiosk`), for a target whose
   *  router does not prefix it onto a root-relative link (SvelteKit): every
   *  root-relative destination the walk spells is spelled beneath it.  Unset
   *  for a root-served bundle and for a target whose router owns its base. */
  routeBase?: string;
  paramNames: ReadonlySet<string>;
  stateNames: ReadonlySet<string>;
  /** The page's actions and what a run of each awaits (`awaitingActions`). */
  awaiting?: ReadonlyMap<string, string[]>;
  /** What an action reads as it is at that moment (`state-now.ts`).  Unset on a
   *  target whose state is read in place, and on a frozen pack. */
  stateNow?: StateNow;
  /** The `FilterBar` the walk is inside of, and the state that holds its list's
   *  page number. */
  filterBar?: { readonly page: string | undefined } | undefined;
  /** Set while the statements of an action render. */
  inAction?: boolean;
  /** Set in a store's own module, which binds no store action: a call goes
   *  through the store it names. */
  storeCallNow?: { readonly own: string; render(store: string, action: string): string };
  /** Page/component `derived` binding names.  A body ref to one resolves
   *  to the hoisted computed (read with the same per-framework idiom as a
   *  state read — React bare, Vue `.value` in handler, Angular `()`); the
   *  shell hoists each as `useMemo`/`computed`/`$derived`.  Read-only:
   *  there's no write path (unlike `stateNames`). */
  derivedNames: ReadonlySet<string>;
  userComponents: ReadonlyMap<string, readonly ParamIR[]>;
  /** In-scope instance variable name → aggregate name, for the
   *  current body's params whose declared type is an aggregate (e.g.
   *  `component OrderPanel(order: Order)` → `order → "Order"`).  Lets
   *  `Action(order.confirm)` resolve the receiver's aggregate at walk
   *  time — the IR's `receiverType` is unresolved for page/component
   *  bodies (lowered with a neutral env). */
  paramTypes?: ReadonlyMap<string, string>;
  /** The records the page holds from an api read, by the name bound to each. */
  heldRecords?: ReadonlyMap<string, HeldRecord>;
  /** The aggregate whose history a `data:` binding holds, by the binding's name. */
  historyRows?: ReadonlyMap<string, string>;
  /** Page name → route path, so an `Action`'s `then: navigate(<Page>,
   *  …)` effect targets the page's real declared route. */
  pageRoutes?: ReadonlyMap<string, string>;
  /** Set where an action's statements render: the reads whose state the actions
   *  test themselves (`testedInActions`).  The answer of any other read is there
   *  when the action runs, because the page waits for it. */
  actionTests?: ReadonlySet<string>;
  /** The list reads the body takes whole (`wholeReadKeys`).  React only. */
  wholeReads?: ReadonlySet<string>;
  /** The reads whose answer the body takes through a `use` handle.  React only. */
  handleReads?: readonly ApiRead[];
  /** Page route → the gate a menu link to it evaluates (`navLinkGates`).  A
   *  `NavLink` whose route is here renders behind it and sets `usesCurrentUser`. */
  navGates?: ReadonlyMap<string, ExprIR>;
  /** Inside a `Nav`: its links that are current only on their own page
   *  (`exactNavRoutes`). */
  exactNavRoutes?: ReadonlySet<string>;
  /** True when the hosting frontend deployable has `auth: ui`.  Lets
   *  `Action(<instance>.<op>)` hide its button at runtime when the
   *  operation's `requires` predicate is currentUser-only (the action-level
   *  mirror of the page `requires` guard).  False → no button is gated. */
  authUi: boolean;
  /** Somebody who is not signed in can have this body on screen (`visitorReach`,
   *  `src/ir/plan/public-pages.ts`): the `currentUser` its host binds may be null. */
  visitors?: boolean;
  apiParamNames: ReadonlyMap<string, string>;
  /** Lambda params bound in the current sub-walk
   *  (source-side name → emitted JS name).  `Column("ID", o => o.id)`
   *  walks the accessor body with `o → "row"`; refs to `o` resolve
   *  to the JS identifier `row`.  Outer scope is unaffected. */
  lambdaParams: ReadonlyMap<string, string>;
  /** Lambda params bound to a PAGED query result, mapped to the query HANDLE
   *  that produced them (the Feliz Model field `AllOrders`, the JSX hook var).
   *  Only populated on a target implementing `renderPagedEnvelopeMember` — a
   *  target whose Model doesn't hold the envelope, so the scaffold's
   *  `rows.items` / `rows.totalPages` have to be resolved against something
   *  else.  Absent on every JSX target (they keep the envelope verbatim). */
  pagedListBindings?: ReadonlyMap<string, string>;
  /** Lambda params bound to an AUTO-paged query result — a hand-written
   *  `QueryView { of: X.all }` whose body was written for an array, so the
   *  binding is UNWRAPPED to the envelope's `items` — mapped to the enclosing
   *  ENVELOPE expression (`<hook>.data`).  A page-metadata read off such a
   *  binding (`rows.total`) belongs to the envelope, not to the row array it
   *  was unwrapped to, so the member walk re-roots it here.  Empty under
   *  explicit `paged: true` (the binding IS the envelope) and on any target
   *  owning the resolution through `renderPagedEnvelopeMember`. */
  pagedEnvelopeBindings?: ReadonlyMap<string, string>;
  /** Lambda params bound to a list read WHOLE (a `DataGrid`'s view), mapped to
   *  its row array.  No envelope holds the page facts there, so `rows.total` is
   *  answered from the array (`wholeListFact`). */
  wholeListBindings?: ReadonlyMap<string, string>;
  /** Lambda params bound to a query's ROW SET — the `data:` param of a
   *  non-`single` `QueryView`.  Such a param carries no array `TypeIR`
   *  (lowering leaves UI-primitive lambda params at the `string` placeholder)
   *  yet is a collection by construction, so a collection op read off it
   *  (`rows.count`) is only recognisable through this set.
   *
   *  Grown by exactly `ir/util/collection-op-site.ts`'s `rowSetLambdaParam` —
   *  the same function the IR-validate gate uses to grow its own scope — so
   *  the walker and `loom.frontend-collection-op-unsupported` cannot disagree
   *  about which nodes are collection-op sites.  A disagreement in the
   *  direction "gate allows, walker doesn't recognise" would re-open the
   *  verbatim emission the gate exists to prevent. */
  rowSetBindings?: ReadonlySet<string>;
  /** Identifiers emitted by the page shell that user-
   *  written sub-expressions can reference (e.g. inside a
   *  `CreateForm(of:, onSubmit:)` lambda, `create` is the mutation hook
   *  declared at function top).  Refs matching a name in this set
   *  emit as the bare identifier — no `unresolved` comment. */
  shellLocals: ReadonlySet<string>;
  /** The aggregates a walk reaches, by name, as the walker sees them: the
   *  model's.  Powers `CreateForm(of: <Agg>)` field dispatch, `IdLink(of:
   *  <Agg>)`'s label and the api-hook patterns that name an aggregate. */
  aggregatesByName: ReadonlyMap<string, WalkerAggregate>;
  /** The declared aggregates behind the walk; empty on every target (the
   *  seams read `aggregatesByName`, built from `model`). */
  domainAggregates: ReadonlyMap<string, AggregateIR>;
  /** What the walk knows about the bounded contexts the ui reaches. */
  model: WalkerModel;
  /** Workflows reachable from this UI's deployable.
   *  Powers `WorkflowForm(runs: <wf>)` field dispatch. */
  workflowsByName: ReadonlyMap<string, WalkerWorkflow>;
  /** Frontend-readable projection names — the detector's Pattern H set
   *  (`<apiHandle>.<Projection>`).  DERIVED from the served contexts rather
   *  than threaded through `walkBody`'s parameter list, since it is a pure
   *  function of facts the context already carries.
   *
   *  OPTIONAL because the several hand-built sub-walk contexts (a page's
   *  `derived` expressions, a store body, a component prop) cannot contain a
   *  `QueryView`, so they have no projection read to resolve.  Absent ⇒ the
   *  detector's Pattern H is inert and the walk is byte-identical. */
  projectionsByName?: ReadonlySet<string>;
  /** The LIST-shaped subset of `projectionsByName` — the reads whose response
   *  is a JSON array rather than one object (`projectionReadShape === "many"`:
   *  a `group by` read, or a shorthand row dump).  Drives `queryShape`'s
   *  single-vs-list answer for a projection read.  Same optionality rationale
   *  as above. */
  listShapedProjections?: ReadonlySet<string>;
  /** Extern frontend functions declared on this ui
   *  (`function f(…): T extern from "…"`) — names a body call can
   *  reference; the shell imports each used one from its
   *  conformance shim in the extern directory under `src/lib/`. */
  externFunctions?: ReadonlySet<string>;
  /** Semantic heading-nesting depth (accessibility.md, Layer 3 —
   *  derived whole-page structure).  Incremented by the `nesting: true`
   *  containers in the a11y contract (`Section` / `Card`) when they walk
   *  their children; consumed by `emitHeading` to derive the heading rank
   *  (`min(6, 2 + depth)`) when the author gives no explicit `level:`, so
   *  levels never skip.  Distinct from the layout-indentation `depth`
   *  param threaded through `walk()`.  Absent → 0 (page top → `<h2>`; the
   *  page chrome owns the single `<h1>`). */
  headingDepth?: number;
  /** i18n key prefix for user-visible text in this body — `page.<Page>` /
   *  `component.<Comp>` (M-T1.11, the React translation runtime).  When set
   *  (only the React walk sets it, and only when the app has extractable
   *  strings), a user-visible literal text slot emits a translation call
   *  `{t("<prefix>.<role>.<hash>", "<default>")}` keyed IDENTICALLY to the
   *  `contracts/messages.en.json` catalog (`i18n-emit.ts`).  Absent → text renders
   *  as the raw escaped literal (every non-React target, and React apps with no
   *  strings) — byte-identical to pre-i18n output. */
  i18nPrefix?: string;
}

/** Mutable accumulators written during the walk; read by the page
 *  shell afterwards.  Always shared by reference. */
export interface Sink {
  imports: ImportMap;
  usedParams: Set<string>;
  usesNavigate: boolean;
  /** M-T1.1 — set by a `Table` whose `renderSortedRows` seam references the
   *  shared `sortRows` helper.  Optional so the many `Sink` construction sites
   *  needn't all initialise it; only the interactive-table path writes it. */
  usesTableSort?: boolean;
  /** M-T1.1 — set by a `Table` whose `renderFilteredRows` seam references the
   *  shared `filterRows` helper.  Optional so the many `Sink` construction sites
   *  needn't all initialise it; only the interactive-table path writes it. */
  usesTableFilter?: boolean;
  /** M-T1.1 — set by a target's `renderDataGridChild` when the grid needs a
   *  module-level preamble + package dependency (Feliz).  Optional for the same
   *  reason as the two above: only that path writes it. */
  usesDataGrid?: boolean;
  /** A `QueryView`'s LIST `data:` lambda param → the aggregate its rows are.
   *
   *  Page bodies carry no `receiverType`, so `o.amount` inside a row lambda
   *  types as `string` and a primitive cannot tell a `money` column from a text
   *  one.  The enclosing query knows, so it records the binding here.  (The
   *  `single:` case already does the analogous thing through `paramTypes`; a
   *  separate map keeps LIST bindings from being mistaken for record ones by
   *  the `OperationForm`/`Action` resolution that reads `paramTypes`.) */
  listRowAggregates?: ReadonlyMap<string, string>;
  /** `data:` params bound to rows that carry no `id` (`rowHasNoId`): a projection's,
   *  a workflow's instances, a record that declares none. */
  rowsWithoutId?: ReadonlySet<string>;
  /** Set by `emitTabs` to the first `Tabs`' default value — drives the shell's
   *  controlled tab-state declaration (Vue). Optional; only the tabs path writes it. */
  tabsDefault?: string;
  usesState: boolean;
  /** True when a currentUser-gated action button emitted from this body
   *  (an `Action(<instance>.<op>)` whose op `requires` is client-evaluable).
   *  The React page shell binds `currentUser` + imports `useSession`. */
  usesCurrentUser: boolean;
  usesRouterLink: boolean;
  usesRouteId: boolean;
  usedUserComponents: Set<string>;
  usesChildren: boolean;
  dataBindings: Map<string, DataBinding>;
  /** When `CreateForm(of: <Agg>)` or `WorkflowForm(runs: <wf>)`
   *  is walked, the emitter records the metadata the shell needs
   *  (aggregate or workflow, BC, optional user-supplied
   *  `onSubmit:` lambda body, redirect path) so the shell can
   *  emit `useForm` + mutation hook + `handleSubmit` wiring at
   *  function top. */
  formOfs: FormOfState[];
  /** OPTIONAL opaque per-target sink — the mutable write side of
   *  `WalkResult.sink` (see there).  A render seam parks its own typed
   *  accumulator here (Angular: `AngularWalkerSink`); `unknown` keeps the
   *  shared walker framework-neutral. */
  sink?: unknown;
  /** `Action(<instance>.<op>)` mutation wiring (see
   *  `ActionMutationState`). */
  actionMutations: ActionMutationState[];
  /** Rendered `<script setup>` handler lines hoisted out of template position
   *  (Vue `DestroyForm`); see the `WalkResult` field. Lazily created. */
  hoistedHandlers?: string[];
  /** Module-scope declarations hoisted by a primitive; see the `WalkResult`
   *  field.  Created EAGERLY on the root context in `walkBody` — child
   *  contexts are `{ ...ctx }` spreads, so a lazily-created (`??=`) array on a
   *  nested context would be a fresh array the root never sees, and the
   *  declaration would be silently dropped. */
  hoistedModuleDecls?: string[];
  /** Sibling component FILES hoisted by a primitive; see the `WalkContext`
   *  field.  Same eager-creation discipline as `hoistedModuleDecls`. */
  hoistedComponentFiles?: { path: string; content: string }[];
  /** Accumulator for static `testid:` strings the body
   *  emits, used by the walker-side page-object builder. */
  collectedTestids: Set<string>;
  /** Extern functions actually called from this body — one shim
   *  import line each (`import { f } from "<hops>lib/f";`). */
  usedExternFunctions?: Set<string>;
  /** Named page/component `action`s referenced from this body (`onSubmit:
   *  next`, `rowAction: add`).  The page/component shell emits one hoisted
   *  handler function per referenced action from the Page/Component IR's
   *  `actions` list (named-actions-and-stores.md, Proposal A Stage 1) —
   *  tracking which are USED keeps unreferenced actions from tripping
   *  `noUnusedLocals` in the generated TSX. */
  usedActions?: Set<string>;
  /** Stores referenced from this body — store name → the set of members
   *  (state fields + actions) used (Stage 5).  The shell hoists one store
   *  hook import + per-member selector binding from this.  A shared `Map`
   *  reference, so child contexts accumulate into the same instance. */
  usedStores?: Map<string, Set<string>>;
  /** True when a `CodeBlock { … }` primitive emitted from this body.
   *  Read by the React orchestrator (aggregated across all pages)
   *  to drive conditional injection of the highlight.js CDN payload
   *  into the shell's `index.html`. */
  usesCodeBlock: boolean;
  /** True when a standalone `FileUpload(bind:)` primitive emitted from
   *  this body.  Read by the Angular page-shell to wire the
   *  `onFileUploadTo` method; unread on the other frontends. */
  usesFileUpload: boolean;
}

/** The combined context the shared core threads. Structurally
 *  assignable to both `WalkEnv` and `Sink`. */
export interface WalkContext extends WalkEnv, Sink {}

/** RHF wiring requirements recorded by `emitFormOf`,
 *  consumed by the page shell to splice the `useForm` declaration +
 *  request type + mutation hook + per-field `useAll<TargetX>` hooks
 *  at the top of the function body.
 *
 *  Discriminated union: `kind: "aggregate"` for `CreateForm(of: <Agg>)`,
 *  `kind: "workflow"` for `WorkflowForm(runs: <wf>)`.  The two share most
 *  fields (the form is rendered identically); they differ only in
 *  the imports / hook decls / default submit redirect that the
 *  shell emits around the form. */
export type FormOfState = AggregateFormState | WorkflowFormState | OperationFormState;

interface FormStateBase {
  /** The context the form's field types resolve in. */
  home: WalkerHome;
  /** X id targets needing `useXList()` injection at function top
   *  (resolved through `idTargetsInFields`).  One hook decl per
   *  target — collapsed across multiple `X id` fields on the same
   *  target aggregate. */
  idTargets: readonly WalkerAggregate[];
  /** True when any field needs RHF's `Controller` for binding
   *  (currently the case for enums + X id-as-select + bool +
   *  datetime + value-objects). */
  useController: boolean;
  /** Default-values literal for `useForm({ defaultValues: ... })`. */
  defaultValuesTs: string;
  /** Slug-prefixed testid namespace (e.g. `"orders-form"`). */
  testidNamespace: string;
  /** Pre-rendered field TSX (already through the per-pack
   *  `field-input-*` templates) — the shell splices these into the
   *  `<form>` body. */
  fieldHtmls: readonly string[];
  /** Field-array (`X[]` of a value-object) fields — the module template hoists
   *  one `useFieldArray` per entry (the dynamic-row field template renders the
   *  repeatable rows against it).  Empty for forms with no object arrays. */
  fieldArrays: readonly {
    readonly name: string;
    readonly pascal: string;
  }[];
  /** Optional user-supplied `onSubmit:` lambda body.  When null,
   *  the shell uses the scaffold-equivalent default. */
  onSubmitJs: string | null;
  /** The form's `z.input` type name (`Create<Agg>FormState` etc.) when the
   *  action schema carries a real TRANSFORM, i.e. it reaches a `money` field —
   *  the one wire type whose `z.input` ≠ `z.output` (decimal string in,
   *  `Decimal` out).  `undefined` otherwise.
   *
   *  Present ⇒ the shell must give `useForm` its THREE-generic form
   *  (`useForm<FormState, unknown, Request>`): `zodResolver` types the
   *  resolver's input as `z.input`, so the single-generic spelling asks for a
   *  `Resolver<Request, …>` and gets a `Resolver<FormState, …>` — TS2322 in
   *  the emitted page.  Absent ⇒ input and output are structurally identical
   *  and the single generic stays (no churn, and the `FormState` alias is only
   *  emitted where it diverges). */
  formStateType?: string;
}

export interface AggregateFormState extends FormStateBase {
  kind: "aggregate";
  agg: WalkerAggregate;
  /** Non-optional aggregate fields — optional fields are excluded
   *  from the create form, matching the scaffold New-page rule. */
  fields: AggregateIR["fields"];
  /** The author's command at the create's route, which the form sends in place
   *  of the aggregate's own create. */
  write?: { readonly module: string; readonly operationId: string };
}

export interface WorkflowFormState extends FormStateBase {
  kind: "workflow";
  workflow: WalkerWorkflow;
  /** Identifier base for this workflow's frontend surface — `<base>Request`,
   *  `<base>FormState`, `use<base>Workflow`.  Minted by the walker against the
   *  deployable's whole universe (`ir/util/request-names.ts`) and carried
   *  here, so the shells that render the form declare the SAME name the api
   *  module exported.  Equals `upperFirst(workflow.name)` unless an aggregate's
   *  create/operation request already spells that. */
  requestBase: string;
  /** Workflow params — all required (no optional filter; workflows
   *  don't have an "optional" notion the way aggregate fields do). */
  fields: WalkerWorkflow["params"];
}

/** `OperationForm(<instance>.<operation>)` — an aggregate-operation
 *  invocation form.  The operation is referenced through an in-scope
 *  instance (`order.confirm` for a component param, `data.confirm` for
 *  a Detail page's loaded record); the receiver's aggregate is
 *  resolved via `ctx.paramTypes`.  Unlike create/workflow forms (one
 *  per page, page-scope `useForm`), op-forms are emitted as
 *  module-scope components (`function <Op>Form`) opened via the
 *  modals manager, so a Detail page can host several without RHF-local
 *  collisions.  The page scope declares the mutation hook
 *  (`const <op> = use<Op><Agg>(<idExpr>)`). */
export interface OperationFormState extends FormStateBase {
  kind: "operation";
  agg: WalkerAggregate;
  op: WalkerOperation;
  /** Operation params (always required — params have no optional
   *  notion).  Empty ⇒ the form renders a "no parameters" note. */
  fields: WalkerOperation["formParams"];
  /** JS expression for the instance id the mutation targets.
   *  `<instance>.id` when the instance is a function-top param;
   *  `id ?? ""` (the route param) when it's a render-lambda binding
   *  not in scope where the page-top hook is declared. */
  idExpr: string;
  /** Trigger button surface, read from the enclosing `Modal`'s
   *  `trigger: Button(...)`.  Packs without a modals manager
   *  (shadcn/mui/chakra) render the trigger inside the self-
   *  contained `<Op>OpModal` component, so they need it here. */
  triggerLabel: string;
  /** The operation's identity-keyed label (`<Ctx>.<Agg>.op.<op>`) as a markup
   *  token and an expression — the submit button's text and the dialog title's
   *  fallback.  Absent when the implicit model-text sites are off
   *  (`_walker/model-text-sites.ts`): the shell then uses the humanized name. */
  opLabel?: { markup: string; expr: string };
  /** The dialog's TITLE, read from the enclosing `Modal`'s `title:` — the
   *  `modalTitle` user-visible slot, so it is already extracted into the
   *  catalog and already translated here (D-I18N-ATTR).  Two spellings,
   *  because packs render the title in both positions: `modalTitle` for a
   *  markup-text slot (`<DialogTitle>…</DialogTitle>`), `modalTitleExpr` for a
   *  JS prop (Mantine's `modals.open({ title: … })`).  Undefined ⇒ no authored
   *  title; the page-shell falls back to the humanized op name. */
  modalTitle?: string;
  modalTitleExpr?: string;
  /** The op-module template's dismiss button label (markup text), routed
   *  through the `chrome.*` catalog key `opDialogChrome` picks (the template
   *  can't reach a WalkContext). */
  cancelLabel?: string;
  /** The success toast's text, as a target-native VALUE expression (a `t(…)`
   *  call or a quoted literal): the per-operation whole sentence
   *  (`chrome.operationSucceeded.<op>`), resolved where a WalkContext exists. */
  successMessage?: string;
  /** `onResult:` arms, as statements the op module's submit handler runs: after the write
   *  resolves (`onResultSuccessJs`, with the response in `result`), and when it fails with a
   *  variant's problem body (`onResultCatchJs`, with the error in `e`).  Absent ⇒ the default
   *  toast and close. */
  onResultSuccessJs?: string;
  /** The success statements read the response (`result`). */
  onResultReadsResponse?: boolean;
  onResultCatchJs?: string;
  /** The page's local for the write's hook, where the page names it apart from
   *  its other locals (`writeLocal`); a frozen target names it by the write. */
  local?: string;
  /** `then:`: the page's statement that runs once the write has succeeded and
   *  the dialog has closed. */
  thenJs?: string;
  /** The accessible name of the dialog's close icon, as a target-native VALUE
   *  expression (a `t(…)` call or a quoted literal) for an attribute/prop slot
   *  — never equal to the submit label (`opDialogChrome`).  Read only by the
   *  packs whose dialog renders a close icon. */
  closeLabelExpr?: string;
  /** True when this is the aggregate's primary operation (first
   *  public op) — `false` for the rest.  Platform-neutral emphasis
   *  token; each pack's template maps it to its button vocabulary. */
  triggerPrimary: boolean;
  /** In-scope record variable (the op-form's instance receiver, e.g.
   *  `data` on a Detail page) when the active pack threads the record into
   *  its op-form component (`manifest.seedsOpFormRecord`).  Set ⇒ a
   *  `this.<field>` param default was seeded as `<recordVar>.<field>` in
   *  `defaultValuesTs`, and the trigger/component must pass the record prop.
   *  Undefined ⇒ no record threaded (this-relative defaults fell back). */
  recordVar?: string;
  /** Type of the threaded record (the aggregate's response type,
   *  `<Agg>Response`) — the `record` prop annotation.  Present iff
   *  `recordVar` is. */
  recordType?: string;
  /** The loaded record the form acts on, as the page names it. */
  record?: string;
  /** Present iff the operation carries a `when` state gate — the trigger
   *  queries the backend's `GET /{id}/can_<op>` companion and is disabled
   *  while it answers `allowed: false`.  Absent ⇒ no probe query, output
   *  byte-identical to an ungated op. */
  gate?: OpGateState;
  /** The trigger states its own `disabled:` (an api write's `!can …`), so the
   *  form component takes the `disabled` props with no probe of its own. */
  triggerGated?: true;
  /** The write goes out through `src/api/routes.ts`, every field in its request
   *  and none beside it (`idExpr` is empty). */
  write?: { readonly module: string; readonly slug: string };
  /** The values the call gives: sent, and not asked. */
  given?: readonly { readonly name: string; readonly label: string; readonly value: string }[];
  /** The threaded record carries its row version. */
  versioned?: boolean;
  /** The inputs that refuse a blank (`refusedBlanks`), as a list of paths. */
  refusedBlanks?: string;
  /** The function that refuses them, as the page names it. */
  refusingBlanks?: string;
  /** The function that says why a given value was refused, as the page names it. */
  givenError?: string;
  /** Which form of its write this is on the page, from the second on. */
  nth?: number;
}

/** Is a `navigate` target a path computed at run time?  A string literal is a
 *  route path, and a name that nothing on the page binds is a page. */
function isComputedPath(to: ExprIR, ctx: WalkContext): boolean {
  if (to.kind === "literal") return to.lit !== "string";
  if (to.kind !== "ref") return true;
  return (
    !ctx.pageRoutes?.has(to.name) &&
    (to.refKind === "store-field" ||
      ctx.lambdaParams.has(to.name) ||
      ctx.stateNames.has(to.name) ||
      ctx.derivedNames.has(to.name) ||
      ctx.paramNames.has(to.name))
  );
}

/** Resolve a `navigate(<Page>[, <state>])` CALL — in `then:` position (where
 *  `emitActionThen` has always handled it) or as a bare STATEMENT in a page
 *  `action` body (where nothing did, so it fell through to the generic
 *  `${name}(${args})` line and emitted `navigate(/* unresolved: Other *​/
 *  undefined)` against a `navigate` the shell never imported).  Returns
 *  undefined when the call is not a navigate, so a caller can fall through.
 *
 *  The page-ref → route derivation stays here (it reads `ctx.pageRoutes`, a
 *  walker concern) and the target contributes only its own navigation form
 *  through `renderNavigate`; `usesNavigate` is the shell's cue to bind the
 *  navigator (`useNavigate` / `useRouter` / `inject(Router)`). */
export function tryRenderNavigateCall(
  name: string,
  args: readonly ExprIR[],
  ctx: WalkContext,
): string | undefined {
  if (name !== "navigate") return undefined;
  const pageRef = args[0];
  // A COMPUTED path (`navigate("/orders/" + oid)`, or a state field or a
  // binding that holds one) is an expression, never a page name.
  if (pageRef && isComputedPath(pageRef, ctx) && ctx.target.renderComputedNavigate) {
    ctx.usesNavigate = true;
    return ctx.target.renderComputedNavigate(emitExpr(pageRef, ctx));
  }
  // A STRING first argument is a literal route path (`navigate("/orders")`).
  // `pageRoutes` is keyed by the page's bare name, and the scaffold names every
  // aggregate's list page `List` inside its own `area` — so a page REF cannot
  // address one list unambiguously, and a body that must reach a specific route
  // spells the path.  Before this arm such a call silently resolved to `"/"`.
  const route =
    pageRef && pageRef.kind === "literal" && pageRef.lit === "string"
      ? pageRef.value
      : pageRef && pageRef.kind === "ref"
        ? (ctx.pageRoutes?.get(pageRef.name) ?? `/${snake(pageRef.name)}`)
        : "/";
  ctx.usesNavigate = true;
  // A second arg is an opaque route-state expression (`navigate(Page, sel)`);
  // the contract's `stateExpr` escape hatch embeds it verbatim.
  const stateArg = args[1];
  const stateExpr = stateArg ? emitExpr(stateArg, ctx) : undefined;
  return ctx.target.renderNavigate(route, [], stateExpr);
}

export function walk(
  expr: ExprIR,
  ctx: WalkContext,
  depth: number,
  /** The KIND of slot this child lands in — a single-expression VALUE slot
   *  (the DEFAULT: a `QueryView` branch, a `match` arm, a ternary branch, a
   *  table cell, a `Stat`/`KeyValueRow` value, a component's `slot` prop, the
   *  page body root) or a container's children SEQUENCE, which every caller
   *  that HAS one opts into explicitly.  The default is the restrictive answer
   *  because the two mistakes are not symmetric — see `ChildSlot`; the
   *  `"children"` opt-ins are pinned by `child-slot-ratchet.test.ts`.
   *
   *  Passed as an ARGUMENT rather than carried on `ctx` deliberately: it
   *  describes THIS position only and must not leak into the walked node's own
   *  children (a `Stack` inside a value slot still opens a children
   *  sequence). */
  slot: ChildSlot = "value",
): string {
  // A value child renders as text in a target that renders its own
  // expressions (`WalkerTarget.renderTextContentOverride`).
  const text = ctx.target.renderTextContentOverride?.(expr, ctx);
  if (text !== undefined) return text;
  const answer = viewOverAnswer(expr, ctx);
  if (answer) return renderQueryView(answer.view, ctx, depth, answer);
  // A data read in child position renders as its access site, interpolated.
  const access = detectDataAccess(expr, ctx);
  if (access) {
    const binding = bindAccess(access, ctx, (e) => emitExpr(e, ctx));
    return ctx.target.renderInterpolation(renderAccessSite(access, binding, ctx));
  }
  switch (expr.kind) {
    case "call":
      return emitComponent(expr, ctx, depth, slot);
    case "modelText":
      // `label(…)` / `plural(…)` as a markup child — its translated text.
      return ctx.target.renderInterpolation(localizedModelTextNode(ctx, expr), {
        kind: "primitive",
        name: "string",
      });
    case "literal":
      // String literal in a child position becomes a markup text node.
      // Other literal kinds (int / decimal / bool) stay as
      // interpolated JS literals.
      // A value slot may be a JS expression (`{cond && (…)}`, a prop), where
      // bare text would read as a name: a fragment holds it.
      if (expr.lit === "string") {
        const text = ctx.target.escapeText(expr.value);
        return slot === "value" ? (ctx.target.wrapMultiRoot?.(text) ?? text) : text;
      }
      if (expr.lit === "bool") return ctx.target.renderInterpolation(expr.value);
      if (expr.lit === "null") return ctx.target.renderInterpolation("null");
      if (expr.lit === "now")
        return ctx.target.renderInterpolation(ctx.target.exprLiteral(expr.lit, expr.value));
      return ctx.target.renderInterpolation(expr.value);
    case "ref":
      // Refs to a lambda-bound param resolve to its
      // emitted JS name (e.g. `o.id` inside `o => …` walks with
      // `o → "row"`).  Interpolate as a markup child.
      {
        const jsName = ctx.lambdaParams.get(expr.name);
        if (jsName) return ctx.target.renderInterpolation(jsName);
      }
      // `<Store>.<field>` read in markup-child position (Stage 5) — record the
      // use (shell hoists the selector) and interpolate the bound local.  Fail
      // loudly on a frontend that hasn't wired stores.
      if (expr.refKind === "store-field" && expr.storeName) {
        if (!ctx.target.renderStoreFieldRead) {
          throw new Error(
            `store: ${ctx.target.framework} not yet implemented (\`${expr.storeName}.${expr.name}\` read)`,
          );
        }
        recordStoreUse(ctx, expr.storeName, expr.name);
        return ctx.target.renderInterpolation(
          storeFieldReadUseSite(ctx, expr.storeName, expr.name),
        );
      }
      // Refs that match a route param name emit as
      // interpolated expressions (`{name}`).  React Router's
      // `useParams()` brings these into scope at render time; the
      // page-shell generator destructures the used names.  Refs that
      // don't match a param emit as a placeholder comment so the
      // build error stays visible.
      if (ctx.paramNames.has(expr.name)) {
        ctx.usedParams.add(expr.name);
        return ctx.target.renderInterpolation(targetIdent(ctx, expr.name));
      }
      // Refs that match a state field name emit the
      // same way; the shell brings them into scope via `useState`.
      // Delegated to tsxTarget.renderStateRead — see
      // `src/generator/_walker/target.ts`.  TSX is position-invariant
      // (template == handler), but we pass the JSX-child position
      // for clarity at the call site; the brace wrap is JSX-child
      // syntax and stays here.
      if (ctx.stateNames.has(expr.name)) {
        ctx.usesState = true;
        const stateRef = {
          field: { name: expr.name, type: { kind: "primitive" as const, name: "string" as const } },
          name: expr.name,
        };
        return ctx.target.renderInterpolation(ctx.target.renderStateRead(stateRef, "template"));
      }
      // A `derived` binding — read with the same per-framework idiom as a
      // state field (computed refs unwrap identically), but no `usesState`
      // (the shell hoists it as a computed, not `useState`).
      if (ctx.derivedNames.has(expr.name)) {
        return ctx.target.renderInterpolation(renderDerived(ctx, expr.name, "template"));
      }
      return giveUp(ctx.target, "loom.unresolved-page-ref", `ref: ${expr.name}`);
    case "match": {
      // Predicate-arms conditional rendering (page-metamodel §7).
      // Each arm's value walks as markup in the caller's scope; the
      // value-expression shape comes from the target seam
      // (renderMatch).  Interpolation-wrap in child position,
      // exactly as the ternary arm below.
      const armValue = (value: ExprIR, index: number): string => {
        const armCtx = enterScope(ctx, { kind: "match-arm", match: expr, index });
        const rendered = walk(value, armCtx, depth + 1, "value");
        if (armCtx !== ctx) propagateChildFlags(ctx, armCtx);
        return rendered;
      };
      const arms = expr.arms.map((arm, i) => ({
        predicate: emitExpr(arm.cond, ctx),
        value: armValue(arm.value, i),
      }));
      const elseArm = expr.otherwise ? armValue(expr.otherwise, expr.arms.length) : undefined;
      return ctx.target.renderMatchChild(arms, elseArm, depth);
    }
    case "ternary": {
      // Conditional rendering.  `cond ? <A /> : <B />`
      // works as a top-level body (depth 0 — JSX-element inside the
      // function's `return ( … )` parens).  In nested child
      // position, JSX requires brace-wrapping `{ cond ? … : … }`.
      const cond = emitExpr(expr.cond, ctx);
      const thenS = walk(expr.then, ctx, depth + 1, "value");
      const elseS = walk(expr.otherwise, ctx, depth + 1, "value");
      return ctx.target.renderConditionalChild(cond, thenS, elseS, depth);
    }
    case "coalesce":
      // A VALUE in markup-child position (`o => o.nickname ?? "—"` as a cell
      // accessor body): interpolated like `member` below.
      return ctx.target.renderInterpolation(emitExpr(expr, ctx), provableStringType(expr));
    case "member":
      // Member access in markup-child position (e.g. an
      // accessor lambda body `o => o.id` walks `o.id` as the body
      // of a `<Table.Td>` cell).  Emit as an interpolated JS
      // expression; `emitExpr` resolves the receiver (lambda
      // param, hook, state) and concatenates the member name.
      // `provableStringType` is `undefined` for a member (its resolved
      // type is unreliable for untyped scaffold accessors), so a
      // text-coercing target keeps its cast — safe today, and the site
      // widens to the real type once accessors are typed.  A member declared
      // optional may be absent, which every target renders as empty text.
      return ctx.target.renderInterpolation(
        emitExpr(expr, ctx),
        provableStringType(expr),
        interpolationAbsence(expr),
      );
    case "method-call":
      // An intrinsic call in markup-child position — `KeyValueRow { "Note",
      // note.toUpper() }`.  Identical in kind to `member` above: a VALUE
      // expression `emitExpr` already renders (it is what `Text { … }` does
      // with the same source), so element position had no reason to refuse it.
      // Without this arm the value slot degraded to `/* unsupported expr:
      // method-call */` while the visually identical `Text` twin rendered
      // `"abc".toUpperCase()` — the same expression, two outcomes, one page.
      return ctx.target.renderInterpolation(emitExpr(expr, ctx), provableStringType(expr));
    case "convert":
    case "binary":
    case "unary":
    case "paren":
      // A computed VALUE in markup-child position — `KeyValueRow { "Sum", a +
      // b }`, `string(clicks)`, `-n`, `(a + b)`.  `emitExpr` already renders
      // each (it is what `Text { … }` and `Stat { … }` do with the same
      // source), so element position has no reason to refuse them.
      return ctx.target.renderInterpolation(emitExpr(expr, ctx), provableStringType(expr));
    // The kinds MARKUP-CHILD position cannot render.  Every one degrades
    // through the catalogued `loom.page-expr-unrenderable` give-up sentinel —
    // a visible, scannable comment in the emitted page, never a silent drop.
    // They are enumerated rather than swept into a bare `default` so a NEW
    // `ExprIR.kind` is a compile error here (the `never` below), on all six
    // frontends at once, instead of quietly defaulting to "unrenderable".
    case "exists":
    case "this":
    case "id":
    case "lambda":
    case "new":
    case "object":
    case "list":
    case "authz-filter":
    case "duration":
    case "i18nFormat":
    case "action-ref":
      return giveUp(ctx.target, "loom.page-expr-unrenderable", `unsupported expr: ${expr.kind}`);
    default: {
      const _exhaustive: never = expr;
      return _exhaustive;
    }
  }
}

function emitComponent(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
  slot: ChildSlot = "value",
): string {
  // Typed walker-primitive dispatch — the registry at
  // src/generator/_walker/registry.ts owns the per-target renderer
  // table.  Adding a primitive is one edit there (plus the renderer
  // function); the language-side admissibility sets are pinned to
  // the same registry by the completeness test.
  const def = WALKER_PRIMITIVES[call.name];
  if (def?.tsx) return def.tsx(call, ctx, depth, slot);
  // Names not in the stdlib dispatch table fall through to user-
  // component invocation when they match a registered ComponentIR.
  if (ctx.userComponents.has(call.name)) {
    // A target may override component invocation entirely (Angular renders an
    // `ngComponentOutlet` container, not a JSX-family `<Name>` tag).  The
    // JSX/markup frontends leave the seam undefined → the shared JSX path,
    // byte-identical.
    const override = ctx.target.renderUserComponent?.(call, ctx, depth);
    return override ?? emitUserComponent(call, ctx, depth);
  }
  // Registered primitive without a `tsx` renderer.  Two ways to land here:
  // a source-admissible primitive no target implements yet, or a `group: "sub"`
  // primitive (`Tab`, `Column`) spelled outside the parent that consumes it
  // inline — the latter is now rejected at the IR tier by
  // `loom.sub-primitive-misplaced`, so this arm is the belt to that braces.
  // Surface a comment either way, so the gap is visible in generated output
  // rather than silently producing nothing useful.
  //
  // The message must not name React: this core is shared by React, Vue,
  // Svelte, Angular, Feliz and Flutter through `WalkerTarget`, so React's name
  // would land in the Angular/Flutter output too.
  if (def) {
    return giveUp(
      ctx.target,
      "loom.sub-primitive-misplaced",
      `${call.name}: not supported by the walker yet`,
    );
  }
  return giveUp(ctx.target, "loom.unknown-page-element", `unknown layout component: ${call.name}`);
}

// Layout primitives (Stack, Group, Grid, Container, Tabs) live in
// walker/primitives/layout.ts.

/** Table primitive.
 *
 *  Surface:
 *
 *    Table(
 *      rows: <expr>,                  // any data-source expression
 *      Column("ID", o => o.id),       // positional Column(...) calls
 *      Column("Status", o => Badge(o.status)),
 *      onRowClick: o => /* … *\/,     // optional
 *      testid: "orders-table"          // optional
 *    )
 *
 *  Lowers to a packed-table TSX block with a header row + a body
 *  produced by `<rowsExpr>.map((row) => …)`.  Column accessors are
 *  lambdas; the lambda's source-side param name is rebound to the
 *  emitted JS identifier `row` for the duration of the column body
 *  walk (via WalkContext.lambdaParams).  Cell bodies that are
 *  primitive calls (`Badge(…)`) emit as JSX; member-access bodies
 *  (`o.id`) emit as `{row.id}`. */
// The Table primitive (emitTable + emitColumn) lives in
// walker/primitives/table.ts.

/** Propagate boolean / object flags written on a
 *  child WalkContext back to the parent.  Maps + Sets share
 *  references through the spread, but primitive flags
 *  (`usesNavigate`, `usesRouterLink`, `usesState`, `usesChildren`)
 *  and the `formOf` slot need explicit copy-back, otherwise an
 *  IdLink emitted inside a `QueryView(data: rows => …)` lambda
 *  would set `usesRouterLink: true` on the throwaway child ctx
 *  while the page shell still sees `false` on the parent and
 *  forgets to import `Link`. */
/** `ctx` for a child scope: the same context under the sink the target derives
 *  for that scope (`WalkerTarget.scopeSink`), or `ctx` itself when the target
 *  keeps no per-scope state.  A derived context is a copy, so its caller
 *  propagates the child flags back (`propagateChildFlags`). */
export function enterScope(ctx: WalkContext, scope: WalkScope): WalkContext {
  const sink = ctx.target.scopeSink?.(ctx.sink, scope);
  return sink === undefined ? ctx : { ...ctx, sink };
}

export function propagateChildFlags(parent: WalkContext, child: WalkContext): void {
  if (child.usesNavigate) parent.usesNavigate = true;
  if (child.usesRouterLink) parent.usesRouterLink = true;
  if (child.usesRouteId) parent.usesRouteId = true;
  if (child.usesTableSort) parent.usesTableSort = true;
  if (child.usesTableFilter) parent.usesTableFilter = true;
  if (child.usesDataGrid) parent.usesDataGrid = true;
  if (child.tabsDefault !== undefined && parent.tabsDefault === undefined) {
    parent.tabsDefault = child.tabsDefault;
  }
  if (child.usesState) parent.usesState = true;
  if (child.usesCurrentUser) parent.usesCurrentUser = true;
  if (child.usesChildren) parent.usesChildren = true;
  if (child.usesCodeBlock) parent.usesCodeBlock = true;
  if (child.usesFileUpload) parent.usesFileUpload = true;
  for (const f of child.formOfs) {
    if (!parent.formOfs.includes(f)) parent.formOfs.push(f);
  }
}

/** Record that a store member (field read / action call) was used from this
 *  body so the page/component shell can hoist the store hook import + one
 *  selector binding per member (named-actions-and-stores.md §3, Stage 5).
 *  The `usedStores` map is shared by reference across child contexts. */
export function recordStoreUse(ctx: WalkContext, storeName: string, member: string): void {
  if (!ctx.usedStores) return;
  let members = ctx.usedStores.get(storeName);
  if (!members) {
    members = new Set();
    ctx.usedStores.set(storeName, members);
  }
  members.add(member);
}

/** Record a use of a store action, which its host binds with the action's own
 *  hook when the action awaits. */
function recordStoreAction(
  ctx: WalkContext,
  storeName: string,
  action: string,
  awaits: boolean | undefined,
): void {
  recordStoreUse(ctx, storeName, awaits ? storeAwaitingMember(action) : action);
}

/** The use-site read form for a `<Store>.<field>` reference (Stage 5).  The
 *  expression diverges per frontend: React references the shell-bound local
 *  (`lines` — the shell hoists `const lines = useCart((s) => s.lines)`), while
 *  Angular reads the injected store member's signal in place
 *  (`this.cart.lines()` — the shell injects `readonly cart = inject(CartStore)`).
 *  Angular qualifies with `this.` so the SAME form works in a template binding
 *  AND in a generated class-method body (a page action) — Angular templates
 *  accept `this`, and a method body requires it.  The walker records the use
 *  via `recordStoreUse`; this only decides what the body emits at the
 *  reference. */
export function storeFieldReadUseSite(ctx: WalkContext, storeName: string, field: string): string {
  if (ctx.target.framework === "angular") {
    return `this.${storeName[0]!.toLowerCase()}${storeName.slice(1)}.${field}()`;
  }
  // A field local named after a target keyword (Dart `class`, F# `member`) is
  // spelled through `escapeIdent`; the shells' bindings apply the same spelling.
  return targetIdent(ctx, storeLocalFor(ctx, storeName, field));
}

/** The use-site spelling of a store ACTION's shell-bound local — the
 *  store-action twin of `storeFieldReadUseSite`: an action named after a target
 *  keyword (Dart `while`, F# `fixed`) is spelled through `escapeIdent`, exactly
 *  as the shells spell the binding.  Every other frontend has no `escapeIdent`,
 *  so the local is unchanged there. */
export function storeActionLocalUseSite(
  ctx: WalkContext,
  storeName: string,
  action: string,
): string {
  return targetIdent(ctx, storeLocalFor(ctx, storeName, action));
}

/** The shell-bound local name for a store member referenced from this body
 *  (Stage 5).  Bare member name in the common case; store-qualified
 *  (`cartLines`) when it collides with a page-level binding (state / param /
 *  derived, and every other name of the file where the shell plans them) to
 *  avoid a duplicate declaration.  The page/component shell's
 *  `renderStoreWiring` computes the same name from the same reserved set, so the
 *  binding and the use-site always agree. */
export function storeLocalFor(ctx: WalkContext, storeName: string, member: string): string {
  const reserved =
    ctx.storeReserved ??
    new Set<string>([...ctx.stateNames, ...ctx.paramNames, ...ctx.derivedNames]);
  return storeMemberLocal(storeName, member, reserved);
}

/** The shell-bound handler a slot's action reference names, recorded so the
 *  shell binds it: the page's own action, or a store's. */
export function handlerLocal(
  ref: Extract<ExprIR, { kind: "action-ref" }>,
  ctx: WalkContext,
): string {
  if (ref.storeName !== undefined) {
    recordStoreAction(ctx, ref.storeName, ref.actionName, ref.awaits);
    return storeActionLocalUseSite(ctx, ref.storeName, ref.actionName);
  }
  ctx.usedActions?.add(ref.actionName);
  return targetIdent(ctx, ref.actionName);
}

/** Extend the WalkContext.lambdaParams map with a new
 *  binding without mutating the parent map.  Caller spreads the
 *  rest of the context and overrides `lambdaParams` with the
 *  result. */
export function extendLambdaParams(
  ctx: WalkContext,
  srcName: string,
  jsName: string,
): ReadonlyMap<string, string> {
  const next = new Map(ctx.lambdaParams);
  next.set(srcName, jsName);
  return next;
}

/** Render the hoisted handler functions for a page/component's named
 *  `action`s (named-actions-and-stores.md, Proposal A Stage 1).  Only the
 *  actions in `used` are emitted (an unreferenced action would trip
 *  `noUnusedLocals` in the generated TSX).  Each body lowers through the
 *  SAME `emitStmt` path as an anonymous handler block — state writes, calls,
 *  navigate all resolve against `baseCtx` — so a body that mutates state sets
 *  `baseCtx.usesState`, which the shell reads to import the state runtime.
 *  The declaration shape (arrow const vs class method) is the active target's
 *  `renderNamedHandler` seam (JSX/markup default: `const <name> = (<p>?) =>
 *  { … }`).  Returns one joined string (newline-separated), or `""` when
 *  nothing is emitted — splice it into the shell's declaration region. */
/** Expand a set of directly-referenced action names to its transitive
 *  closure over sibling action→action calls (Proposal A Stage 1, Fix 1).  An
 *  action whose handler is emitted (because markup referenced it) may itself
 *  call another sibling action via a `target: "action"` body statement; that
 *  callee's handler must also emit, even if no markup references it directly.
 *  Pure over the action list — declaration order is irrelevant. */
export function closeUsedActions(
  actions: readonly ActionIR[],
  seed: ReadonlySet<string>,
): Set<string> {
  const byName = new Map(actions.map((a) => [a.name, a] as const));
  const closed = new Set(seed);
  const stack = [...seed];
  while (stack.length > 0) {
    const name = stack.pop() as string;
    const action = byName.get(name);
    if (!action) continue;
    for (const s of action.body) {
      if (s.kind === "call" && s.target === "action" && !closed.has(s.name)) {
        closed.add(s.name);
        stack.push(s.name);
      }
    }
  }
  return closed;
}

/** `x == null` / `x != null`, either way round. */
function isNullTest(e: Extract<ExprIR, { kind: "binary" }>): boolean {
  const isNull = (x: ExprIR): boolean => x.kind === "literal" && x.lit === "null";
  return (e.op === "==" || e.op === "!=") && isNull(e.left) !== isNull(e.right);
}

/** One argument of a call, or a prop: see `WalkerTarget.renderArgument`. */
export function emitArgument(e: ExprIR, ctx: WalkContext): string {
  const value = emitExpr(e, ctx);
  return ctx.target.renderArgument?.(value, e, ctx) ?? value;
}

/** The TypeScript spelling of an action parameter the client already holds as text or a number. */
function wireTsOfActionParam(t: TypeIR): string | undefined {
  if (t.kind === "id") return "string";
  if (t.kind !== "primitive") return undefined;
  switch (t.name) {
    case "string":
    case "guid":
      return "string";
    case "int":
      return "number";
    case "long":
      return "bigint";
    case "bool":
      return "boolean";
    default:
      return undefined;
  }
}

export function renderActionHandlers(
  actions: readonly ActionIR[],
  used: ReadonlySet<string>,
  baseCtx: WalkContext,
): string {
  const out: string[] = [];
  // Transitively include any sibling action a used action's body calls, so
  // its handler emits too (Proposal A Stage 1, Fix 1).
  const effectiveUsed = closeUsedActions(actions, used);
  for (const action of actions) {
    if (!effectiveUsed.has(action.name)) continue;
    // Each parameter binds as a lambda param so body refs to it resolve,
    // spelled through `escapeIdent` (a Dart-reserved / F#-keyword name) once,
    // for the declaration and every body ref alike.
    const params = action.params.map((p) => ({ ...p, local: targetIdent(baseCtx, p.name) }));
    const lambdaParams = new Map(baseCtx.lambdaParams);
    for (const p of params) lambdaParams.set(p.name, p.local);
    const handlerCtx: WalkContext = params.length > 0 ? { ...baseCtx, lambdaParams } : baseCtx;
    const bodyStmts = action.body.map((s) => emitStmt(s, handlerCtx));
    if (handlerCtx !== baseCtx) propagateChildFlags(baseCtx, handlerCtx);
    // An action whose body awaits a remote effect (a `variant-match` over
    // `await <op>()` — async-actions-and-effects.md Stage 2) must be `async` so
    // the emitted body can `await`.
    const isAsync = action.body.some(stmtIsAwaited);
    const asyncKw = isAsync ? "async " : "";
    // A strict TypeScript handler types its parameters: an `X id` is the wire string.
    const typedParams = params
      .map(({ type, local }) => {
        const ts = baseCtx.payloadType
          ? baseCtx.payloadType(type)
          : baseCtx.target.framework === "react"
            ? wireTsOfActionParam(type)
            : undefined;
        return ts ? `${local}: ${ts}` : local;
      })
      .join(", ");
    if (isAsync && isReferencePair(baseCtx)) {
      const useAction = nameFrom(baseCtx, "../platform/use-action", "useAction");
      out.push(
        `const ${action.name} = ${useAction}(async (${typedParams}) => { ${bodyStmts.join(" ")} });`,
      );
      continue;
    }
    out.push(
      baseCtx.target.renderNamedHandler?.(action.name, params[0]?.local, bodyStmts, {
        async: isAsync,
      }) ?? `const ${action.name} = ${asyncKw}(${typedParams}) => { ${bodyStmts.join(" ")} };`,
    );
  }
  return out.join("\n");
}

/** action → the awaiting actions a run of it starts, itself or through a
 *  sibling it calls: what the control bound to it waits for. */
export function awaitingActions(
  actions: readonly ActionIR[],
  /** The local a store action is bound to. */
  storeLocal: (storeName: string, action: string) => string,
): ReadonlyMap<string, string[]> {
  const awaiting = new Set(actions.filter((a) => a.body.some(stmtIsAwaited)).map((a) => a.name));
  const byName = new Map(actions.map((a) => [a.name, a] as const));
  const stores = (name: string): string[] => {
    const out: string[] = [];
    for (const top of byName.get(name)?.body ?? [])
      walkStmtsDeep(top, (s) => {
        if (s.kind === "call" && s.target === "store-action" && s.store && s.awaits)
          out.push(storeLocal(s.store, s.name));
      });
    return out;
  };
  return new Map(
    actions.map((a) => {
      const run = [...closeUsedActions(actions, new Set([a.name]))];
      return [a.name, [...run.filter((n) => awaiting.has(n)), ...new Set(run.flatMap(stores))]];
    }),
  );
}

/** True when a statement — or a nested arm / `else` body — contains an awaited
 *  effect: a `variant-match`, whose subject is `await <op>()`.  Drives the
 *  `async` handler wrapper (async-actions-and-effects.md Stage 2).
 *
 *  The recursion matches what the doc always claimed.  It was a bare
 *  `kind === "variant-match"` test, which is only ever RIGHT by accident: the
 *  sole statement kind that nests other statements IS `variant-match`, so a
 *  nested one always has a `variant-match` ancestor at top level and the flat
 *  test happened to see it.  The moment the page-statement vocabulary grows a
 *  second nesting kind (an `if`, an `attempt` — M-T1.7/M-T1.8 both add one),
 *  the flat test emits a NON-async handler whose body still `await`s, which is
 *  a hard `tsc` failure in generated code.  Recursing now costs nothing
 *  (byte-identical on every shape that exists) and removes the trap. */
export function stmtIsAwaited(s: StmtIR): boolean {
  if (s.kind === "variant-match") return true;
  let nested = false;
  walkStmtChildren(
    s,
    () => {},
    (child) => {
      if (stmtIsAwaited(child)) nested = true;
    },
  );
  return nested;
}

/** Money(value, currency?, decimals?, testid?).  Renders
 *  through the pack's `MoneyValue` runtime helper, which delegates to
 *  the shared `moneyText` (src/generator/_frontend/money-format.ts):
 *  the wire's own digits verbatim — no locale, no fabricated currency,
 *  no rescale.  First positional or `value:` named arg is the value;
 *  `decimals:` (half-away-from-zero digit-string rescale) and
 *  `currency:` (verbatim code prefix) are optional named args. */
// Leaf text & media primitives (Heading, Text, Money, DateDisplay,
// EnumBadge, Anchor, Image, Avatar, Loader, Empty, KeyValueRow) live
// in walker/primitives/text.ts.

/** IdLink(id, of: <Aggregate>, testid?).
 *
 *  Emits a React-Router `<Link>` to the conventional
 *  `/<plural-snake>/{id}` detail-page route, with the truncated id
 *  rendered via the pack's `IdValue` helper as the link text.
 *
 *  Link text — when the target aggregate ships a `display` and the id
 *  is a reference (not the row's own `.id`), the target wraps the
 *  pack's truncated id in a per-cell `RefLabel` child that reads
 *  the record's `display` (the `renderRefLabelWrap` seam).  A
 *  `useXById(id)` straight in the page would be one hook per Table
 *  row — a rules-of-hooks violation — but inside a child component
 *  it is legal, and the query cache dedupes repeated ids.  The
 *  truncated id stays as the loading / error / no-display fallback.
 *
 *  Aggregates are plumbed through to the walker; we use that to
 *  validate `of:` at emit time — an unresolvable aggregate
 *  surfaces as a visible TSX comment rather than a silent
 *  mistakenly-pluralised path. */
// Interactive control primitives (Button, IdLink, QueryView,
// UserComponent) live in walker/primitives/controls.ts.

/** CreateForm(of: <Aggregate>, onSubmit?: <lambda>, testid?).
 *
 *  Walker-side counterpart to the scaffold New-page archetype.
 *  Introspects the aggregate's IR field list and emits one input
 *  per field using the SAME `field-input-*` templates the scaffold
 *  renderer uses (`prepareFormFieldVM` + `renderFormField`), so RHF
 *  integration is preserved at the field level (`register` /
 *  `Controller`, error-path access, testid namespace).
 *
 *  What gets emitted by THIS function:
 *   - The form's `<form onSubmit=…><Stack>{fields}{submit}</Stack>
 *     </form>` JSX block (rendered through `primitive-form-of.hbs`).
 *
 *  What the shell (`renderCustomLayoutPage`) emits on top:
 *   - `useForm` import + declaration with zodResolver wiring
 *   - `useCreate<Agg>` mutation hook
 *   - One `use<Target>List()` hook per `X id` target needing a
 *     select picker
 *   - The submit handler — default scaffold behaviour
 *     (`create.mutateAsync` + notify + navigate) when no explicit
 *     `onSubmit:` was given.
 *
 *  Walker records the FormOfState on `ctx.formOf`; the shell reads
 *  it after the body walk completes. */
// The Form family (CreateForm / WorkflowForm / OperationForm) and the Modal
// that hosts an operation form live in walker/primitives/forms.ts.

// Layout / surface primitives (Stack, Group, Grid, Container, Tabs,
// Toolbar, Card) live in walker/primitives/layout.ts.

// Controlled input primitives (Field, Toggle, NumberField,
// PasswordField) live in walker/primitives/inputs.ts.

/** `<receiver>.<member>` — extracted from `emitExpr`'s `member` arm so the
 *  `Provenanced<T>` carrier hop can recurse on the receiver WITHOUT
 *  re-applying itself (`unwrapProvenanced: false`).  Everything else is the
 *  arm verbatim. */
function emitMemberAccess(
  expr: Extract<ExprIR, { kind: "member" }>,
  ctx: WalkContext,
  unwrapProvenanced: boolean,
): string {
  // A `currentUser.<claim>` access — the receiver is the verified session
  // user (D-AUTH-OIDC).  A target that can resolve the claims (Feliz binds
  // `model.CurrentUser`) owns the WHOLE access via the seam, since the
  // session user may be optionally bound; the JSX targets read the
  // shell-bound `currentUser`, which `usesCurrentUser` makes the shell emit.
  if (
    expr.receiver.kind === "ref" &&
    expr.receiver.refKind === "current-user" &&
    ctx.target.renderCurrentUserAccess
  ) {
    ctx.usesCurrentUser = true;
    return ctx.target.renderCurrentUserAccess(expr.member, expr.memberType);
  }
  // A member read off a PAGED query binding, on a target whose Model does
  // not hold the envelope (Feliz decodes the rows and the page counts into
  // separate fields).  `rows.items` there is a plain list and `rows.total`
  // / `rows.totalPages` live elsewhere entirely, so the target resolves
  // them; returning undefined falls through to the verbatim access.  Every
  // JSX target keeps the envelope and omits the seam.
  if (expr.receiver.kind === "ref" && ctx.target.renderPagedEnvelopeMember) {
    const handle = ctx.pagedListBindings?.get(expr.receiver.name);
    if (handle !== undefined) {
      const resolved = ctx.target.renderPagedEnvelopeMember({
        member: expr.member,
        binding: emitExpr(expr.receiver, ctx),
        handle,
      });
      if (resolved !== undefined) return resolved;
    }
  }
  // Page METADATA read off an AUTO-paged binding (`rows.total`).  The
  // binding was unwrapped to the envelope's row array so the body's
  // `Table { rows: rows }` still iterates records — which puts `total` and
  // its siblings one level too deep (`<hook>.data.items.total`: undefined
  // at runtime, a type error at build).  Re-root them on the envelope.
  // `items` is deliberately NOT re-rooted: on an unwrapped binding `rows`
  // IS the array, so `rows.items` is the author's own mistake, not ours.
  if (
    expr.receiver.kind === "ref" &&
    ctx.pagedEnvelopeBindings &&
    PAGED_META_MEMBERS.has(expr.member)
  ) {
    const envelope = ctx.pagedEnvelopeBindings.get(expr.receiver.name);
    if (envelope !== undefined) return `${envelope}.${expr.member}`;
  }
  if (expr.receiver.kind === "ref" && PAGED_META_MEMBERS.has(expr.member)) {
    const rows = ctx.wholeListBindings?.get(expr.receiver.name);
    if (rows !== undefined) return wholeListFact(expr.member, rows);
  }
  // Plain JS member access: `<recv>.<member>`.  Recursive emit on the
  // receiver — a data read there has already rendered as its access site;
  // this appends `.<member>`.
  const recv = emitExpr(expr.receiver, ctx);
  // A string's `.length` counts code points on every target.
  if (readsStringLength(expr, ctx)) return ctx.target.exprStringLength(recv);
  // A target whose embedded language is not JavaScript spells some members
  // differently (F#'s `.Length`); returning undefined keeps the JS form.
  const spelled = ctx.target.renderMemberRead?.({
    receiver: recv,
    member: expr.member,
    receiverType: expr.receiverType,
    memberType: expr.memberType,
    receiverExpr: expr.receiver,
    ctx,
  });
  const plain = spelled ?? `${recv}.${expr.member}`;
  if (!unwrapProvenanced || !isProvenancedCarrierRead(expr, ctx)) return plain;
  return carrierHop(plain, expr, ctx, PROVENANCE_VALUE_FIELD);
}

/** True when a `.length` read measures a STRING (in code points) — not a
 *  collection's size and not a record field that happens to be named
 *  `length`.  The one decision every frontend renders through
 *  `exprStringLength`, keyed the way the scalar intrinsics are: on the
 *  receiver's type, with the declared field type behind an api read
 *  (`apiReadMemberType`) preferred over the IR's, because a page body's
 *  record chain can carry only the `string` placeholder.
 *
 *  A row-set binding (`QueryView` `data:`) is a collection whatever its IR
 *  type says (`isCollectionReceiver`).  Where neither source can say more
 *  than the placeholder, the read is taken as a string — which is why every
 *  `exprStringLength` spelling also counts a collection's elements. */
function readsStringLength(expr: Extract<ExprIR, { kind: "member" }>, ctx: WalkContext): boolean {
  if (expr.member !== "length") return false;
  if (apiReadMemberType(expr, ctx) !== undefined) return false;
  const t = apiReadMemberType(expr.receiver, ctx) ?? expr.receiverType;
  if (t.kind !== "primitive" || t.name !== "string") return false;
  return !isCollectionReceiver(expr.receiver, t, ctx.rowSetBindings ?? EMPTY_ROW_SET);
}

/** `<carrier>.<hop>` (`value` / `lineage`) off a provenanced field's wire
 *  carrier.  The carrier itself may be `null` (a masked field, for a caller who
 *  fails the mask), so the hop goes through the target's optional-receiver
 *  read when the field reads as optional. */
/** How a target tests an optional `bool`: absent, and present-and-true. */
function optionalBoolTest(ctx: WalkContext, value: string): { absent: string; isTrue: string } {
  return (
    ctx.target.renderOptionalBoolTest?.(value) ?? {
      absent: `${value} == null`,
      isTrue: `${value} === true`,
    }
  );
}

function carrierHop(
  carrier: string,
  field: Extract<ExprIR, { kind: "member" }>,
  ctx: WalkContext,
  hop: string,
): string {
  if (apiReadMemberType(field, ctx)?.kind !== "optional") return `${carrier}.${hop}`;
  const spec = { receiver: carrier, member: hop, memberOptional: hop === PROVENANCE_LINEAGE_FIELD };
  return ctx.target.renderOptionalHop?.(spec) ?? `${carrier}?.${hop}`;
}

/** `<record>.<field>.lineage` for `ProvenanceInfo { of: record, field: "…" }`,
 *  null-safe when the field may be absent (masked).  Every target's disclosure
 *  reads its lineage through this, so none can forget the masked case. */
export function provenanceLineageRead(record: ExprIR, field: string, ctx: WalkContext): string {
  const read = { kind: "member", receiver: record, member: field } as Extract<
    ExprIR,
    { kind: "member" }
  >;
  return carrierHop(`${emitExpr(record, ctx)}.${field}`, read, ctx, PROVENANCE_LINEAGE_FIELD);
}

/** True when `expr` reads a `provenanced` field — i.e. the emitted access
 *  lands on the `{ value, lineage }` WIRE CARRIER, not on the scalar the
 *  field's DECLARED type promises.
 *
 *  Keyed on the field NAME, not on the type: a page body carries unresolved
 *  receiver types (every `receiverType`/`memberType` in a body lowers to the
 *  `string` placeholder — see the `emitExpr` header), so there is nothing else
 *  to key on.  The HEEx expression renderer recognises the same carrier the same way, from
 *  the same set, which is the point: the two edits are exact opposites and must
 *  never disagree about WHICH fields are carriers.
 *
 *  The one name collision the walker can actually resolve is the paged
 *  envelope's `total` / `totalPages` — those are page counts on the envelope,
 *  not an aggregate field that happens to share the name. */
function isProvenancedCarrierRead(
  expr: Extract<ExprIR, { kind: "member" }>,
  ctx: WalkContext,
): boolean {
  if (
    PAGED_META_MEMBERS.has(expr.member) &&
    expr.receiver.kind === "ref" &&
    (ctx.pagedListBindings?.has(expr.receiver.name) === true ||
      ctx.pagedEnvelopeBindings?.has(expr.receiver.name) === true ||
      ctx.wholeListBindings?.has(expr.receiver.name) === true)
  ) {
    return false;
  }
  return provenancedFieldNames(ctx.aggregatesByName).has(expr.member);
}

/** Route a node that is a stdlib COLLECTION OP applied to a collection to the
 *  target's `renderCollectionOp` table, or return undefined.
 *
 *  Undefined means one of three things, and all three are the same outcome:
 *  the node is not a collection-op site, the target has no table, or the table
 *  declines this op.  In every case the op is one
 *  `loom.frontend-collection-op-unsupported` still REFUSES at IR-validate, so
 *  no valid `.ddd` reaches the verbatim fall-through below.  The recognizer is
 *  the one the gate itself uses (`ir/util/collection-op-site.ts`), which is
 *  what makes that guarantee structural rather than a matter of the two
 *  predicates being kept in sync by hand. */
function tryCollectionOp(expr: ExprIR, ctx: WalkContext): string | undefined {
  if (ctx.target.renderCollectionOp === undefined) return undefined;
  const site = collectionOpSite(expr, ctx.rowSetBindings ?? EMPTY_ROW_SET);
  if (site === undefined) return undefined;
  return ctx.target.renderCollectionOp({
    op: site.op,
    // Items joined to a text show nothing for an absent list, as an absent scalar
    // does.  A count or a sum of one has no such reading, so it stays as written.
    recv: site.op === "join" ? emitRows(site.receiver, ctx) : emitExpr(site.receiver, ctx),
    args: site.args.map((a) => emitExpr(a, ctx)),
    receiverType: site.receiverType,
    call: site.call,
  });
}

/** The list `expr` reads, to be shown item by item: one the record may answer
 *  without (masked for this caller) reads as empty. */
export function emitRows(expr: ExprIR, ctx: WalkContext): string {
  const list = emitExpr(expr, ctx);
  if (apiReadMemberType(expr, ctx)?.kind !== "optional") return list;
  return ctx.target.renderMaybeAbsentList?.(list) ?? list;
}

const EMPTY_ROW_SET: ReadonlySet<string> = new Set<string>();

/** An `href:` operand: an explicit api route renders as the URL it names (a link out of the
 *  app), anything else as the expression it is. */
export function emitHref(arg: ExprIR, ctx: WalkContext): string {
  if (arg.kind === "call" && arg.callKind === "page-api-op" && arg.pageApiOp.kind === "route") {
    return renderRouteLink(
      arg,
      (e) => emitExpr(e, ctx),
      (from, name) => nameFrom(ctx, from, name),
    );
  }
  return emitExpr(arg, ctx);
}

/** Render an `ExprIR` as a JS-expression string (NOT JSX).  Used
 *  for the right-hand side of state assignments (`count := count +
 *  1` → `count + 1`) and lambda expression bodies.  State + param
 *  refs render as bare identifiers (they're in scope via
 *  `useState` / `useParams` destructure). */
export function emitExpr(expr: ExprIR, ctx: WalkContext): string {
  const overridden = ctx.target.renderExprOverride?.(expr, ctx);
  if (overridden !== undefined) return overridden;
  const readState = readPartValue(expr, ctx, (e) => emitExpr(e, ctx));
  if (readState !== undefined) return readState;
  // A data read in expression position renders as its access site.
  const access = detectDataAccess(expr, ctx);
  if (access) {
    return renderAccessSite(
      access,
      bindAccess(access, ctx, (e) => emitExpr(e, ctx)),
      ctx,
    );
  }
  switch (expr.kind) {
    case "literal":
      return ctx.target.exprLiteral(expr.lit, expr.value);
    case "ref":
      // Lambda-bound param refs resolve to their
      // emitted JS name (e.g. `o → "row"` for column accessors).
      {
        const jsName = ctx.lambdaParams.get(expr.name);
        if (jsName) return jsName;
      }
      // `<Store>.<field>` read (Stage 5) — record the use so the shell hoists
      // the selector binding, and reference the bare field local in the body.
      // A frontend that hasn't wired stores (no `renderStoreFieldRead`) fails
      // LOUDLY here rather than emitting an unresolved name (Vue/Svelte/Angular
      // are fan-out follow-ups; the IR validator already gates LiveView).
      if (expr.refKind === "store-field" && expr.storeName) {
        if (!ctx.target.renderStoreFieldRead) {
          throw new Error(
            `store: ${ctx.target.framework} not yet implemented (\`${expr.storeName}.${expr.name}\` read)`,
          );
        }
        if (ctx.inAction && ctx.stateNow && ctx.target.renderStoreFieldNow) {
          recordStoreUse(ctx, expr.storeName, STORE_NOW);
          return ctx.target.renderStoreFieldNow({ storeName: expr.storeName, field: expr.name });
        }
        recordStoreUse(ctx, expr.storeName, expr.name);
        return storeFieldReadUseSite(ctx, expr.storeName, expr.name);
      }
      // An `enum-value` ref is never a state read, even when a state cell shares
      // the member's name (`state { new: … }` + `k := Kind.new`): lowering has
      // already resolved the qualified member, and `state.new` would silently
      // read the wrong value.
      if (ctx.stateNames.has(expr.name) && expr.refKind !== "enum-value") {
        ctx.usesState = true;
        // Delegated to tsxTarget.renderStateRead — expression
        // position (no JSX braces) for handler context.
        const stateRef = {
          field: { name: expr.name, type: { kind: "primitive" as const, name: "string" as const } },
          name: expr.name,
        };
        if (ctx.inAction && ctx.stateNow?.cells.has(expr.name) && ctx.target.renderStateNow)
          return ctx.target.renderStateNow(expr.name);
        return ctx.target.renderStateRead(stateRef, "handler");
      }
      // A `derived` binding — read like a state field (handler position),
      // no `usesState` (hoisted as a computed, not `useState`).
      if (ctx.derivedNames.has(expr.name)) {
        const now = ctx.inAction ? ctx.stateNow?.derived.get(expr.name) : undefined;
        if (now) return `(${emitExpr(now, ctx)})`;
        return renderDerived(ctx, expr.name, "handler");
      }
      if (ctx.paramNames.has(expr.name)) {
        ctx.usedParams.add(expr.name);
        return targetIdent(ctx, expr.name);
      }
      // Refs to shell-emitted locals (e.g. `create`
      // inside a `CreateForm(of:, onSubmit: v => create.mutateAsync(v))`
      // lambda) resolve as themselves.
      if (ctx.shellLocals.has(expr.name)) return targetIdent(ctx, expr.name);
      // Refs to `let` bindings are in scope as JS
      // const declarations earlier in the same lambda body.  The IR
      // already tags these with `refKind: "let"`; emit the bare
      // name so the generated code references the local.
      if (expr.refKind === "let") return targetIdent(ctx, expr.name);
      // A bare enum-member reference (`o.vis == Public`).  A frontend never
      // sees the enum as a type: it rides the wire as the member's bare NAME
      // string (`z.enum(["Public", …])` in _frontend/zod-schemas.ts, `String`
      // in flutter/dart-types.ts, `string` in feliz/wire.ts `wireFieldType`),
      // which is why the two other frontend renderers of this ref — the ui
      // gate (`_frontend/gate-expr.ts`) and the seed defaults
      // (`_frontend/default-seed.ts`) — both emit `JSON.stringify(e.name)`.
      // Rendered through the literal seam so each embedded language spells the
      // string its own way (JS/F# `"Public"`, Dart `'Public'`) — no new seam.
      // Last, after the name-scoped lookups above, so a state / param / shell
      // local of the same name still wins (lowering already shadows it too).
      if (expr.refKind === "enum-value") return ctx.target.exprLiteral("string", expr.name);
      // The session user itself, as in `currentUser != null`.
      if (expr.refKind === "current-user") {
        const live = ctx.target as typeof ctx.target & Partial<LiveWalkerSeams>;
        if (live.renderCurrentUser) {
          ctx.usesCurrentUser = true;
          return live.renderCurrentUser();
        }
      }
      return `/* unresolved: ${expr.name} */ undefined`;
    case "binary": {
      const left = emitExpr(expr.left, ctx);
      const right = emitExpr(expr.right, ctx);
      // Value-object `==` / `!=` first: a value object compares by its fields,
      // and the host operator on the page-side representation compares
      // references on most targets.  Only VO-typed comparisons reach the seam;
      // a target that omits it, and every scalar `==`, render as before.
      // A list `==` (ruling 456) is the same structural question: element by
      // element, each element by its own value.
      if (isValueObjectEquality(expr) || listEqualityPlan(expr) !== undefined) {
        const valueEq = ctx.target.exprValueEquality?.(left, right, expr);
        if (valueEq !== undefined && valueEq !== null) return valueEq;
      }
      if (isNullTest(expr)) {
        const test = ctx.target.exprNullTest?.(left, right, expr, ctx);
        if (test !== undefined && test !== null) return test;
      }
      // Datetime-involving `+`/`-` next: `until + days(7)` is a method call on
      // a target whose datetime is not numeric-ish (`.Add` on F#, `.add` on
      // Dart), and a plain operator everywhere else.  The seam returns null —
      // and a target that omits it stays byte-identical — for every pair it has
      // no special form for.
      if (expr.op === "+" || expr.op === "-") {
        const temporal = ctx.target.exprTemporalBinary?.(left, right, expr);
        if (temporal !== undefined && temporal !== null) return temporal;
      }
      // Money first, for EVERY operator (not just `+`/`-`): on a target whose
      // money is not a numeric type, the comparisons are as wrong as the
      // arithmetic — a string `<` orders '10' before '9'.  Same null-means-
      // fall-through contract, so a target that omits the seam is byte-identical.
      {
        const money = ctx.target.exprMoneyBinary?.(left, right, expr);
        if (money !== undefined && money !== null) return money;
      }
      // Then numeric operand adaptation: integer division widened to `decimal`
      // (`5 / 2` is `2.5` in Loom's type system) and mixed-width operands
      // (`int + long`, `int * decimal` — Loom widens implicitly, F# does not).
      // JS and Dart get both from their host numeric tower, so they omit the
      // seam and stay byte-identical.
      //
      // Money is consulted BEFORE this one because it is the narrower claim: a
      // money operand is numeric too, so a target defining both would want its
      // money form to win.  No target defines both today (Flutter omits the
      // numeric seam, Feliz omits the money one — its money IS an F# decimal),
      // so the order is not observable yet; it is fixed here so that it cannot
      // be decided by accident later.
      const numeric = ctx.target.exprNumericBinary?.(left, right, expr);
      if (numeric !== undefined && numeric !== null) return numeric;
      // Operator-spelling + strict-equality mapping lives in the target's leaf
      // (JS `===`/`!==`; F# `=`/`<>`).
      return ctx.target.exprBinary(left, right, expr.op);
    }
    case "ternary": {
      // Conditional value in expression position (e.g. a `bool` cell's
      // `onCall ? "Yes" : "No"`).  Distinct from the markup-child `ternary`
      // arm in `walk`, which renders JSX-element branches.
      const cond = emitExpr(expr.cond, ctx);
      const then = emitExpr(expr.then, ctx);
      const otherwise = emitExpr(expr.otherwise, ctx);
      // A condition read off a record field that may be absent (an optional or
      // masked `bool`) is three-way: absent renders the em dash rather than
      // the false branch, which would state a value the caller cannot see.
      if (expr.cond.kind === "member" && apiReadMemberType(expr.cond, ctx)?.kind === "optional") {
        const test = optionalBoolTest(ctx, cond);
        const dash = emitExpr({ kind: "literal", lit: "string", value: "—" } as ExprIR, ctx);
        return ctx.target.exprTernary(
          test.absent,
          dash,
          ctx.target.exprTernary(test.isTrue, then, otherwise),
        );
      }
      return ctx.target.exprTernary(cond, then, otherwise);
    }
    case "coalesce":
      return ctx.target.exprCoalesce(emitExpr(expr.left, ctx), emitExpr(expr.fallback, ctx));
    case "match": {
      // `match` in EXPRESSION position — a VALUE, not markup: a Text /
      // Heading / Button label, a `Field error:`, the RHS of `state := …`, an
      // operand of a string concat.  The markup-child arm in `walk` renders
      // element branches through `renderMatchChild`; there is no such seam
      // here because there needs to be none — folding right into nested
      // `exprTernary`s reuses the seam every target already implements in its
      // own language (JSX ternary, F# if/then/else, Dart conditional), so this
      // lands on all six frontends at once.  Without the arm the whole
      // expression came out as `/* unsupported expr: match */ undefined`.
      //
      // With no `else`, the LAST arm becomes the tail instead of inventing a
      // null literal the target may not spell — a `match` used as a value is
      // expected to cover its domain, and the same right-fold is what the
      // backend renderers do for an exhaustive variant match.
      const arms = expr.arms;
      const otherwise = expr.otherwise ? emitExpr(expr.otherwise, ctx) : undefined;
      // A match with neither arms nor an `else` is not reachable from the
      // grammar; keep the switch total by falling back to the same marker the
      // default arm uses rather than minting a per-language null seam for it.
      if (arms.length === 0) return otherwise ?? `/* empty match */ undefined`;
      const rest = otherwise === undefined ? arms.slice(0, -1) : arms;
      let out = otherwise ?? emitExpr(arms[arms.length - 1]!.value, ctx);
      for (let i = rest.length - 1; i >= 0; i--) {
        out = ctx.target.exprTernary(
          emitExpr(rest[i]!.cond, ctx),
          emitExpr(rest[i]!.value, ctx),
          out,
        );
      }
      return out;
    }
    case "list":
      // List literal (`["EU", "US"]`) — e.g. a SelectField's `options:`.
      return ctx.target.exprList(expr.elements.map((it) => emitExpr(it, ctx)));
    case "convert":
      // Implicit-string-concat in page bodies (`"Active: " + count`) injects a
      // `convert` IR node around the non-string operand; the leaf emits the
      // per-language cast (`String(x)` on JS, `string x` on F#).
      return ctx.target.exprConvert(
        emitExpr(expr.value, ctx),
        expr.target,
        expr.from,
        expr.optional,
      );
    case "paren":
      // Explicit grouping — `(a + b) * c`.  Every walker target embeds a
      // language that groups with round brackets (JS, F#, Dart), so this needs
      // no seam; HEEx renders every expression itself and never reaches here.
      //
      // This arm was MISSING, which made `paren` fall to the `default:` below
      // and emit `/* unsupported expr: paren */ undefined` — so `(a + b) * c`
      // became `undefined * c`, i.e. NaN.  Silent wrongness in the most basic
      // expression construct there is, on every frontend, and invisible
      // because no `.ddd` in the repo had a parenthesised page expression.
      return `(${emitExpr(expr.inner, ctx)})`;
    case "unary":
      return ctx.target.exprUnary(expr.op, emitExpr(expr.operand, ctx));
    case "call": {
      // Bare function call as a JS expression.  An extern frontend
      // function (`function f(…): T extern from "…"`) registers its
      // use so the shell imports the conformance shim; any other
      // callee is emitted verbatim — the generated code expects the
      // user to import / declare `<name>` somewhere in their app
      // shell.  Powers patterns like `let n = inc(count)` and the
      // statement form `Button("…", onClick: e => { saveOrder() })`.
      // `<Store>.<action>(args)` call (Stage 5) — record the use (so the
      // shell binds the action via the store hook) and emit the bound-local
      // call.  `name` mirrors `storeAction.action`.
      if (expr.callKind === "store-action" && expr.storeAction) {
        if (!ctx.target.renderStoreActionCall) {
          throw new Error(
            `store: ${ctx.target.framework} not yet implemented ` +
              `(\`${expr.storeAction.store}.${expr.storeAction.action}()\` call)`,
          );
        }
        recordStoreAction(
          ctx,
          expr.storeAction.store,
          expr.storeAction.action,
          expr.storeAction.awaits,
        );
        const callArgs = expr.args.map((a) => emitArgument(a, ctx)).join(", ");
        // The use-site call form is per-frontend: React references the
        // shell-bound local (`clear(args)`); Angular calls the injected store
        // member (`this.cart.clear(args)`).  The seam owns the divergence.
        // `local` is the collision-resolved bound-local name the JS shells use.
        return ctx.target.renderStoreActionCall(
          {
            storeName: expr.storeAction.store,
            action: expr.storeAction.action,
            local: storeActionLocalUseSite(ctx, expr.storeAction.store, expr.storeAction.action),
          },
          callArgs,
        );
      }
      // A VALUE-OBJECT construction (`Money(9.99, "USD")`).  Lowering gives it
      // `callKind: "free"`, indistinguishable here from an extern function or
      // a typo'd component name.  Emitting a bare `Money(9.99, "USD")` call
      // would be TS2304 — no such JS binding exists, since a VO has no emitted
      // constructor on the client.
      //
      // On the wire a value object IS a plain record, so the correct frontend
      // rendering is the wire-shaped object literal — the same shape the API
      // client sends and receives.  Positional args bind to the VO's declared
      // field order; named args bind by name.
      const vo = declaredValueObject(expr.name, ctx);
      if (vo) {
        // DECLARED fields, not the canonical wire shape: positional arguments
        // bind to the constructor's parameter order, and a value object's
        // `derived` members — which the wire shape appends — are computed, not
        // constructible, so they can never receive a positional argument.
        const fieldNames = vo.fields.map((f) => f.name);
        let positional = 0;
        const fields = expr.args.map((a, i) => ({
          name: expr.argNames?.[i] ?? fieldNames[positional++] ?? `arg${i}`,
          value: emitExpr(a, ctx),
        }));
        // Parenthesised: the literal is frequently the receiver of a member
        // read (`Money(…).currency`), and a bare `{ … }.currency` is at best
        // fragile to parse (a leading `{` is a block in statement position) and
        // at worst ambiguous inside a JSX interpolation.
        return `(${ctx.target.exprObject(fields)})`;
      }
      const callee = importedCallee(ctx, expr.name) ?? expr.name;
      const args = expr.args.map((a) => emitArgument(a, ctx)).join(", ");
      return `${callee}(${args})`;
    }
    case "member": {
      // A stdlib COLLECTION OP in its property spelling (`rows.count`,
      // `xs.distinct`).  Routed before every other member arm because the
      // fall-through at the bottom emits `<recv>.<member>` VERBATIM — which for
      // a Loom-spelled op is `TS2339` on the JSX targets, not-F# on Feliz and
      // not-Dart on Flutter, i.e. exactly the failure
      // `loom.frontend-collection-op-unsupported` exists to refuse.  A target
      // with no table (or one declining this op) falls through to the gate,
      // which still refuses it — never to the verbatim emit.
      {
        const rendered = tryCollectionOp(expr, ctx);
        if (rendered !== undefined) return rendered;
      }
      // --- `Provenanced<T>` carrier hop (M-T6.12) ------------------------
      //
      // A `provenanced` field ships as `{ value, lineage }` on the wire
      // (`responseWireFor`), while its DECLARED type stays the scalar.  The
      // scaffold macro spells the `.value` hop itself; a HAND-WRITTEN body
      // must not have to, or `Text { o.total }` puts the whole carrier object
      // into a text slot — a TS2322 on the JSX frontends and a stringified
      // record on Feliz/Flutter, with no diagnostic anywhere.  So the walker
      // appends the hop, keyed off the SAME provenanced-field set the HEEx
      // engine uses to DROP it (`provenancedFieldNames`).
      //
      // The author may also write the hop explicitly (`o.total.value`, or
      // `.lineage`).  That reaches this arm as the PARENT of the carrier read,
      // so the carrier receiver is emitted with the auto-hop suppressed —
      // otherwise the two spellings would diverge as `.value` vs `.value.value`.
      if (
        (expr.member === PROVENANCE_VALUE_FIELD || expr.member === PROVENANCE_LINEAGE_FIELD) &&
        expr.receiver.kind === "member" &&
        isProvenancedCarrierRead(expr.receiver, ctx)
      ) {
        return carrierHop(
          emitMemberAccess(expr.receiver, ctx, false),
          expr.receiver,
          ctx,
          expr.member,
        );
      }
      return emitMemberAccess(expr, ctx, true);
    }
    case "lambda": {
      // Lambda in EXPRESSION position — the callback of a higher-order
      // collection op (`orders.filter(o => o.active)`, `.map(o => o.name)`,
      // `.sortBy(o => o.placedAt)`).  This is the one place a lambda node
      // reaches `emitExpr` directly: builder primitives that take a lambda
      // (`For`, `Table` column accessors, `onSubmit`) destructure `.body` /
      // `.block` themselves and never pass the lambda node here, so this arm
      // fires only for the inline-collection-op case.
      //
      // The param binds to its own JS name (the JS frontends spell the
      // binding identically); refs to it inside the body resolve through
      // `lambdaParams`.  Flags the body writes (state reads, used params,
      // …) propagate back to the parent sink.
      // The binder is spelled through `escapeIdent` (Dart `default_`, F#
      // ``member``) — the same spelling every body ref resolves to.
      const param = targetIdent(ctx, expr.param);
      const childCtx: WalkContext = {
        ...ctx,
        lambdaParams: extendLambdaParams(ctx, expr.param, param),
      };
      const rendered = expr.body
        ? emitExpr(expr.body, childCtx)
        : `{ ${(expr.block ?? []).map((s) => emitStmt(s, childCtx)).join(" ")} }`;
      propagateChildFlags(ctx, childCtx);
      // The JS arrow is the DEFAULT, not the only spelling.  Feliz's embedded
      // language is F# (`fun p -> body`); emitting the arrow into an `.fs`
      // file is what forced `map`'s Feliz carve-out in the gate
      // (`MAP_UNRENDERED_FRAMEWORK`) — a valid `.map(λ)` shipped unbuildable
      // output on that one target.  Dart's arrow is spelled like JS's, so
      // Flutter keeps the default.
      return ctx.target.exprLambda?.(param, rendered) ?? `(${param}) => ${rendered}`;
    }
    case "object":
      // Object literal: `{ name: name, age: 30 }` — the leaf owns the
      // per-language spelling (JS `{ n: v }`, F# record).  Field values recurse
      // through emitExpr (so refs/state/binary ops compose).
      return ctx.target.exprObject(
        expr.fields.map((f) => ({ name: f.name, value: emitExpr(f.value, ctx) })),
      );
    case "method-call": {
      // A stdlib COLLECTION OP in its call spelling (`rows.where(λ)`).  Same
      // reasoning as the `member` arm above — routed before the api-hook
      // detector because a collection op's receiver is a value, never a hook.
      {
        const rendered = tryCollectionOp(expr, ctx);
        if (rendered !== undefined) return rendered;
      }
      // A method invoked on a data read (`Sales.Customer.create.mutate(…)`)
      // invokes it on the read's binding.
      const recvAccess = detectDataAccess(expr.receiver, ctx);
      if (recvAccess) {
        const recvBinding = bindAccess(recvAccess, ctx, (e) => emitExpr(e, ctx), {
          shapeFindArgs: false,
        });
        const args = expr.args.map((a) => emitExpr(a, ctx)).join(", ");
        return renderBoundMethodCall(recvBinding, expr.member, args);
      }
      // Method calls on plain JS receivers (e.g. a
      // local `create` mutation hook inside a `CreateForm(of:)` page's
      // onSubmit lambda).  Emit the plain `recv.member(args)`
      // form when the receiver resolves cleanly (param / state /
      // lambda param / shell local).  A receiver that emits as the
      // `/* unresolved: X */ undefined` sentinel gives up instead —
      // emitting `undefined.<method>(...)` would be runtime-broken code.
      //
      // Unreachable on valid `.ddd` through TWO phase-⑦ gates, not one.
      // `loom.method-call-unresolved-receiver` (`ui-action-body-checks.ts` F2)
      // rejects a receiver that names nothing — proven by
      // `test/generator/_walker/unresolved-receiver-give-up.test.ts`, which
      // drives every body position that reaches this arm.  But F2 accepts any
      // aggregate declared ANYWHERE in the model, while this walker only binds
      // the aggregates of the frontend's `targets:` backend: a
      // `pages(of: [AApi, BApi])` whose target serves only A used to land
      // here with 0 validate errors (eval-closure item #18).
      // `loom.ui-aggregate-unserved` (`ui-backend-binding-checks.ts`) closes
      // that second route (`test/ir/ui-aggregate-unserved.test.ts`).  So this
      // arm is defence-in-depth for an UNVALIDATED IR (the api
      // toolkit and the playground can both hand the generator one), and it
      // says so by naming the gate rather than leaving a bare `TODO` with
      // nothing to look up.  It stays a give-up rather than a throw for the
      // same reason the walker's other backstops do (the drain's branch (b)):
      // a codegen crash on an unvalidated model is strictly worse than a coded
      // comment.  Expression position, so the sentinel text is wrapped in the
      // target's own comment syntax rather than markup — hence `giveUpText`.
      const recv = emitExpr(expr.receiver, ctx);
      const argsList = expr.args.map((a) => emitExpr(a, ctx));
      const argsRendered = argsList.join(", ");
      if (recv.includes("/* unresolved:")) {
        const receiverDesc = describeReceiver(expr.receiver);
        const text = giveUpText(
          "loom.method-call-unresolved-receiver",
          `method-call ${receiverDesc}.${expr.member}(${argsRendered}): receiver did not resolve`,
        );
        return `/* ${text} */ undefined`;
      }
      // A SCALAR INTRINSIC (`src/util/intrinsics.ts`) — Loom's spelling is its
      // own and must be translated, exactly as every backend translates it
      // through a snippet table.  Without this the fallthrough below emitted
      // the Loom spelling verbatim: a compile error where the host language
      // spells the op differently (`toUpper` → `toUpperCase`), and SILENTLY
      // WRONG where it spells it the same but means something else
      // (`replace` = first-only vs Loom's replace-all; `substring` = start+end
      // vs Loom's start+length).  A target with no table declines and keeps
      // the verbatim behaviour.
      const intrinsic = ctx.target.renderIntrinsic?.(
        expr.receiverType,
        expr.member,
        recv,
        argsList,
      );
      if (intrinsic !== undefined) return intrinsic;
      return `${recv}.${expr.member}(${argsRendered})`;
    }
    case "id": {
      // The magic route `id` (`{ kind: "id" }`) — e.g. `Order.byId(id)` on a
      // `/orders/:id` detail page.  Each frontend binds a local `id` from the
      // route param in its page-shell; the seam returns the in-scope accessor.
      ctx.usesRouteId = true;
      const routeId = ctx.target.renderRouteId?.();
      if (routeId === undefined) {
        // Was a `/* unsupported expr: id */ undefined` placeholder, which made
        // a detail page silently request the empty id.  A target that hosts
        // routed pages must bind the route param.
        throw new Error(
          `walker: frontend '${ctx.target.framework}' has no renderRouteId seam, but a page body ` +
            "reads the route `id`.  Bind the route param in the page shell.",
        );
      }
      return routeId;
    }
    case "modelText":
      // `label(…)` / `plural(…)` — the identity-keyed translation call, or the
      // English default when the UI has no translation runtime.
      return localizedModelTextNode(ctx, expr);
    case "i18nFormat":
      // Transparent i18n wrapper (M-T1.11).  When a body opts into i18n the
      // format is spliced into the ICU message by `icuFromConcat`/`localizedRaw`
      // and this node never reaches here (the extractor peels it); on the raw
      // path (no i18n, or a non-user-visible slot) it is inert — emit the
      // wrapped operand so a formatted hole is byte-identical to a format-less
      // one, the format dropped.
      return emitExpr(expr.inner, ctx);
    case "duration": {
      // `5 days` — the same fixed-width millisecond SPAN every backend uses
      // (`src/util/temporal.ts`'s `DURATION_UNIT_MS`), so a duration means the
      // same length of time on both sides of the wire.  Its REPRESENTATION is
      // per-target, though: the JS frontends spell it as the TypeScript
      // backend does — a bare millisecond number, the fallback below — while a
      // target whose datetime is `System.DateTime` / Dart `DateTime` needs its
      // own duration type, which it supplies through `exprDuration`.
      const amount = emitExpr(expr.amount, ctx);
      return (
        ctx.target.exprDuration?.(expr.unit, amount) ??
        `((${amount}) * ${DURATION_UNIT_MS[expr.unit]})`
      );
    }
    case "new":
      // Part construction (`new Shipment { … }`).  A part is a plain record on
      // the wire exactly as a value object is, so this renders the wire-shaped
      // object literal — the same treatment the `call` arm gives a VO
      // construction, whose lowering just happens to produce a `call` instead.
      return `(${ctx.target.exprObject(
        expr.fields.map((f) => ({ name: f.name, value: emitExpr(f.value, ctx) })),
      )})`;
    case "action-ref": {
      // `x => ship(x.id)`: a lambda's body calls the action.  A handler slot
      // binds a call with arguments itself, so one here is always a lambda's.
      if (expr.callArgs && !expr.storeName) {
        ctx.usedActions?.add(expr.actionName);
        const args = expr.callArgs.map((a) => emitArgument(a, ctx)).join(", ");
        return `${targetIdent(ctx, expr.actionName)}(${args})`;
      }
      // A bare handler reference in VALUE position (`onClick: myAction`).  The
      // primitives that take a handler slot resolve this themselves; reaching
      // here means it is being used as a value, so emit the bound local — the
      // shell hoists one named function per action.
      if (expr.storeName && ctx.target.renderStoreActionCall) {
        recordStoreUse(ctx, expr.storeName, expr.actionName);
        return storeActionLocalUseSite(ctx, expr.storeName, expr.actionName);
      }
      // Passed on as a value (`Panel { onDone: go }`), so the shell must
      // declare it like one a control binds.
      ctx.usedActions?.add(expr.actionName);
      // The shell binds the handler under the target's identifier spelling
      // (Dart `class_`, F# ``member``) — the same one a call site gets.
      return targetIdent(ctx, expr.actionName);
    }
    case "this":
      // No aggregate instance is in scope on a frontend: a page/component body
      // binds its data through params, state, and api reads.  A `this` here
      // means a backend-shaped expression reached a page body — an authoring
      // error the walker cannot paper over.
      throw new Error(
        "walker: `this` has no meaning in a page/component body — there is no aggregate " +
          "instance in scope on a frontend.  Bind the record through a param, `state`, or a " +
          "QueryView `data:` lambda.",
      );
    case "authz-filter":
      // A policy sentinel the READ path plants for the backends to expand into
      // a row predicate.  It has no client-side meaning (and rendering one
      // would leak the policy shape to the browser); the frontend evaluates
      // gates through the closed `_frontend/gate-expr.ts` instead.
      throw new Error(
        `walker: authorization filter for '${expr.aggregate}' reached a page/component body. ` +
          "Record-level policy is enforced server-side; a UI gate belongs in `requires`.",
      );
    case "exists":
      // A query predicate (`loom.exists-outside-query` keeps it out of every
      // page / component body) — the backends compile it into SQL.
      throw new Error(
        `walker: 'exists ${expr.aggregate} …' reached a page/component body; it is a ` +
          "query predicate — read the rows through a criterion on the server.",
      );
    default: {
      // EXHAUSTIVENESS — the frontend twin of `_expr/target.ts`'s `never`
      // check.  Every `ExprIR.kind` must have an arm above; a new kind is a
      // COMPILE ERROR here, on every frontend at once, instead of silently
      // degrading to a `/* unsupported expr: … */ undefined` placeholder that
      // makes the generated project blank or NaN at that spot.
      //
      // Such a placeholder is how `paren` would emit `undefined * c`
      // unnoticed.  A kind that genuinely cannot render on a frontend gets an
      // explicit arm that throws (or a `loom.*` validator gate), never a
      // comment.
      const never: never = expr;
      throw new Error(
        `walker: no emitExpr arm for ExprIR kind '${(never as ExprIR).kind}'. ` +
          `Add one — a frontend that cannot render this kind must throw or be gated at ` +
          `IR-validate, not emit a placeholder.`,
      );
    }
  }
}

/** The declared value object a free-call name refers to, or undefined.
 *
 *  Lowering cannot distinguish `Money(9.99, "USD")` (a VO construction) from
 *  `MyWidget(…)` (a component) or `fee(…)` (an extern function) — all three
 *  land as `callKind: "free"` — so the walker resolves it here against the
 *  contexts the walk's model reaches, the first declaring one winning. */
function declaredValueObject(
  name: string,
  ctx: WalkContext,
): { fields: ReadonlyArray<{ name: string }> } | undefined {
  for (const home of ctx.model.homes) {
    const vo = home.valueObjects.find((v) => v.name === name);
    if (vo) return vo;
  }
  return undefined;
}

/** Render a `StmtIR` as a TS statement string (with a trailing
 *  semicolon).  Supports the subset that matters for click handlers:
 *  state mutation (`:=`, `+=`, `-=`), let-binding, and bare expression
 *  statements.  emit / call statements fall through to a comment —
 *  the frontend doesn't run domain logic. */
export function emitStmt(stmt: StmtIR, ctx: WalkContext): string {
  return withinAction(ctx, true, () => stmtText(stmt, ctx));
}

function stmtText(stmt: StmtIR, ctx: WalkContext): string {
  switch (stmt.kind) {
    case "assign": {
      const seg = stmt.target.segments;
      if (ctx.stateNames.has(seg[0]!)) {
        return stateWrite(seg, emitExpr(stmt.value, ctx), ctx);
      }
      return unsupportedPageStmt(
        `assignment to '${seg.join(".")}'`,
        "the React backend only mutates page-state fields (declare the root in `state { … }`)",
      );
    }
    case "add":
    case "remove": {
      // `count += 1` / `count -= 1` lower to
      // `kind: "add"` / `kind: "remove"` in the IR (the same
      // kinds collection-mutations use; for scalar state fields
      // they're compound additions/subtractions).  Walker emits
      // `setCount(count + 1)` — for a nested target the current value
      // reads as the plain member chain (the state root is in scope).
      const seg = stmt.target.segments;
      if (ctx.stateNames.has(seg[0]!)) {
        // Current-value read for the compound assignment.  The ROOT
        // segment always goes through the target's state-read seam
        // (position-aware — Angular reads a signal via a call `count()`,
        // HEEx/Vue diverge in handler position); a nested target then
        // appends the member tail onto the seam's root read.  Emitting
        // the plain `order.shipping.count` chain for a nested Angular
        // target referenced the signal OBJECT instead of its value —
        // it must be `order().shipping.count` (audit finding B22).
        // React/Vue/Svelte reads are the bare name, so the tail-append
        // is byte-identical there.
        const root = seg[0]!;
        const stateRef = {
          field: { name: root, type: { kind: "primitive" as const, name: "string" as const } },
          name: root,
        };
        const rootRead = stateRootNow(root, ctx) ?? ctx.target.renderStateRead(stateRef, "handler");
        const read = seg.length === 1 ? rootRead : [rootRead, ...seg.slice(1)].join(".");
        const rhs = emitExpr(stmt.value, ctx);
        // Collection target → append / remove-by-value (immutable; the
        // JS frontends share this and the per-target state-write seam
        // wraps it).  Scalar target → arithmetic compound assignment.
        // `__v` avoids colliding with the handler's event-lambda param.
        const value = stmt.collection
          ? stmt.kind === "add"
            ? `[...${read}, ${rhs}]`
            : `${read}.filter((__v) => __v !== ${rhs})`
          : ctx.stateNow && isMoney(stmt.elementType)
            ? `Decimal.${stmt.kind === "add" ? "add" : "sub"}(${read}, ${rhs})`
            : `${read} ${stmt.kind === "add" ? "+" : "-"} ${rhs}`;
        return stateWrite(seg, value, ctx, true);
      }
      return unsupportedPageStmt(
        `'${stmt.kind === "add" ? "+=" : "-="}' on '${seg.join(".")}'`,
        "the React backend only mutates page-state fields (declare the root in `state { … }`)",
      );
    }
    case "let":
      return `const ${stmt.name} = ${emitExpr(stmt.expr, ctx)};`;
    case "expression":
      return `${emitExpr(stmt.expr, ctx)};`;
    case "call": {
      // Bare function-call statement (the
      // statement-grammar `name(args)` form).  Walker emits as a
      // plain `name(args);` line; the generated code expects the
      // user to import / declare `<name>` somewhere in their app
      // shell.
      //
      // `target: "action"` — a call to a SIBLING page/component action.  The
      // callee's handler is a `const <name> = (…) => { … }` arrow emitted by
      // `renderActionHandlers`, but ONLY when it's in `usedActions`.  A body
      // call must therefore mark its target used so the callee's handler is
      // emitted alongside the caller's (Proposal A Stage 1).
      if (stmt.target === "action") ctx.usedActions?.add(stmt.name);
      // `target: "store-action"` — a `<Store>.<action>()` call (Stage 5).
      // Record the use so the shell binds the action via the store hook, then
      // emit the bound-local call `<action>(args);`.
      if (stmt.target === "store-action" && stmt.store) {
        if (!ctx.target.renderStoreActionCall) {
          throw new Error(
            `store: ${ctx.target.framework} not yet implemented (\`${stmt.store}.${stmt.name}()\` call)`,
          );
        }
        if (!ctx.storeCallNow) recordStoreAction(ctx, stmt.store, stmt.name, stmt.awaits);
        const callArgs = stmt.args.map((a) => emitArgument(a, ctx)).join(", ");
        if (ctx.storeCallNow) {
          if (stmt.store !== ctx.storeCallNow.own) recordStoreUse(ctx, stmt.store, STORE_NOW);
          return `${ctx.storeCallNow.render(stmt.store, stmt.name)}(${callArgs});`;
        }
        // Use-site call form is per-frontend (see the expr-position twin
        // above): React → bound local `clear(args)`; Angular → injected member
        // `this.cart.clear(args)`.
        return `${ctx.target.renderStoreActionCall({ storeName: stmt.store, action: stmt.name, local: storeActionLocalUseSite(ctx, stmt.store, stmt.name) }, callArgs)};`;
      }
      const imported = stmt.target === "action" ? undefined : importedCallee(ctx, stmt.name);
      // `navigate(<Page>)` — the DOCUMENTED home for navigation (docs/actions.md
      // §navigate; the lambda form is refused by `loom.effect-in-lambda`), and
      // the one shape with no arm here: it fell through to the generic call line
      // below, emitting `navigate(/* unresolved: Other */ undefined)` against a
      // `navigate` the shell never bound.  Routed through the SAME resolver the
      // `then:` path uses, so both spellings agree by construction.
      //
      // Narrowed to `private-operation` — the target `navigate` lowers to when
      // it resolves to nothing — and skipped for a DECLARED extern ui
      // `function navigate(...)`, which lowers to the same target but has a
      // real binding: hijacking it emitted `navigate("/")` alongside BOTH an
      // `import { navigate }` and a `const navigate = useNavigate()`, i.e. a
      // redeclaration.  A sibling `action` / store action is already excluded
      // by its own arm above.  (Feliz gets the same ordering for free from arm
      // position in `update-emit.ts`.)
      if (stmt.target === "private-operation" && !ctx.externFunctions?.has(stmt.name)) {
        const nav = tryRenderNavigateCall(stmt.name, stmt.args, ctx);
        if (nav !== undefined) return `${nav};`;
      }
      const args = stmt.args.map((a) => emitArgument(a, ctx)).join(", ");
      // The callee is a MODEL name (a sibling `action`, an extern ui function),
      // so it takes the target's identifier spelling — the same one the binding
      // site gets from `renderNamedHandler` (F-022).
      return `${imported ?? targetIdent(ctx, stmt.name)}(${args});`;
    }
    case "variant-match":
      return emitVariantMatch(stmt, ctx);
    // The BACKEND-body statement forms.  Refused in a page event handler —
    // enumerated instead of swept into a bare `default` so a NEW `StmtIR` kind
    // is a compile error here (the `never` below), on every frontend at once,
    // and has to be classified rather than silently inheriting the refusal.
    case "precondition":
    case "requires":
    case "return":
    case "emit":
    case "append":
    case "for-each":
    case "if":
      return unsupportedPageStmt(
        `statement '${stmt.kind}'`,
        "it has no meaning in a React page event handler",
      );
    default: {
      const _exhaustive: never = stmt;
      return _exhaustive;
    }
  }
}

/** Emit a `variant-match` StmtIR (async-actions-and-effects.md Stage 2) — the
 *  `match await <op>() { Variant b => … }` effect form in a frontend action
 *  body.  walker-core does the FRAMEWORK-NEUTRAL work here — detect the awaited
 *  subject's remote mutation (register its hook for hoisting; the op needs the
 *  route `id`, its args become the request payload), classify the error variant
 *  from the owning context's `error` payloads, and pre-render every arm body —
 *  then delegates the framework-shaped skeleton (async try/catch + switch) to
 *  `ctx.target.renderVariantMatch`.  A target that doesn't implement the seam
 *  falls back to `unsupportedPageStmt` so the statement is never silently
 *  dropped. */
type PageApiCallExpr = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;

/** Bind the mutation an awaited write goes out through and build its request:
 *  the aggregate's own hook for a create and a destroy, the route's for every
 *  other. */
function bindSentWrite(
  call: PageApiCallExpr,
  sent: PageApiSent,
  ctx: WalkContext,
): { mutationVar: string; mutateArgs: string; mutateTarget: string } {
  const op = call.pageApiOp;
  const names = call.argNames ?? [];
  const argument = (name: string, type: TypeIR | undefined): string | undefined => {
    const e = names.includes(name) ? call.args[names.indexOf(name)] : undefined;
    if (!e) return undefined;
    // A bare number given to a money parameter is a money literal.
    const money = type?.kind === "primitive" && type.name === "money";
    const typed: ExprIR =
      money && e.kind === "literal" && (e.lit === "int" || e.lit === "decimal")
        ? { kind: "literal", lit: "money", value: e.value }
        : e;
    const text = emitExpr(typed, ctx);
    // A route parameter is absent until the route matches.
    return e.kind === "ref" && ctx.paramNames.has(e.name) && type?.kind === "id"
      ? `${text} ?? ""`
      : text;
  };
  const bind = (access: DataAccess): string =>
    bindAccess(access, ctx, (e) => emitExpr(e, ctx), { bindingArgs: [] }).varName;
  if (op.kind === "destroy") {
    const mutationVar = bind({
      kind: "aggregate",
      aggregateName: op.aggregate,
      operation: "delete",
      args: [],
    });
    const id = argument("id", sent.params[0]?.type) ?? '""';
    return { mutationVar, mutateArgs: "undefined", mutateTarget: `{ id: ${id} }` };
  }
  const fields = sent.params.flatMap((p) => {
    const value = argument(p.name, p.type);
    return value === undefined ? [] : [`${p.name}: ${value}`];
  });
  const mutateArgs =
    fields.length > 0 ? `{ ${fields.join(", ")} }` : sent.params.length > 0 ? "{}" : "";
  if (op.kind === "create") {
    const mutationVar = bind({
      kind: "aggregate",
      aggregateName: op.aggregate,
      operation: "create",
      args: [],
    });
    return { mutationVar, mutateArgs: mutateArgs || "{}", mutateTarget: "{}" };
  }
  const mutationVar = bind({
    kind: "route",
    aggregateName: op.operationId,
    operation: "send",
    args: [],
  });
  // The record is what the path names.
  const named = sent.params.flatMap((p) =>
    p.location === "path" ? (argument(p.name, p.type) ?? []) : [],
  );
  const mutateTarget =
    named.length === 0
      ? "{}"
      : `{ id: ${named.length === 1 ? `String(${named[0]})` : `[${named.join(", ")}].join("/")`} }`;
  return { mutationVar, mutateArgs: mutateArgs || "undefined", mutateTarget };
}

function emitVariantMatch(
  stmt: Extract<StmtIR, { kind: "variant-match" }>,
  ctx: WalkContext,
): string {
  if (!ctx.target.renderVariantMatch) {
    return unsupportedPageStmt(
      "statement 'variant-match'",
      `the ${ctx.target.framework} frontend has no variant-match rendering yet ` +
        `(async-actions-and-effects.md Stage 2)`,
    );
  }
  // Detect the awaited remote op in the subject position (Pattern B/E:
  // `Sales.Order.placeOrder(…)` / `Order.placeOrder(…)`).
  const detected = detectDataAccess(stmt.subject, ctx);
  let mutationVar = "";
  let mutateArgs = "{}";
  let mutateTarget: string | undefined;
  let home: WalkerHome | undefined;
  let resultType: string | undefined;
  const live = isReferencePair(ctx);
  const sentOp =
    live && stmt.subject.kind === "call" && stmt.subject.callKind === "page-api-op"
      ? stmt.subject.pageApiOp
      : undefined;
  const sent = sentOp?.sent;
  if (sentOp && sent && (sentOp.kind !== "operation" || sentThroughRoutes(sentOp))) {
    const bound = bindSentWrite(stmt.subject as PageApiCallExpr, sent, ctx);
    mutationVar = bound.mutationVar;
    mutateArgs = bound.mutateArgs;
    mutateTarget = bound.mutateTarget;
    resultType = `${typeFrom(ctx, "../lib/write", "WriteAnswer")}<typeof ${mutationVar}>`;
  } else if (detected) {
    home = ctx.model.homeOfAggregate(detected.aggregateName);
    const agg = ctx.aggregatesByName.get(detected.aggregateName);
    const op = agg?.operations.find((o) => o.name === detected.operation);
    // An aggregate `operation` is an INSTANCE command — its binding takes the
    // route `id` and the invocation takes the request payload.  Bind it with
    // the route id (the shell binds `id` from the route params), and map the
    // awaited call's positional args onto the op's params to build the request
    // object.
    // A call that names its instance (`SalesApi.shipOrder(id: o.id)`) binds
    // that expression; every other call acts on the page's route id.
    const instance = detected.instanceId ? emitExpr(detected.instanceId, ctx) : undefined;
    const routeId = instance ?? ctx.target.renderRouteId?.() ?? "id";
    if (!instance) ctx.usesRouteId = true;
    // The route id is `string | undefined` at the shell (React's
    // `useParams` types it optional), but an instance-op hook takes a
    // definite `string`.  Coerce with the same `id ?? ""` idiom the
    // delete-button confirm handler uses — on a detail page the id is
    // always present at runtime, so the fallback never fires.
    // An instance named by something only the action sees (its parameter, a `let`, the state it
    // has just changed) cannot be read where
    // the hook is hoisted, so the call binds the per-call hook and hands it the record.
    let perCall = false;
    if (detected.instanceId) {
      walkExprDeep(detected.instanceId, (e) => {
        if (e.kind !== "ref") return;
        if (ctx.lambdaParams.has(e.name)) perCall = true;
        if (isReferencePair(ctx) && !ctx.paramNames.has(e.name)) perCall = true;
      });
    }
    // A draft names its record when the button is pressed, so one hook serves
    // every record.
    if (live) mutateTarget = `{ id: ${routeId} ?? "" }`;
    const binding = bindAccess(detected, ctx, (e) => emitExpr(e, ctx), {
      ...(live
        ? { bindingArgs: [] }
        : perCall
          ? { perCall }
          : { bindingArgs: [`${routeId} ?? ""`] }),
    });
    mutationVar = binding.varName;
    const params = op?.params ?? [];
    const requestArgs =
      params.length === 0
        ? "{}"
        : `{ ${params
            .map((p, i) => {
              const arg = detected.args[i];
              if (!arg) return `${p.name}: undefined`;
              const value = emitExpr(arg, ctx);
              return `${p.name}: ${ctx.target.renderRequestArgument?.(value, arg, p.type, ctx) ?? value}`;
            })
            .join(", ")} }`;
    mutateArgs = perCall && !live ? `{ id: ${routeId}, input: ${requestArgs} }` : requestArgs;
    if (agg && op && !stmt.arms.some((a) => a.ok)) {
      // The op's `or`-union response type — the discriminated union the
      // api-module emits.  The action's `result` narrows on it, and the
      // page-shell imports it alongside the binding.
      resultType = nameFrom(ctx, binding.importFrom, `${op.baseName}Response`);
    }
  }
  /** The record or entity variant of the awaited answer tagged `tag`. */
  const answered = (tag: string) =>
    (sent?.answer?.kind === "union" ? sent.answer.variants : []).find(
      (v): v is Extract<TypeIR, { kind: "entity" }> => v.kind === "entity" && variantTag(v) === tag,
    );
  // Classify the error variant (v1: at most one) via the owning context's
  // `error` payloads — the lowered arm `isError` hint is unreliable from a UI
  // body (its lowering env can't see the domain context), so the payload
  // classification is authoritative; the hint is an OR-fallback.
  const isErrorTag = (tag: string, hint: boolean | undefined): boolean =>
    hint === true ||
    (!!home && ctx.model.isErrorRecord(home, tag)) ||
    answered(tag)?.declKind === "error";

  const arms = stmt.arms.map((arm) => {
    const tag = variantTag(arm.varType);
    // Bind the narrowed variant local so `o.code` resolves inside the arm.  The
    // spread copies the parent Sink's BOOLEAN flags by value (object sinks —
    // imports / dataBindings / usedParams — stay shared by reference), so any
    // `usesState` / `usesNavigate` a body write flips must be OR'd back into the
    // parent afterwards (else the shell skips the `useState` the setter needs).
    const armCtx: WalkContext = arm.binding
      ? { ...ctx, lambdaParams: extendLambdaParams(ctx, arm.binding, arm.binding) }
      : ctx;
    const body = arm.body.map((s) => emitStmt(s, armCtx));
    if (armCtx !== ctx) propagateChildFlags(ctx, armCtx);
    return {
      tag,
      binding: arm.binding,
      body,
      isError: isErrorTag(tag, arm.isError),
      // A scalar or an id crosses a union as `{ type, value }`.
      carried: arm.varType.kind !== "entity" && arm.varType.kind !== "valueobject",
    };
  });
  // All error arms (not just the first) — each paired with the RFC-7807 `type`
  // URI the backend stamps, so a multi-error reify can map the caught URI back to
  // the matching variant tag.  `errorTypeUri` is the shared derivation every
  // backend's ProblemDetails translator uses, so the client map stays in sync.
  const errorHome = sent?.context ?? home?.name;
  const errorVariants = arms
    .filter((a) => a.isError)
    .map((a) => ({
      tag: a.tag,
      uri: errorTypeUri(a.tag),
      ...(errorHome && ctx.model.errorFields(errorHome, a.tag).some((f) => RFC7807_MEMBERS.has(f))
        ? { hidesField: true as const }
        : {}),
    }));
  const elseBody = stmt.elseBody?.map((s) => emitStmt(s, ctx));
  const okArm = arms.find((_, i) => stmt.arms[i]!.ok);
  const answer = live ? sent?.answer : undefined;
  const single = answer && answer.kind !== "union" ? answer : undefined;
  // A refusal reaches the `else` as an `ApiError`.
  const apiError =
    errorVariants.length > 0 || (okArm && elseBody && !live) ? accessErrorType(ctx) : undefined;
  const names = {
    ...(apiError === undefined ? {} : { apiError }),
    ...(live ? { refusalToast: refusalToast(ctx) } : {}),
    ...(live && elseBody ? { earlierSave: nameFrom(ctx, "../lib/write", "EarlierSave") } : {}),
  };

  return ctx.target.renderVariantMatch({
    mutationVar,
    mutateArgs,
    ...(mutateTarget === undefined ? {} : { mutateTarget }),
    resultType,
    arms: arms.map(({ tag, binding, body, carried }) => ({
      tag,
      binding,
      body,
      ...(live && carried && binding ? { carried: true as const } : {}),
    })),
    errorVariants,
    elseBody,
    ...(single
      ? {
          answer: {
            path: sentOp?.kind === "create" ? ".id" : "",
            absent: single.kind === "optional",
          },
        }
      : {}),
    ...(okArm ? { okBody: okArm.body } : {}),
    ...(live ? { live } : {}),
    ...names,
  });
}

/** A page event-handler statement the React walker can't lower.  We throw
 *  rather than emit a `/* unsupported *\/` comment: such a comment compiles
 *  fine but silently drops the statement at runtime (e.g. a button whose
 *  handler does nothing).  Failing generation surfaces the gap loudly — see
 *  the same rationale in src/ir/validate/validate.ts (test-body fallbacks). */
/** Immutable React state write for a (possibly nested) `state` target.
 *  Single segment delegates the `setName(value)` shape to the active
 *  target (see `src/generator/_walker/target.ts`).  A multi-segment
 *  target (`order.shipping.zip := v`) builds the standard nested-spread
 *  update from the inside out:
 *  `setOrder({ ...order, shipping: { ...order.shipping, zip: v } })` —
 *  React state is immutable, so in-place member assignment would not
 *  re-render.  The spread construction is JS-flavoured by design; a
 *  target whose nested-write idiom differs (Vue refs mutate in place)
 *  revisits this seam when its walker integration lands.  The trailing
 *  `;` is statement-position context. */
function stateWrite(
  seg: readonly string[],
  valueJs: string,
  ctx: WalkContext,
  /** The value is built from the state's own (`+=`, `-=`). */
  fromOwn = false,
): string {
  ctx.usesState = true;
  const root = seg[0]!;
  // A change that builds on the state's own value builds on the one it has now:
  // the cell's, or the one React hands the setter's updater.
  if (ctx.stateNow && ctx.target.renderStateUpdate && (fromOwn || seg.length > 1)) {
    const now = stateRootNow(root, ctx) ?? root;
    let value = valueJs;
    for (let i = seg.length - 1; i >= 1; i--) {
      value = `{ ...${[now, ...seg.slice(1, i)].join(".")}, ${seg[i]!}: ${value} }`;
    }
    const cell = now !== root;
    if (!cell)
      return `${ctx.target.renderStateUpdate(root, seg.length > 1 ? `(${value})` : value)};`;
    return `${ctx.target.renderStateWrite(
      { field: { name: root, type: { kind: "primitive", name: "string" } }, name: root },
      value,
    )};`;
  }
  // Single-segment write delegates to the target's setter/assignment;
  // a multi-segment (nested) write goes through the dedicated seam,
  // since the idiom diverges (React immutable spread vs Vue/Svelte
  // in-place mutation).
  if (seg.length === 1) {
    const stateRef = {
      field: { name: root, type: { kind: "primitive" as const, name: "string" as const } },
      name: root,
    };
    return `${ctx.target.renderStateWrite(stateRef, valueJs)};`;
  }
  return `${ctx.target.renderNestedStateWrite(seg, valueJs)};`;
}

/** The current value of the state `root`, when the action asks its cell. */
function stateRootNow(root: string, ctx: WalkContext): string | undefined {
  return ctx.stateNow?.cells.has(root) ? ctx.target.renderStateNow?.(root) : undefined;
}

const isMoney = (t: TypeIR): boolean => t.kind === "primitive" && t.name === "money";

function unsupportedPageStmt(what: string, why: string): never {
  throw new Error(`react: unsupported ${what} in a page event handler — ${why}.`);
}

/** Read a named arg as a navigation target.  String
 *  literals come back JSON-quoted (`"\"/orders\""`); refs to a
 *  route param come back as a JS template literal that interpolates
 *  the param at render time (so `to: id` → `` `${id}` ``).  Returns
 *  undefined when the arg isn't present or isn't a recognised
 *  navigation source. */
export function stringOrRefArgValue(
  call: ExprIR & { kind: "call" },
  name: string,
  ctx: WalkContext,
): string | undefined {
  const argNames = call.argNames ?? [];
  for (let i = 0; i < call.args.length; i++) {
    if (argNames[i] !== name) continue;
    const a = call.args[i]!;
    if (a.kind === "literal" && a.lit === "string") {
      return JSON.stringify(a.value);
    }
    if (a.kind === "ref" && ctx.paramNames.has(a.name)) {
      ctx.usedParams.add(a.name);
      return `\`\${${a.name}}\``;
    }
  }
  return undefined;
}

/** A resolved navigation destination for `Anchor(to:)` / `Button(to:)`.
 *
 *  `expr` is the destination in the TARGET's own expression language (JS for
 *  the JSX family, F# for Feliz, Dart for Flutter) — a quoted string literal
 *  for a static path, any rendered expression otherwise.  `literal` carries the
 *  raw source string when (and only when) the destination is a string literal,
 *  so a markup call site can spell a STATIC attribute (` to="/orders"`) instead
 *  of a bound one. */
export interface NavTarget {
  readonly expr: string;
  readonly dynamic: boolean;
  readonly literal?: string;
}

/** Read a named arg as a navigation destination.
 *
 *  Any expression is accepted — `to: "/greet/" + who`, `to: row.url`, `to: id`
 *  — and rendered through `emitExpr`, i.e. through the SAME leaf table the rest
 *  of the body uses.  This is finding A12: the previous helper
 *  ({@link stringOrRefArgValue}) accepted only a string literal or a bare
 *  route-param ref and returned `undefined` for everything else, so a computed
 *  `to:` was SILENTLY DROPPED — the anchor/button rendered with no navigation
 *  at all, on six of the seven frontends, with no diagnostic.  (HEEx, whose
 *  expression renderer renders the value itself, renders it correctly — that
 *  is the intended semantics.)  A param ref must not come back as a JS TEMPLATE LITERAL
 *  (`` `${id}` ``), which is neither valid in a JSX/HTML attribute position nor
 *  valid F#/Dart at all.
 *
 *  Returns undefined when the arg is absent — the deliberate "no destination"
 *  case every target renders as a plain, unlinked label. */
export function navArgValue(
  call: ExprIR & { kind: "call" },
  name: string,
  ctx: WalkContext,
): NavTarget | undefined {
  const argNames = call.argNames ?? [];
  for (let i = 0; i < call.args.length; i++) {
    if (argNames[i] !== name) continue;
    const a = call.args[i]!;
    if (a.kind === "literal" && a.lit === "string") {
      return { expr: ctx.target.exprLiteral("string", a.value), dynamic: false, literal: a.value };
    }
    return { expr: emitExpr(a, ctx), dynamic: true };
  }
  return undefined;
}

/** The markup ATTRIBUTE fragment (leading space included) carrying a nav
 *  destination — the value packs splice via `{{{navAttr "<name>"}}}`.
 *
 *  The attribute NAME is the pack's decision (`to` on a React `RouterLink`,
 *  `href` on a plain `<a>`, `routerLink` on Angular), the SPELLING is the
 *  framework's: a static path is a plain quoted attribute, a computed one rides
 *  `renderAttrBinding` (` to={expr}` on JSX/Svelte, ` :to="expr"` on Vue,
 *  ` [to]="expr"` on Angular).  Angular binds even the static case
 *  (`navAttrAlwaysBound`), since `[routerLink]='"/x"'` is what its packs have
 *  always emitted. */
export function navAttrFragment(
  nav: NavTarget | undefined,
  ctx: WalkContext,
  name: string,
): string {
  if (!nav) return "";
  if (!nav.dynamic && nav.literal !== undefined && !ctx.target.navAttrAlwaysBound) {
    return ` ${name}="${escapeHtmlAttr(underRouteBase(nav.literal, ctx))}"`;
  }
  return ctx.target.renderAttrBinding(name, navExprUnderRouteBase(nav, ctx));
}

/** A destination EXPRESSION spelled beneath the walk's `routeBase`.  It is
 *  root-relative when it is spelled as one (a string or template literal
 *  starting `/`); anything else may be absolute and is left as written.  The
 *  base joins with `+`, which concatenates strings in every target language,
 *  parenthesised so it stays one argument where application binds tighter
 *  (F#'s `prop.href ("/ops" + "/x")`). */
export function navExprUnderRouteBase(nav: NavTarget, ctx: Pick<WalkEnv, "routeBase">): string {
  const rootRelative = ctx.routeBase !== undefined && /^[`"']\//.test(nav.expr);
  return rootRelative ? `(${JSON.stringify(ctx.routeBase)} + ${nav.expr})` : nav.expr;
}

/** A root-relative path spelled beneath the walk's `routeBase`; any other
 *  destination (`https://…`, `#top`, `mailto:`) as written. */
export function underRouteBase(path: string, ctx: Pick<WalkEnv, "routeBase">): string {
  return ctx.routeBase !== undefined && path.startsWith("/") ? `${ctx.routeBase}${path}` : path;
}

/** Read the `style:` IR field hoisted from a `style: { … }` named arg
 *  on a walker-primitive call.  Returns a JSX `style={{ ... }}` attribute
 *  fragment (with a leading space) ready to splice into the template's
 *  opening tag — or `''` when the call carries no `style` field.
 *
 *  Keys are camelCased on the way out (CSS property → React-style
 *  property): `background-color` → `backgroundColor`, but
 *  `backgroundColor` passes through.  Values are emitted via
 *  `emitExpr` so refs / param interpolation compose naturally.
 *
 *  Templates splice via `{{{styleAttr}}}` mirroring `{{{testidAttr}}}`. */
export function styleAttr(call: ExprIR & { kind: "call" }, ctx: WalkContext): string {
  if (!call.style || call.style.entries.length === 0) return "";
  // Render each entry's value through the walker (refs / param
  // interpolation compose), then hand the framework-shaped attribute
  // rendering to the target (TSX camel-cases keys into a JSX object;
  // Svelte emits a CSS string with `{}` interpolation).
  const entries = call.style.entries.map(({ key, value }) => ({
    key,
    rendered: emitExpr(value, ctx),
    literal: value.kind === "literal" && value.lit === "string" ? value.value : undefined,
  }));
  return ctx.target.renderStyleAttr(entries);
}

/** Split a CSS declaration list on top-level `;` — parenthesis-aware, so a
 *  value like `linear-gradient(120deg, #aaa, #bbb)` (or a nested
 *  `calc(var(--x) * 2)`) is never cut mid-call. */
function splitCssDecls(decls: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < decls.length; i++) {
    const c = decls[i];
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === ";" && depth === 0) {
      out.push(decls.slice(start, i));
      start = i + 1;
    }
  }
  out.push(decls.slice(start));
  return out.map((d) => d.trim()).filter((d) => d.length > 0);
}

/** The MERGING twin of `styleAttr` — a design pack's OWN base declarations
 *  plus the author's `style: { … }`, rendered as ONE attribute.
 *
 *  Handlebars invokes a context-provided function as a helper, so a template
 *  splices `{{{styleWith "max-width: 540px"}}}` where it would otherwise have
 *  written a hardcoded `style="max-width: 540px"` **next to** `{{{styleAttr}}}`.
 *  That pairing was the bug (fleet-bug-hunt / 07-19 review F2): two `style`
 *  attributes on one element, whose failure mode differed per framework —
 *  React `tsc`-failed outright (TS17001, "JSX elements cannot have multiple
 *  attributes with the same name"), Vue kept the FIRST and dropped the
 *  author's, and the Svelte packs' `{{else}}{{{styleAttr}}}` shape omitted the
 *  author's declarations entirely whenever a base declaration was present.
 *
 *  Merge order is base-then-author, so an author `style:` overriding a pack
 *  default wins under CSS's last-declaration-wins (and, for the object-form
 *  targets, under later-key-wins).  Base values are literal CSS text authored
 *  in the pack, so they ride the `literal` slot and pick up each target's own
 *  key spelling — the pack writes `background-image` once and React still gets
 *  `backgroundImage`. */
export function styleWith(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
): (baseDecls?: unknown) => string {
  return (baseDecls?: unknown): string => {
    const raw = typeof baseDecls === "string" ? baseDecls : "";
    const base = splitCssDecls(raw).flatMap((decl) => {
      const i = decl.indexOf(":");
      if (i <= 0) return [];
      const key = decl.slice(0, i).trim();
      const literal = decl.slice(i + 1).trim();
      // `rendered` is the value in expression position (React's object form);
      // `literal` is the same value as bare CSS text (the string forms).  A bare
      // NUMBER stays unquoted so `weight: 700` keeps emitting `fontWeight: 700`
      // rather than the string `"700"` — React would otherwise be free to treat
      // a numeric length differently from its string form (it appends `px` to
      // numbers), and the packs' own declarations are numeric.
      const numeric = /^-?\d+(\.\d+)?$/.test(literal);
      return [{ key, rendered: numeric ? literal : JSON.stringify(literal), literal }];
    });
    const authored = (call.style?.entries ?? []).map(({ key, value }) => ({
      key,
      rendered: emitExpr(value, ctx),
      literal: value.kind === "literal" && value.lit === "string" ? value.value : undefined,
    }));
    const all = [...base, ...authored];
    return all.length === 0 ? "" : ctx.target.renderStyleAttr(all);
  };
}

/** Read the `testid:` named arg from any primitive call
 *  and produce a TSX attribute fragment ready to splice into the
 *  template's opening tag.  Returns `' data-testid="..."'` for
 *  string literals, `' data-testid={...}'` for refs/expressions, or
 *  `''` when no `testid:` was supplied.  Templates splice via
 *  `{{{testidAttr}}}` inside the root element.
 *
 *  String-literal testids also accumulate on
 *  `ctx.collectedTestids` so the walker-side page-object emitter
 *  can expose each one as a typed `Locator` getter in the
 *  generated `e2e/pages/<page-snake>.ts` class. */
export function testidAttr(call: ExprIR & { kind: "call" }, ctx: WalkContext): string {
  const argNames = call.argNames ?? [];
  for (let i = 0; i < call.args.length; i++) {
    if (argNames[i] !== "testid") continue;
    const a = call.args[i]!;
    // String literal → quoted attr (no braces).  HTML-attribute-escape the
    // value: a JS backslash-escaped quote (`data-testid="a\"b"`) terminates the
    // attribute at the inner `"` on every frontend, since JSX/HTML attribute
    // values aren't JS strings.  Byte-identical to `JSON.stringify` for a value
    // with no `" & < >`.
    if (a.kind === "literal" && a.lit === "string") {
      ctx.collectedTestids.add(a.value);
      return ` data-testid="${escapeHtmlAttr(a.value)}"`;
    }
    // Anything else → run through emitExpr; bind as a dynamic
    // attribute through the target.  Refs to params/state, binary
    // ops, calls, etc. all compose.
    const expr = emitExpr(a, ctx);
    return ctx.target.renderAttrBinding("data-testid", expr);
  }
  return "";
}

// Leaf display primitives (Stat, Badge, Slot, Divider, Breadcrumbs,
// Paper, Skeleton, Alert) live in walker/primitives/display.ts.

/** QueryView(of:, loading:, error:, empty:, data:, testid?).
 *
 *  Macro for the canonical "4-arm query state" rendering pattern
 *  the scaffold List page emits inline.  Takes a query
 *  expression and four branch bodies; lowers to a fragment of
 *  guarded JSX expressions that render the right branch for the
 *  query's current state.
 *
 *  Surface:
 *
 *    QueryView(
 *      of:      Sales.Order.all,
 *      loading: Skeleton(count: 5),
 *      error:   Alert("Couldn't load orders"),
 *      empty:   Empty("No orders yet."),
 *      data:    rows => Table(rows: rows, …)
 *    )
 *
 *  The `of:` expression must resolve to a React-Query hook
 *  variable (typically via the walker's api-hook detection of
 *  `<param>.<aggregate>.all`).  The hook's `.isLoading`,
 *  `.isError`, `.data` properties drive the four conditional
 *  branches.
 *
 *  The `data` branch is special: when it's a lambda (`rows => …`),
 *  the lambda param rebinds to the unwrapped data inside the
 *  branch.  When it's a plain expression, the branch renders that
 *  expression directly (still inside the `data &&` guard).
 *
 *  All four branch args are required; any missing arg gets a
 *  null-render placeholder so the page still compiles. */
// Interactive control primitives (Button, IdLink, QueryView,
// UserComponent) live in walker/primitives/controls.ts.

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function positionalChildren(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string[] {
  // THE children-sequence helper: `Stack`/`Grid`/`Group`/`Section`/… all
  // reach it, so one `"children"` opt-in here covers every plain container
  // primitive.  A `For` among these positionals IS one element of a real
  // list/array literal on every target, so the splice is legal and wanted.
  // `Stack {[ a, b ]}` is the same children list as `Stack { a, b }`
  // (docs/page-metamodel.md), so a list literal is spliced in place.
  return positionalArgs(call)
    .flatMap((a) => (a.kind === "list" ? a.elements : [a]))
    .map((a) => walk(a, ctx, depth, "children"));
}

/** Return the JSX-render shape of the first
 *  positional arg as a TEXT-position content.  Quoted strings
 *  come back as `"text"` (so callers wrap them in {} when needed
 *  or strip the quotes for direct JSX text); refs come back as
 *  `{name}` (already JSX-expression-wrapped).  Returns undefined
 *  when the first positional isn't a recognisable text source. */
export function firstPositionalContent(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
): string | undefined {
  const positionals = positionalArgs(call);
  const first = positionals[0];
  if (!first) return undefined;
  return renderTextContent(first, ctx);
}

/** Why a member read may be absent: its own declared type is optional
 *  (`"value"`), or a receiver on its access path is (`"path"`). */
function interpolationAbsence(
  expr: Extract<ExprIR, { kind: "member" }>,
): InterpolationAbsence | undefined {
  if (expr.memberType.kind === "optional") return "value";
  for (let r: ExprIR = expr.receiver; r.kind === "member"; r = r.receiver) {
    if (r.memberType.kind === "optional") return "path";
  }
  return expr.receiverType.kind === "optional" ? "path" : undefined;
}

/** Whether `expr` reads a `json` value, which has no text until it is written
 *  out (`WalkerTarget.renderJsonText`). */
function readsJson(expr: ExprIR): boolean {
  const type =
    expr.kind === "ref" ? expr.type : expr.kind === "member" ? expr.memberType : undefined;
  const value = type?.kind === "optional" ? type.inner : type;
  return value?.kind === "primitive" && value.name === "json";
}

export function renderTextContent(expr: ExprIR, ctx: WalkContext): string | undefined {
  const overridden = ctx.target.renderTextContentOverride?.(expr, ctx);
  if (overridden !== undefined) return overridden;
  if (ctx.target.renderJsonText && readsJson(expr))
    return ctx.target.renderInterpolation(ctx.target.renderJsonText(emitExpr(expr, ctx)));
  if (expr.kind === "literal" && expr.lit === "string") {
    return JSON.stringify(expr.value);
  }
  if (expr.kind === "ref") {
    // A lambda/loop-bound ref (the `x` of `For { each: xs, x => Card { x } }`,
    // a `rows => …` item) resolves to its emitted iteration variable — the same
    // resolution `emitExpr` does in markup-child position.  Without this a
    // loop-bound ref in TEXT position (a Card/Heading/Text title) falls through
    // to the unresolved-ref comment below and the value renders blank.
    {
      const jsName = ctx.lambdaParams.get(expr.name);
      if (jsName) return ctx.target.renderInterpolation(jsName);
    }
    // `<Store>.<field>` read in text position (Stage 5) — record the use and
    // interpolate the bound local (the shell hoists the store selector).
    if (expr.refKind === "store-field" && expr.storeName) {
      if (!ctx.target.renderStoreFieldRead) {
        throw new Error(
          `store: ${ctx.target.framework} not yet implemented (\`${expr.storeName}.${expr.name}\` read)`,
        );
      }
      recordStoreUse(ctx, expr.storeName, expr.name);
      return ctx.target.renderInterpolation(storeFieldReadUseSite(ctx, expr.storeName, expr.name));
    }
    if (ctx.paramNames.has(expr.name)) {
      ctx.usedParams.add(expr.name);
      return ctx.target.renderInterpolation(targetIdent(ctx, expr.name));
    }
    if (ctx.stateNames.has(expr.name)) {
      ctx.usesState = true;
      // Delegated to the target's renderStateRead — markup text
      // position (interpolated inline).
      const stateRef = {
        field: { name: expr.name, type: { kind: "primitive" as const, name: "string" as const } },
        name: expr.name,
      };
      return ctx.target.renderInterpolation(ctx.target.renderStateRead(stateRef, "template"));
    }
    // A `derived` binding — read like state (interpolated), no `usesState`.
    if (ctx.derivedNames.has(expr.name)) {
      return ctx.target.renderInterpolation(renderDerived(ctx, expr.name, "template"));
    }
    // Unresolved ref in text position emits a JSX
    // comment so the user sees the unresolved name in the
    // generated file (the page still compiles; the comment makes
    // the gap visible).
    return giveUp(ctx.target, "loom.unresolved-page-ref", `ref: ${expr.name}`);
  }
  // Anything else (binary op, unary, non-string
  // literal): emit the JS-expression form as an inline
  // interpolation.  Powers patterns like `Heading("Welcome, " +
  // name)`, `Text(count + 1)`, `Stat("Count", count * step)`.
  //
  // A bare `call` in text position is a stdlib-primitive / user-
  // component invocation — fall through to undefined so the caller
  // `walk`s it as a child component rather than emitting a JS call.
  // EXCEPT a call to an extern frontend function (`function f(…): T
  // extern from "…"`): that is a value-producing JS call — emit it as
  // an inline interpolation and register the shim import.
  if (expr.kind === "call") {
    if (ctx.externFunctions?.has(expr.name)) {
      return ctx.target.renderInterpolation(emitExpr(expr, ctx));
    }
    // A stdlib primitive / user component in text position is a CHILD, not a
    // value — return undefined so the caller `walk`s it.  Any OTHER name
    // resolves to nothing, and returning undefined here made the caller fall
    // back to its empty-slot placeholder: `Text(Fooo(x))` emitted
    // `<Text></Text>` and the content silently vanished.  Emit a visible
    // comment instead (`loom.unknown-page-element` rejects it at IR-validate,
    // so this is defence-in-depth for an unvalidated model).
    if (WALKER_PRIMITIVES[expr.name] || ctx.userComponents.has(expr.name)) return undefined;
    if (declaredValueObject(expr.name, ctx)) {
      return ctx.target.renderInterpolation(emitExpr(expr, ctx));
    }
    return giveUp(ctx.target, "loom.unknown-page-element", `unknown page element: ${expr.name}`);
  }
  // A structurally-provable string (a bare literal, a Yes/No conditional of
  // string literals) lets a text-coercing target (Feliz) drop a redundant cast;
  // `undefined` — including every member/ref read — means "coerce".  A member
  // declared optional may be absent, which every target renders as empty text.
  return ctx.target.renderInterpolation(
    emitExpr(expr, ctx),
    provableStringType(expr),
    expr.kind === "member" ? interpolationAbsence(expr) : undefined,
  );
}

// The page-file shell (renderCustomLayoutPage, the form-wiring renderers,
// renderUserComponentFile, and the state/type helpers) lives in
// walker/page-shell.ts. It consumes this module's core walker
// (walkBodyToTsx) plus the FormOfState records pushed onto the walk sink.
