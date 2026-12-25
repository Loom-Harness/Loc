import type { ReadGated } from "./context.js";
import type { ExprIR } from "./expr.js";
import type { ActionIR, DerivedIR, ParamIR, StoreIR } from "./members.js";
import type { OriginRef } from "./origin.js";
import type { Sourced, TypeIR } from "./types.js";

// ---------------------------------------------------------------------------
// Page metamodel
//
// Mirrors the grammar's `Ui` / `Page` / `Component` / `Scaffold` /
// `MenuBlock` productions — every IR node here is a one-to-one lowering
// of those ASTs.  Scaffolds are NOT expanded at this layer — they
// stay as literal `ScaffoldIR` directives until the scaffold expander
// runs.
//
// Designed so a future LiveView / Blazor backend can consume the same
// IR — mutations (`:=`), navigations, and component invocations are
// platform-neutral here; their lowering into framework-specific code
// is the per-target generator's concern.
// ---------------------------------------------------------------------------

/** A `ui` SystemMember: pages, components, and an optional sidebar
 *  menu block.  Scaffold synthesis happens at the AST level via
 *  the `scaffold` stdlib macro; by the time we lower to IR, every
 *  page is a first-class PageIR with no special-cased provenance. */
export interface UiIR {
  name: string;
  /** D-PHOENIX-SURFACE: the framework this UI renders against, declared
   *  on the `ui { framework: … }` block itself rather than derived from
   *  the hosting deployable's platform.  `undefined` when the source
   *  omits it (the legacy path: the deployable's `uiFramework` still
   *  derives from its platform).  Values are `Framework` grammar
   *  strings (`react` | `phoenixLiveView`). */
  framework?: string;
  pages: PageIR[];
  components: ComponentIR[];
  /** Shared client-side state containers — `store Cart { … }`
   *  (named-actions-and-stores.md §3, Stage 5).  Referenced by dotted name
   *  from page/component bodies; each consumer's dependency is DERIVED from
   *  its resolved `store-field` refs + `store-action` calls.  Empty when the
   *  ui declares none. */
  stores: StoreIR[];
  /** UI api parameters.  Each entry maps a local handle name (used in
   *  page bodies as `<handle>.<aggregate>.<op>`) to an api the system
   *  declares.  Composition is supplied by the deployable that
   *  deploys this UI. */
  apiParams: UiApiParamIR[];
  /** Live-event handlers (`on Orders.OrderShipped(e) { toast(…) }`).
   *  Empty when the ui declares none. */
  notifications: UiNotificationIR[];
  /** `on <ReadModel>.updated(k)` listeners; absent with none. */
  readModelListeners?: UiReadModelListenerIR[];
  /** Extern frontend functions (`function f(…): T extern from "…"`) —
   *  the logic escape hatch (extern-function-hook-escape-hatch.md §3).
   *  Empty when the ui declares none. */
  functions: UiFunctionIR[];
  /** `frame:` clauses — the ui's own (`area: []`) and each area's.  Empty when
   *  the ui declares none; which frame wraps a page is `frameOfPage`
   *  (`src/ir/plan/page-frame.ts`). */
  frames?: FrameIR[];
  /** `subframe:` clauses — one per area that declares one.  Which sub-frames
   *  wrap a page, outermost first, is `subframesOfPage`
   *  (`src/ir/plan/page-frame.ts`). */
  subframes?: SubframeIR[];
}

/** One `subframe:` clause: the `Subframe { … }` an area's pages render in, inside
 *  the frame they inherit.  `area` is the snake-cased path of the declaring area. */
export interface SubframeIR {
  area: string[];
  markup: ExprIR;
}

/** One `frame:` clause.  `area` is the snake-cased path of the declaring area
 *  (the same path `PageIR.area` carries), `[]` for the ui's own frame.
 *  `markup` is the frame's `Frame { … }` value; `externPath` is the
 *  `extern from "<path>"` module (relative to `src/`) a hand-written frame
 *  lives in.  A frame with neither is `frame: none`, which removes the
 *  inherited frame. */
export interface FrameIR {
  area: string[];
  markup?: ExprIR;
  externPath?: string;
}

/** `function <name>(params): T extern from "<path>"` — a typed pure
 *  function implemented by a hand-written module.  The React generator
 *  emits a typed signature + a conformance shim (`tsc` is the
 *  fail-fast); page bodies call it through the shim. */
export interface UiFunctionIR {
  name: string;
  params: ParamIR[];
  returnType: TypeIR;
  externPath: string;
}

/** A `refetch(<Aggregate>)` action inside an `on` handler body — the
 *  realtime analogue of a mutation's `onSuccess` cache invalidation.
 *  Fully resolved: `queryTag` is the exact `["<tag>"]` query key the
 *  frontend api modules register (`routeSegmentFor(aggregate)`), so a
 *  realtime invalidation and a mutation-success invalidation hit the
 *  same cache entries.  Backends never re-derive the tag. */
export interface RefetchTargetIR {
  /** The aggregate whose queries are invalidated (resolved to a real
   *  aggregate in the enclosing system by the validator). */
  aggregate: string;
  /** The query-key tag — `routeSegmentFor(aggregate)`.  Frontends emit
   *  `queryClient.invalidateQueries({ queryKey: ["<queryTag>"] })`, prefix-matching
   *  the aggregate's list / detail / find queries. */
  queryTag: string;
}

/** `on <Context>.<Event>(e) { toast(…)  refetch(Agg) }` — render a published
 *  event as it arrives on the realtime wire.  A handler body admits two
 *  actions: `toast(<expr>)` (a message notification) and
 *  `refetch(<Aggregate>[, …])` (invalidate that aggregate's query cache);
 *  the validator (`loom.ui-handler-statement-unknown`) rejects anything else.
 *  Each lowers with `bind` in scope as the event payload. */
export interface UiNotificationIR {
  /** The context that declares the event. */
  contextName: string;
  /** The carried event's type tag on the wire (`event.type`). */
  eventType: string;
  /** Handler binding name (`e` in `on Orders.OrderShipped(e)`). */
  bind: string;
  /** One toast message expression per `toast(<expr>)` handler statement. */
  toasts: ExprIR[];
  /** One entry per aggregate named across the handler's `refetch(…)`
   *  statements.  Empty when the handler declares no refetch. */
  refetches: RefetchTargetIR[];
}

/** `on <ReadModel>.updated(k) { toast(…)  refetch(…) }` — a folded projection
 *  finished a row, or a workflow an instance.  The browser receives the key and
 *  nothing else, so `bind` is that key. */
export interface UiReadModelListenerIR {
  /** The context that declares the read model. */
  contextName: string;
  source: string;
  sourceKind: "projection" | "workflow";
  bind: string;
  toasts: ExprIR[];
  /** Aggregates whose queries the handler refetches. */
  refetches: RefetchTargetIR[];
  /** Folded projections whose reads it refetches. */
  readModels: string[];
  /** Workflows whose instance reads it refetches. */
  workflows: string[];
}

/** API declaration — first-class contract derived from a module's
 *  domain.  Auto-derives the full surface (aggregate CRUD +
 *  repository finds + workflows + views).  Future: customization
 *  (hide, rename, expose subset, version). */
export interface ApiIR {
  name: string;
  /** The subdomain the api covers whole: `has routes(of: S)` names it; empty when the api's surface is only its explicit
   *  routes. */
  sourceModule: string;
  /** URL slug style for lifecycle actions surfaced by this api.
   *  `"literal"` (default) emits the action name verbatim; `"resource"`
   *  pluralises it.  Drives `OperationIR.routeSlug` derivation in
   *  enrichment (D-URLSTYLE / lifecycle-operations.md). */
  urlStyle: "literal" | "resource";
  /** Per-error HTTP status overrides declared via `httpStatus <Error> -> <Code>`
   *  in the api block (exception-less.md A1).  Keyed by error-payload name; an
   *  error absent here falls back to the stdlib default
   *  (`src/util/error-defaults.ts`).  Empty when the api declares none. */
  errorStatuses: Record<string, number>;
  /** Success statuses declared via `httpStatus <CommandRecord> -> 201` for the
   *  command record a route of this api sends (`route POST … send <Ctx>.<Record>`).
   *  Keyed by record name; a route answers 200 unless its record is listed.
   *  Empty when the api declares none. */
  routeStatuses: Record<string, number>;
  /** Explicit transport bindings declared via `route <METHOD> <PATH> send
   *  <Context>.<Record>` (or `-> <Context>.<Handler>`) in the api block, written
   *  by hand or expanded from a `with` macro.  Every backend mounts them on each deployable that serves
   *  the api.  Empty when the api declares none. */
  routes: RouteIR[];
  /** The slots of the written base reads an emission's view drops from
   *  `routes` (`withoutBaseReadRoutes`): the base reader serves them. */
  baseReadSlots?: readonly string[];
}

/** A single explicit transport binding (unfoldable-api-derivation.md,
 *  Layer 4): `route <METHOD> <PATH> send <Context>.<Record>`, or the older
 *  `route <METHOD> <PATH> -> <Context>.<Handler>`.  The handler a route
 *  reaches is never stored: `routeHandler` (`src/ir/plan/route-handler.ts`)
 *  answers it, through `handlerFor` for a sent record. */
export interface RouteIR {
  /** The macro that wrote this route (`routes`); absent for one the
   *  author wrote. */
  origin?: OriginRef;
  /** HTTP method — `GET` | `POST` | `PUT` | `PATCH` | `DELETE`. */
  method: string;
  /** URL path template, delimiters stripped (`/orders/{id}`). */
  path: string;
  /** What the route dispatches to. */
  binding: RouteBindingIR;
}

/** A route's dispatch: the request record it sends (whose one handler catches
 *  it), or — in the `->` form the model rewrite removes — a handler by name. */
export type RouteBindingIR =
  | {
      kind: "send";
      /** The context declaring the record and its handler. */
      context: string;
      record: string;
      /** The fields the binding block takes from outside the path, query and
       *  JSON body. */
      binds: RouteBindIR[];
      /** The `reply { … }` block: how fields of the handler's result record
       *  ride the response.  Empty when the route answers plain JSON. */
      reply: RouteReplyIR[];
    }
  | { kind: "handler"; context: string; handler: string };

/** One entry of a route's `reply { … }` block: a result-record field that is
 *  the whole response body with a media type, a response header, or the
 *  attachment's file name. */
export type RouteReplyIR =
  | { field: string; target: "raw-body"; mediaType: string }
  | { field: string; target: "header"; header: string }
  | { field: string; target: "attachment" };

/** One entry of a `send` route's binding block: a record field bound to the
 *  raw request body, or to a request part named on the wire — a header, a
 *  query parameter, a path placeholder, a form field or a multipart part. */
export type RouteBindIR =
  | { field: string; source: "raw-body" }
  | { field: string; source: RouteNamedSource; wire: string };

/** The request sources a binding names on the wire. */
export type RouteNamedSource = "header" | "query" | "path" | "form" | "part";

/** An api the ui calls.  A page writes the api's own name, so both fields hold it. */
export interface UiApiParamIR {
  /** The name page bodies write (`SalesApi` in `SalesApi.listCustomers()`). */
  name: string;
  /** Name of the system-scope `Api`. */
  apiName: string;
}

/** A page declaration: route + parameters + reactive state + body. */
/** A page's `requires` is its auth gate, same syntax as on operations. */
export interface PageIR extends Sourced, ReadGated {
  name: string;
  params: ParamIR[];
  /** Path-with-`:params` from `route: "..."`.  Always set for pages
   *  written in source; scaffold-synthesised pages set it directly in
   *  the `has scaffold(...)` macro. */
  route?: string;
  /** Optional title expression.  May interpolate state / data refs. */
  title?: ExprIR;
  /** Reactive local fields.  Multiple `state { }` blocks merge here
   *  (matches the `permissions` block multiplicity rule). */
  state: StateFieldIR[];
  /** Read-only computed values in the render scope — `derived total: T =
   *  expr`.  Reactive over `state` (recompute on change); sequential (a
   *  derived may reference params, state, and *earlier* derived).  Each
   *  frontend hoists these before the body (React `useMemo`, Vue
   *  `computed`, Svelte `$derived`, HEEx inline-recompute). */
  derived: DerivedIR[];
  /** Named, typed event handlers — `action next() { … }` (Proposal A
   *  Stage 1).  Each frontend hoists one named handler function per action
   *  before the body; a bare `onSubmit: <name>` reference binds it instead
   *  of an inline arrow. */
  actions: ActionIR[];
  /** Single body expression.  Conditional rendering uses `match` in
   *  the expression engine, not a guarded-declaration form. */
  body?: ExprIR;
  /** Per-page menu metadata the scaffold macros set; the menu emitter reads
   *  it for the generated default shell's sidebar. */
  menuMeta?: MenuMetaIR;
  /** Explicit emit path override for walker-rendered
   *  pages.  When set, the page-emitter writes the rendered TSX to
   *  this path instead of the default `src/pages/<page-snake>.tsx`.
   *  Populated during lowering so a scaffold-emitted page lands at
   *  its conventional path (`src/pages/<plural>/list.tsx` for an
   *  aggregate's list page, etc.) — preserves URL/file shape. */
  emitPath?: string;
  /** Containing-area path (outermost → innermost), when the page is
   *  declared inside one or more `area { … }` blocks.  Drives `emitPath`
   *  (`src/pages/<area-path>/<page>.tsx`); empty for a top-level
   *  page.  Each segment is the snake-cased area name. */
  area: string[];
  /** Optional static page metadata projected into the generated
   *  `index.html` shell — `<meta name="description">`,
   *  `<meta property="og:image">`, and `<link rel="canonical">`.
   *  All three are plain string literals (no state / param
   *  interpolation), so we carry them verbatim rather than as
   *  `ExprIR`.  Only the route-`/` page (or the first page when
   *  no `/` exists) contributes metadata to the shell. */
  metadata?: PageMetadataIR;
}

/** Static page metadata — SEO + social-graph tags written into
 *  the generated `index.html`.  All fields optional; absent fields
 *  produce no markup. */
export interface PageMetadataIR {
  description?: string;
  ogImage?: string;
  canonical?: string;
}

/** Provenance for a page's body shape.  Scaffold-emitted pages carry
 *  a non-`custom` origin so downstream generators (pages-emitter,
 *  menu-emitter, page-objects-emit) can pick the right emit path,
 *  nav-link metadata, and Playwright page-object class without
 *  re-introspecting the body.  User-written explicit pages get
 *  `{ kind: "custom" }` — they emit at `src/pages/<page-snake>.tsx`
 *  and contribute no auto-nav entry. */
/** A user-defined component: typed function from params (and optional
 *  local state) to a body expression.  Components compose other
 *  components but never produce pages or routes. */
export interface ComponentIR extends Sourced {
  name: string;
  params: ParamIR[];
  state: StateFieldIR[];
  /** Read-only computed values in the render scope — the component twin of
   *  `PageIR.derived` (same `derived total: T = expr` surface, same
   *  reactive/sequential semantics).  Absent (empty) on an `extern`
   *  component. */
  derived: DerivedIR[];
  /** Named, typed event handlers — the component twin of `PageIR.actions`
   *  (Proposal A Stage 1).  Absent (empty) on an `extern` component. */
  actions: ActionIR[];
  /** Walked region tree.  Absent for an `extern` component, whose
   *  rendering is owned by a hand-written file. */
  body?: ExprIR;
  /** True when the component is `extern` — the generator emits a
   *  typed `<Name>.props.ts` interface and imports the user's module
   *  at call sites instead of generating a body. */
  extern: boolean;
  /** Module specifier for the hand-written component, relative to the
   *  generated project's `src/` root (the `from "<path>"` clause).
   *  Always present when `extern` is true. */
  externPath?: string;
}

/** One reactive local field, inside a `page` or `component`. */
export interface StateFieldIR {
  name: string;
  type: TypeIR;
  /** Optional initial value.  Undefined fields default to `null`
   *  for optional types and the type's zero value otherwise (per
   *  spec §6). */
  init?: ExprIR;
}

/** Per-page sidebar metadata the scaffold macros set, read by the generated
 *  default shell: bare keys `section` / `label` / `order` / `hidden`, each
 *  with a typed value. */
export interface MenuMetaIR {
  entries: { name: string; value: ExprIR }[];
}
