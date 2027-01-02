// ---------------------------------------------------------------------------
// Walker target contract — framework-specific lowering seams.
//
// The body walker traverses Loom's expression IR (closed primitive
// library: Stack/Toolbar/Table/QueryView/CreateForm/match/...,
// plus state := and block-body lambdas) and dispatches per-primitive
// rendering through the active design pack.  Most of that traversal
// is framework-neutral — pack templates own the framework-specific
// JSX/HEEx surface — but a small set of seams are fundamentally
// platform-shaped and cannot be expressed as templates:
//
//   1. State reads/writes — `step` vs `@step` vs `socket.assigns.step`
//   2. State mutation — `setStep(x)` vs `assign(socket, :step, x)`
//   3. Data access — "this body reads X / calls op Y", bound by the target:
//      a client-state target's HTTP API client binding vs a server-session
//      target's in-process context call (`data-access.ts`)
//   4. Helper imports — `import { fn } from "..."` vs Elixir `alias`
//   5. `match { ... }` — chained ternary vs HEEx `<%= cond do ... %>`
//   6. Cross-page navigation — `useNavigate()` vs `push_navigate(socket, to: ...)`
//
// `WalkerTarget` is the contract every framework-specific walker
// implements.  The walker itself takes a `WalkerTarget` parameter and
// consults it at each of the seams above; the rest (pack dispatch,
// attribute formatting, lambda traversal) stays in the shared walker.
//
// Every implementation is driven by the one shared `walkBody` core
// (`walker-core.ts`), Phoenix LiveView included.  `heexTarget` renders its
// expressions through its own Elixir expression renderer (`renderExprOverride`
// / `renderTextContentOverride`, over `heex-walker-core.ts`) and the
// primitives whose LiveView wiring the shared emitters do not model (forms, the
// table, uploads, modals, charts) through whole-primitive overrides; the walk
// itself, and every other primitive, is the shared core's:
//
//   - `src/generator/react/walker/tsx-target.ts`         → `tsxTarget`
//   - `src/generator/vue/walker/vue-target.ts`           → `vueTarget`
//   - `src/generator/svelte/walker/svelte-target.ts`     → `svelteTarget`
//   - `src/generator/angular/walker/angular-target.ts`   → `angularTarget`
//   - `src/generator/feliz/feliz-target.ts`              → `felizTarget` (F#)
//   - `src/generator/flutter/flutter-target.ts`          → `flutterTarget` (Dart)
//   - `src/generator/elixir/heex-target.ts`              → `heexTarget`
//
// All validate the interface end-to-end through the cross-target
// conformance test.
//
// SCOPE.  The contract covers the CROSS-FRAMEWORK seams a new frontend
// must implement to reuse the shared walker core: the lowering seams above,
// the markup seams (comments, conditional children, the style attribute,
// text escaping — where Svelte, Angular, F# and Dart diverge from JSX), and
// the feature seams for stores, variant-match, collection ops and their
// lambdas (`renderCollectionOp` / `exprLambda`), event and named handlers
// (`renderEventHandler` / `renderNamedHandler`), user components
// (`renderUserComponent`), the interactive table and i18n.  Most seams are
// OPTIONAL, so a frontend that has not ported one still typechecks and fails
// LOUD at the unimplemented seam rather than silently dropping the construct.
// Count the interface, not this header.
//
// Out of scope deliberately:
//
//   - Position-dependent `this` rendering (`@record` in template position,
//     `socket.assigns.record` in a handler) — a HEEx oddity its expression
//     renderer handles; the JSX-family frameworks render `this` the same everywhere.
//   - Toast / put_flash — a framework-private rendering surface.
//
// Adding either to `WalkerTarget` would extend the interface for no
// new-frontend benefit: shared semantics live in the IR + walker core, and
// framework-flavoured emission stays in framework-flavoured code.
// ---------------------------------------------------------------------------

import type { ExprIR, LiteralKind, StateFieldIR, TypeIR } from "../../ir/types/loom-ir.js";
import type { FrontendAxes } from "../../util/frontend-axes.js";
import type { DataAccess } from "./data-access.js";
import type { WalkContext } from "./walker-core.js";

/** Discriminator: where in the emitted module the walker is currently
 *  rendering.  Drives state-reference syntax — HEEx differentiates
 *  template position (`@step`) from handler position
 *  (`socket.assigns.step`).  TSX renders identically in both. */
export type RenderPosition = "template" | "handler";

/** Discriminator: the KIND of slot a walked child lands in.
 *
 *  - `"children"` — the child is one element of a container's children
 *    SEQUENCE (`Stack { … }`'s positionals, a `Grid`'s cells).  A target
 *    whose children slot is a real list/array literal may SPLICE there:
 *    TSX/Vue/Svelte emit adjacent siblings, Feliz `yield!`s into the
 *    `prop.children [ … ]` list, Flutter spreads with `...`.
 *  - `"value"` — the child is the WHOLE of a single-expression slot: a
 *    `QueryView` branch (`data:` / `loading:` / `error:` / `empty:`), a
 *    `match` arm, a ternary branch, a table cell body, the page body root.
 *    Exactly ONE value is admissible there, so a splice is a syntax error
 *    in the expression languages — a bare `yield!` outside a list/seq
 *    expression is F# FS0747, and a Dart `...` spread outside a collection
 *    literal does not parse.
 *
 *  The markup targets (TSX, Vue, Svelte, Angular) do not read this: their
 *  own emitters already normalise a spliced child in expression position
 *  (React's `wrapMultiRoot` fragment).  It exists so a target that CANNOT
 *  splice in a value slot can answer per slot instead of guessing from the
 *  shape of a string.
 *
 *  **`"value"` is the DEFAULT everywhere this is optional, and `"children"`
 *  is the opt-in.**  The distinction fails CLOSED on purpose.  Getting it
 *  wrong is asymmetric: a value slot that splices does not compile (FS0747 /
 *  a Dart parse error) and `ddd parse` reports nothing, while a children
 *  sequence that declines to splice emits a redundant `React.fragment` /
 *  `Column` wrapper around a list that still renders.  One is the silent
 *  class this discriminator exists to close; the other is a cosmetic wrapper.
 *  So a site that forgets to say which slot it is gets the answer that is
 *  always VALID, and `child-slot-ratchet.test.ts` pins the `"children"`
 *  opt-ins so growing the splice-admissible set stays a reviewed decision.
 *  An explicit `"value"` argument is therefore never load-bearing — it is
 *  documentation at a site where the reader would otherwise have to go
 *  looking. */
export type ChildSlot = "children" | "value";

/** A child scope the shared core opens while walking: the per-item body of a
 *  row-rendering primitive (`For`), or one arm of a markup `match`
 *  (`index === match.arms.length` is the fallback arm).  Handed to
 *  {@link WalkerTarget.scopeSink} so a target that keeps its own per-scope
 *  state in the sink can derive the child's. */
export type WalkScope =
  | { readonly kind: "row"; readonly param: string; readonly collection: ExprIR }
  | {
      readonly kind: "match-arm";
      readonly match: ExprIR & { kind: "match" };
      readonly index: number;
    }
  | {
      readonly kind: "query-data";
      readonly query: ExprIR & { kind: "call" };
      readonly param: string;
    }
  /** A `Tabs` group about to walk its panels.  A target that numbers groups in
   *  document order takes the group's number here, before a nested group
   *  inside one of its panels takes a later one. */
  | { readonly kind: "tab-group"; readonly tabs: ExprIR & { kind: "call" } };

/** An event handler a use site binds: an inline lambda, a named page
 *  `action`, a store action, or a controlled input's write-back (see
 *  {@link WalkerTarget.bindEventHandler}). */
export type EventHandlerSource =
  | { readonly kind: "lambda"; readonly lambda: ExprIR & { kind: "lambda" } }
  | { readonly kind: "action"; readonly actionName: string }
  | { readonly kind: "store-action"; readonly storeName: string; readonly actionName: string }
  | {
      /** A controlled input's write-back into the page-state field it binds. */
      readonly kind: "input";
      readonly stateName: string;
      readonly control: InputControl;
    };

/** The control a `bind:` input renders. */
export type InputControl = "text" | "number" | "password" | "textarea" | "select" | "checkbox";

/** A `QueryView` the target binds itself (see {@link WalkerTarget.bindQueryView}). */
export interface QueryViewSpec {
  /** The `QueryView { … }` call. */
  readonly call: ExprIR & { kind: "call" };
  /** Its `of:` read. */
  readonly of: ExprIR;
}

/** What a target-bound `QueryView` reads: the expression its loading / error /
 *  empty / data ladder tests, and the read's shape. */
export interface QueryViewRead {
  readonly readExpr: string;
  readonly single: boolean;
  readonly paged: boolean;
}

/** A state field reference — produced by the walker when it
 *  encounters a `LooseName` resolving to a state field declared in
 *  the enclosing `state { ... }` block. */
/** The search box's two user-visible strings, already localized by the shared
 *  Table primitive: complete attribute fragments (no leading space) for the
 *  markup targets, target-native expressions for Feliz and Flutter. */
export interface FilterInputLabels {
  readonly placeholderAttr: string;
  readonly ariaAttr: string;
  readonly placeholderValue: string;
  readonly ariaValue: string;
}

export interface StateRef {
  field: StateFieldIR;
  /** Local name as written in source (matches `field.name`). */
  name: string;
}

/** The data a target needs to render a sortable `Table` column header
 *  (the `renderSortableHeader` seam). */
export interface SortableHeaderSpec {
  /** Already-escaped header content (the column's display label) — under i18n
   *  the already-rendered interpolation of the translation call (`{t(…)}`),
   *  which the four JSX/markup targets splice into the button exactly as they
   *  splice the raw text (the `columnHeader` slot). */
  header: string;
  /** The header as a target-native TRANSLATION expression (`t("page.…", "Job
   *  Name")`), or `undefined` when there is nothing to translate — i18n off, or
   *  a dynamic header with no source string (the `columnHeader` slot).
   *
   *  Every target renders the header as the sort button's CONTENT, but they
   *  disagree on what content is: the four JSX/markup targets splice markup and
   *  need the interpolated form, while Feliz and Flutter splice a STRING into
   *  their own syntax (`prop.text ("…" + arrow)`, `Text('…')`) and need the bare
   *  expression.  Handing both keeps the i18n-off path byte-identical: a target
   *  that ignores this field emits its plain header unchanged. */
  headerValue?: string;
  /** Row property this column sorts by (`"name"`, `"id"`, …). */
  field: string;
  /** Page-state field holding the active sort column. */
  sortKey: StateRef;
  /** Page-state field holding the active direction (`"asc"` / `"desc"`). */
  sortDir: StateRef;
  /** The tag of the shared `SortHeader` component (`react/sort-header.ts`), which
   *  the reference frontend and pack render instead of the button written out. */
  component?: string;
}

/** What a target needs to sort a `Table`'s rows client-side (the
 *  `renderSortedRows` seam).
 *
 *  `columns` is the load-bearing field for a STATICALLY-TYPED target.  The sort
 *  key is a RUNTIME string, so JS just indexes (`row[sortKey]`) — but F# and
 *  Dart records cannot be indexed by a runtime string, so those targets have to
 *  emit a `match` over the key with one arm per sortable column.  That needs
 *  the column list; without it the seam is unimplementable off the JSX family
 *  however the rest of the Table behaves. */
export interface SortedRowsSpec {
  /** The rows expression to sort, AFTER any filter. */
  rowsExpr: string;
  /** Page-state field holding the active sort column. */
  sortKey: StateRef;
  /** Page-state field holding the active direction (`"asc"` / `"desc"`). */
  sortDir: StateRef;
  /** The `field:` of every `sortable:` column, in declaration order — the exact
   *  set of values `sortKey` can hold.  A target that indexes at runtime (all
   *  four JSX targets) ignores it. */
  columns: readonly string[];
  /** The subset of `columns` whose field is `money` — the one primitive a
   *  target may not hold as a comparable number.  On Flutter money is the wire
   *  STRING, so a text comparison there sorts `'10.0000'` BEFORE
   *  `'9.0000'`; that target compares these columns through its money runtime
   *  instead.  Resolved from the row aggregate the enclosing `QueryView`
   *  recorded — the same lookup `DataGrid`'s `numericSort` makes
   *  (`shared/row-field-type.ts`), since a page body carries no member types.
   *  A target whose sort is already value-correct ignores it, so the JSX family
   *  and Feliz stay byte-identical. */
  moneyColumns: readonly string[];
}

/** What a target needs to filter a `Table`'s rows client-side (the
 *  `renderFilteredRows` seam).
 *
 *  `columns` is here for the same reason it is on `SortedRowsSpec`: JS reads
 *  every row value generically (`Object.values(row)`), but an F# or Dart record
 *  has no runtime value enumeration Fable/Dart can rely on, so a statically-
 *  typed target has to name the fields it searches.  It searches the columns
 *  the table actually DISPLAYS — a narrower set than `Object.values`, which is
 *  a deliberate, documented divergence rather than a silent one. */
export interface FilteredRowsSpec {
  /** The bound rows expression to filter, BEFORE sort/slice. */
  rowsExpr: string;
  /** Page-state field holding the search query. */
  filter: StateRef;
  /** The field of every column whose accessor resolves to a simple member, in
   *  declaration order.  A target that enumerates row values at runtime (all
   *  four JSX targets) ignores it. */
  columns: readonly string[];
}

/** A member read off a paged query's `data:` binding (`rows.items`,
 *  `rows.totalPages`) — the input to `renderPagedEnvelopeMember`. */
/** The one member READ the walker is about to emit, handed to
 *  {@link WalkerTarget.renderMemberRead}.
 *
 *  `receiverExpr` + `ctx` are the ESCAPE HATCH for a receiver the IR failed to
 *  type: an aggregate-rooted api read (`Project.byId(id)`) falls through
 *  `memberType`'s default, so `receiverType` on the next member reads `string`
 *  rather than the record.  A target that needs the truth (Angular and Svelte
 *  null-guard an optional field's read) re-resolves the field off the walk
 *  context; every other target ignores both and behaves exactly as before. */
/** The three holes {@link WalkerTarget.renderOptionalSplit} fills in.  The
 *  target supplies the fourth — the absent arm — because a "render nothing
 *  here" placeholder has no cross-language spelling. */
export interface OptionalSplitSpec {
  /** The rendered OPTIONAL expression to test (`row.lastKnownLocation`). */
  value: string;
  /** The local the target must bind the unwrapped value to.  `present` was
   *  already rendered against this exact name, so the target may not choose
   *  its own. */
  bound: string;
  /** Markup for the present case, already rendered over `bound`. */
  present: string;
}

/** What {@link WalkerTarget.renderRefLabelWrap} needs to label an `IdLink`
 *  with the referenced record's `display` instead of its truncated id. */
export interface RefLabelSpec {
  /** The referenced aggregate's collection route RELATIVE to the api base,
   *  with a trailing slash (`/projects/`) — the same `routeSegmentFor(<Agg>)`
   *  tag every frontend's by-id read already GETs. */
  apiPath: string;
  /** The rendered id expression the link points at (`row.project`). */
  idExpr: string;
}

/** The two halves a target wraps around a pack's id-link label.  Whatever the
 *  pack renders between them (its truncated-id `IdValue` / `shortId` / `Text`)
 *  becomes the FALLBACK the child shows while loading, on error, or when the
 *  record carries no `display`. */
export interface RefLabelWrap {
  open: string;
  close: string;
}

export interface MemberReadSpec {
  /** The already-rendered receiver. */
  receiver: string;
  member: string;
  receiverType: TypeIR | undefined;
  memberType: TypeIR | undefined;
  /** The un-rendered receiver node — lets a target resolve what the IR's
   *  placeholder type hides. */
  receiverExpr?: ExprIR;
  /** The active walk context (aggregate / api-param / workflow registries). */
  ctx?: WalkContext;
}

export interface PagedEnvelopeMemberSpec {
  /** The member being read (`"items"` / `"totalPages"`). */
  member: string;
  /** The already-emitted binding the member is read off (`allOrders`). */
  binding: string;
  /** The query handle that produced the binding — the Feliz Model field
   *  (`AllOrders`), the JSX hook var.  Lets the target name a sibling of the
   *  read rather than a member of the binding. */
  handle: string;
}

/** The data a target needs to render a pager control below a paged `Table`
 *  (the `renderPager` seam). */
export interface PagerSpec {
  /** Page-state field holding the current 1-based page number. */
  page: StateRef;
  /** Already-rendered expression for the total page COUNT — drives the
   *  "Page N of M" label and disables "Next" on the last page (`page >= M`).
   *  Client mode passes `Math.max(1, Math.ceil(rows.length / pageSize))`;
   *  server mode passes the envelope's `totalPages`.  Always ≥ 1. */
  totalPagesExpr: string;
  /** The pager's three user-visible strings, already resolved against the
   *  active i18n decision — see {@link PagerChrome}. */
  chrome: PagerChrome;
}

/** The pack chrome a pager renders, pre-resolved by `primitives/table.ts`.
 *
 *  "Prev" / "Next" / "Page N of M" arrive here already decided — under i18n a
 *  `t()` binding keyed to the shared `chrome.*` catalog, otherwise raw English.
 *  A target that spelled them as literals inside its markup string would make
 *  them the one class of user-visible text no locale can reach.
 *
 *  TWO forms of each, and the split is the one D-I18N-ATTR already draws: the
 *  four JSX/markup targets splice a rendered FRAGMENT, while Feliz and Flutter
 *  build props and need a VALUE in their own language.  The counter is a
 *  FUNCTION of its two holes rather than a finished string, because only the
 *  target knows how to spell the page read (`page` vs `page()` vs `model.Page`)
 *  and, on Feliz, binds the page count to a local first. */
/** One piece of an ICU message cut at its holes: either raw
 *  source-language TEXT (unescaped — the target escapes it for its own string
 *  body) or an already-rendered EXPRESSION whose value is spliced in. */
export type StringPart = { readonly text: string } | { readonly expr: string };

export interface PagerChrome {
  /** "Prev" in markup text position. */
  prevText: string;
  /** "Next" in markup text position. */
  nextText: string;
  /** "Page {n} of {m}" in markup text position, around the target's own
   *  expressions for the current page and the page count. */
  pageOfText(page: string, pages: string): string;
  /** "Prev" as a target-native expression. */
  prevValue: string;
  /** "Next" as a target-native expression. */
  nextValue: string;
  /** The counter as a target-native expression, or `undefined` with i18n off —
   *  no seam spells string CONCATENATION, so a procedural target keeps its own
   *  sentence as the fallback rather than having one reconstructed for it. */
  pageOfValue(page: string, pages: string): string | undefined;
}

/** What a target needs to build the CLIENT-side page window under a paged
 *  `Table` (the `renderClientPaging` seam).
 *
 *  The arithmetic is a seam with the JS form as its default.  Building the
 *  window generically in `primitives/table.ts` with literal JavaScript
 *  (`.slice(…)`, `Math.max`, `Math.ceil`, `.length`) works for the four JSX
 *  targets, which share JS, but is not source the F# and Dart targets can host
 *  — client paging would be structurally unreachable for them no matter what
 *  `renderPager` did. */
/** What a target needs to build the plotted-data expression under a `Chart`
 *  (the `renderChartData` seam).  The `of:` read is already
 *  rendered; what differs per target is only how rows are reached and how the
 *  series is coerced to a number. */
export interface ChartDataSpec {
  /** The already-rendered `of:` projection read — a JSX query-hook variable, a
   *  Feliz `Remote<'T list>` Model field, a Flutter provider read. */
  queryExpr: string;
  /** The rows of a JSX query hook, `[]` until they arrive. */
  rowsExpr: string;
  /** Row field the category axis keys on (`x: r => r.status` → `"status"`). */
  dataKey: string;
  /** Wraps a row's category value in the text the axis shows for it (the live
   *  frontend's enum labels); absent, the value stands as it is. */
  labelOf?: (value: string) => string;
  /** Row field the series plots (`y: r => r.revenue` → `"revenue"`). */
  seriesField: string;
}

export interface ClientPagingSpec {
  /** The rows expression AFTER any filter/sort, BEFORE windowing.  Its element
   *  count is the pager's pre-slice total (neither transform changes count). */
  rowsExpr: string;
  /** The raw bound rows, before filter/sort.  May be nullish, so the default
   *  JS form guards it; used only when `rowsTransformed` is false. */
  boundRowsExpr: string;
  /** True when filter or sort already ran, so `rowsExpr` is a non-null array
   *  and needs no nullish guard — a redundant guard on a never-nullish operand
   *  is a strict-Angular error (TS2869). */
  rowsTransformed: boolean;
  /** Page-state field holding the current 1-based page number. */
  page: StateRef;
  /** Rows per page (the `Table`'s `pageSize:`, default 10). */
  pageSize: number;
  /** The page-state read, already rendered through `renderStateRead`. */
  pageRead: string;
}

/** The two expressions client paging produces: the windowed rows the table
 *  renders, and the total page COUNT the pager labels and clamps against. */
export interface ClientPagingResult {
  rowsExpr: string;
  totalPagesExpr: string;
}

/** One resolved `DataGrid` column, framework-neutral.
 *
 *  `accessorKey` and `cell` are mutually exclusive: a simple member accessor
 *  (`o => o.sku`) becomes a TanStack `accessorKey` — which is what makes
 *  sorting and filtering work without a custom comparator — while anything
 *  richer (a formatting call, a nested primitive) carries already-rendered
 *  target markup instead.  A column with no `accessorKey` cannot be sorted or
 *  filtered BY VALUE, so `sortable`/`filterable` are already forced off here
 *  rather than emitted and silently ignored by TanStack. */
export interface DataGridColumn {
  /** Stable column id — also the TanStack `accessorKey` for a simple field. */
  id: string;
  /** Header label, already escaped for the target. */
  header: string;
  /** The header as a target-native TRANSLATION expression (`t("page.…", "Job
   *  Name")`), or `undefined` when there is nothing to translate — i18n off, or
   *  a dynamic header (the `columnHeader` slot).
   *
   *  A grid header is a VALUE inside a TanStack-shaped column definition, not
   *  markup, so every child renderer spells it `header: <value>` and reads this
   *  in preference to quoting {@link header}.  `undefined` keeps each renderer's
   *  own quoting, which is what makes the i18n-off output byte-identical. */
  headerValue?: string;
  /** Row field this column reads, when the accessor is a simple member. */
  accessorKey?: string;
  /** Already-rendered target markup for a non-trivial accessor, with the row
   *  bound to `row`.  Mutually exclusive with `accessorKey`. */
  cell?: string;
  sortable: boolean;
  filterable: boolean;
  /** True when this column's runtime value is a DECIMAL-LIKE OBJECT rather than
   *  a JS primitive — a `money` or `decimal` field.
   *
   *  Every frontend parses those into an object wrapper (the JSX DTOs into
   *  `decimal.js`'s `Decimal`, Feliz into Fable's), and both wrappers'
   *  `valueOf()` returns a STRING.  TanStack's default comparator is `a < b`,
   *  so a money column sorted ascending comes out `[10, 100, 9]` — lexicographic
   *  order over the decimal string, on all five frontends alike.  A column
   *  flagged here gets an explicit numeric `sortingFn` instead.
   *
   *  Set only for a SORTABLE `accessorKey` column: a computed cell has no value
   *  to compare, and an unsortable column never reaches a comparator. */
  numericSort?: boolean;
}

/** Everything a target needs to build a `DataGrid`'s child component
 *  (the `renderDataGridChild` seam). */
export interface DataGridSpec {
  /** PascalCase component name, derived from `testid:` or a per-page
   *  sequence (`CustomersGrid`). */
  componentName: string;
  columns: readonly DataGridColumn[];
  /** Already-rendered expression for the bound row collection. */
  rowsExpr: string;
  multiSort: boolean;
  columnVisibility: boolean;
  /** True when ANY column asked to be filtered — turns the per-column filter
   *  row on.  A grid with no filterable column emits no filter state and no
   *  filtered row model. */
  anyFilterable: boolean;
  pageSize: number;
  /** Page-state field bound to `selection:`, when row selection is on.  The
   *  page owns a `string[]` of selected row ids; the child owns TanStack's
   *  selection map and reports ids back through it. */
  selection?: string;
  /** `data-testid` attribute string for the grid root, or `""`. */
  testidAttr: string;
  /** The row-selection checkboxes' accessible names — complete
   *  `aria-label` attribute fragments, no leading space, already resolved
   *  against this walk's i18n decision.  Empty strings when the grid renders no
   *  selection column, which is also when no target reads them.
   *
   *  On the SPEC rather than the pack render context because every target emits
   *  this column itself: React in its column defs, the others in the header /
   *  cell fragments they splice into the pack's table. */
  selectAllRowsAria: string;
  selectRowAria: string;
  /** The same two as target-native VALUES, for the procedural pack that builds
   *  props instead of markup (Feliz's `prop.ariaLabel`). */
  selectAllRowsAriaValue: string;
  selectRowAriaValue: string;
  /** Render the active design pack's grid body (`primitive-data-grid`).
   *
   *  A callback rather than a rendered string because the extra template
   *  context is TARGET-specific: React's column defs carry the cell renderers,
   *  so its packs need none, while Vue's cells must render in the template
   *  (a `cell` function would have to return VNodes, and the walker produces
   *  markup) — so the Vue target passes walker-built header/cell fragments in.
   *  The shared keys (`hasFilters`, `hasColumnVisibility`, `hasSelection`,
   *  `testidAttr`) are supplied for every target.
   *
   *  Renders ONLY — it does not register the pack's declared imports, because
   *  where they belong depends on where the body lands.  React's body is inside
   *  the page's file, so its imports join the page's block; Vue's is inside the
   *  sibling SFC, and putting them on the page would import components the page
   *  never uses (and, under `noUnusedLocals`, fail to compile).  Each target
   *  places `packImports` itself. */
  renderBody(extra?: Record<string, unknown>): string;
  /** The pack's declared `imports["primitive-data-grid"]` entries, for the
   *  target to place wherever the rendered body lands. */
  packImports: readonly { from: string; named: readonly string[] }[];
  /** Imports the COMPUTED-CELL walks registered — everything
   *  `Column("Tier", o => EnumBadge { o.tier })` needed to render: the pack
   *  component (`Badge` from `flowbite-svelte`) and any `lib/format` helper
   *  (`formatDateTime`) its markup calls.
   *
   *  Separate from `packImports` because these are discovered by WALKING, not
   *  declared by the manifest, and because they follow the cell markup rather
   *  than the grid chrome.  On a target that hoists the child into its own FILE
   *  (Vue / Svelte / Angular) the cell markup leaves the page, so the imports
   *  the walk parked on the page's import map are in the wrong file — the
   *  component references `Badge` and `formatDateTime` that nothing imported,
   *  which is a runtime `ReferenceError` (Svelte) or a compile failure, and is
   *  invisible to every structural test because the page still looks correct.
   *  React and Feliz ignore this: their cell markup stays in the page's own
   *  module, where the walk already put the imports. */
  cellImports: readonly { from: string; named: readonly string[] }[];
}

/** What a target returns for a `DataGrid` — where the child component lives,
 *  and how the page reaches it.
 *
 *  The two shapes are not a style choice.  TSX can declare a second component
 *  in the page's own file (`moduleDecl`), but a Vue SFC and a `.svelte` file
 *  hold exactly ONE component each, so those targets must return a whole
 *  sibling `file`, and reach it with an import returned as their `moduleDecl`
 *  (ESM imports hoist, so a `<script setup>` block may carry one anywhere). */
export interface DataGridChild {
  /** Module-scope declaration spliced into the PAGE's file, between the import
   *  block and the page component (TSX). */
  moduleDecl?: string;
  /** A whole sibling component file — path relative to the project root. */
  file?: { path: string; content: string };
  /** Call-site markup the page renders in place of the `DataGrid(...)` call. */
  callSite: string;
}

/** A single API call site detected by the walker — the
 *  `Sales.Customer.create.mutate(args)` shape.  Carries the
 *  resolved api-handle / aggregate / op so the target can produce
 *  framework-correct output:
 *    TSX: hoist `useCreateCustomer()` at page top, rewrite call to
 *         `customerCreate.mutate(args)`.
 *    HEEx: emit `MyApp.Sales.create_customer!(args)` inline; no
 *          hoisting — LiveView reads in `mount/3` / `handle_event`. */
export interface ApiCallSite {
  /** The api the read names (e.g. "SalesApi"). */
  apiHandle: string;
  /** The aggregate accessed off the api handle (e.g. "Customer"). */
  aggregateName: string;
  /** The operation invoked (`create` / `update` / `delete` / `all`
   *  / `byId` / a custom finder name). */
  operation: string;
  /** Whether this is a read (`all`/`byId`/finder) or a mutation
   *  (`create`/`update`/`delete`/operation).  Drives hook choice. */
  kind: "query" | "mutation";
  /** Argument expressions, in source order.  Empty for `.all`. */
  args: ExprIR[];
  /** Pre-resolved hook variable name — when present, the target's
   *  hoisting uses this verbatim instead of recomputing from
   *  aggregate+op.  Required for shapes the formula can't capture
   *  (e.g. View hooks: `<viewCamel>View` is not aggregate-shaped). */
  varName?: string;
  /** Pre-resolved hook function name — same escape hatch as varName. */
  hookName?: string;
  /** Pre-rendered argument strings (the walker had a WalkContext at
   *  the time the args were detected; the target consumes the
   *  rendered list directly so refs to params/state propagate
   *  through the walker's `usedParams` / `usesState` side-effects). */
  argsRendered?: readonly string[];
}

/** One discriminant arm of a `variant-match` (async-actions-and-effects.md
 *  Stage 2).  The shared walker-core pre-renders each arm's body and resolves
 *  its wire tag; the target only assembles the framework-shaped `case`. */
export interface VariantMatchArm {
  /** The variant's wire discriminator (`variantTag(varType)`) — the value the
   *  discriminant `switch (result.type)` matches on (`"Order"`, `"Failed"`). */
  tag: string;
  /** The narrowed local the arm binds to the matched result
   *  (`Placed o => …` → `o`), or undefined for an unbound arm.  React emits
   *  `const <binding> = result;` at the top of the `case`. */
  binding?: string;
  /** The arm's already-rendered body statements (each `;`-terminated, via the
   *  shared `emitStmt` — state writes / navigate / …). */
  body: readonly string[];
  /** The variant crosses as `{ type, value }`: the binding is its `value`. */
  carried?: true;
}

/** Everything the shared walker-core resolves for a `variant-match` StmtIR —
 *  the async envelope + discriminant `switch` a frontend action body needs to
 *  handle the `or`-union Result of an awaited remote op
 *  (async-actions-and-effects.md Stage 2).  The framework-neutral work
 *  (detecting the awaited subject's mutation hook, classifying the error
 *  variant, pre-rendering every arm body) lives in walker-core; the target
 *  supplies only the framework-shaped skeleton. */
export interface VariantMatchSpec {
  /** The hoisted mutation-hook local (`orderPlaceOrder`) whose `mutateAsync`
   *  runs the awaited op.  walker-core registered it for hoisting; empty string
   *  when the subject was not a detected remote mutation (the target then has
   *  no mutation to await — a degenerate case it may render as a comment). */
  mutationVar: string;
  /** Already-rendered arguments spliced into `<mutationVar>.mutateAsync(<args>)`
   *  — the op's request payload built from the awaited call's args (or `{}`). */
  mutateArgs: string;
  /** What the write is about, for a target that sends it through a draft
   *  (`<mutationVar>.press(<mutateTarget>).send(<mutateArgs>)`). */
  mutateTarget?: string;
  /** The op's `or`-union response type name (`PlaceOrderOrderResponse`) — the
   *  discriminated union the frontend api-module emits, which the page-shell has
   *  been told to import.  A statically-typed target (TSX) annotates `result`
   *  with it so the `switch` narrows each arm cleanly; undefined when the
   *  subject wasn't a resolvable remote op (the target types `result` loosely). */
  resultType?: string;
  /** The discriminant arms, in source order. */
  arms: readonly VariantMatchArm[];
  /** The union's error variants, in source order — each `{ tag, uri }` pairing a
   *  wire tag with the RFC-7807 ProblemDetails `type` URI the backend stamps for
   *  it.  Present (length ≥ 1) ⇒ the target reifies a caught `ApiError` back into
   *  the variant: with one error it re-stamps the known tag; with N it maps the
   *  caught `type` URI to the matching tag (the tag is clobbered to the URI on the
   *  wire, but the fields survive).  Empty/undefined ⇒ no error variant, nothing
   *  to reify (the try/catch is omitted). */
  errorVariants?: readonly {
    tag: string;
    uri: string;
    /** The error declares a field named like a member of the problem body
     *  (`title`), which the body holds under `params` alone. */
    hidesField?: true;
  }[];
  /** Pre-rendered `else`-arm body statements (the `match … { … else => … }`
   *  fallthrough), or undefined when the source had no `else`. */
  elseBody?: readonly string[];
  /** The operation answers nothing: the `Ok` arm's statements, run when the
   *  write succeeds, and `elseBody` when it is refused.  No result is read. */
  okBody?: readonly string[];
  /** The write answers one plain value: the arm binds it, at `path` on what the
   *  mutation answers.  `absent`: the value may be missing, which `else`
   *  answers. */
  answer?: { path: string; absent: boolean };
  /** The ui takes new rendering: an arm runs only for the failure it names. */
  live?: boolean;
  /** How the file spells the class a failed call throws (`ApiError`). */
  apiError?: string;
  /** … the function that shows a refusal in a toast. */
  refusalToast?: string;
  /** … the class of an error about an earlier save. */
  earlierSave?: string;
}

/** The binding a target makes for one data access a body performs, produced by
 *  `WalkerTarget.bindDataAccess`.  `varName` is the name the body's access
 *  site reads; the remaining fields are what the target's own shell needs to
 *  declare the binding (a client-state target: the query / mutation factory
 *  to import and call; a server-session target: the in-process call itself,
 *  with nothing to import). */
export interface DataBinding {
  /** Local variable name in the generated file
   *  (e.g. `customerCreate`, `activeOrdersView`). */
  varName: string;
  /** Hook function name to import + call
   *  (e.g. `useCreateCustomer`, `useActiveOrdersView`). */
  hookName: string;
  /** Module-relative import path
   *  (e.g. `../api/customer`, `../api/workflows`). */
  importFrom: string;
  /** Pre-rendered argument strings for parameterised hooks
   *  (`useCustomerById(id)`).  Empty for paramless reads. */
  argsRendered: readonly string[];
  /** True for a parameterised `find` query (object-shaped filter arg).
   *  Reactive-framework targets (Vue) wrap the arg in a getter so the
   *  query live-refetches when a bound filter input changes; React
   *  ignores it (re-render passes fresh args every render). */
  reactiveQuery?: boolean;
  /** What the page as a whole does about this read (`noteWait`).  `"answer"`: it
   *  is shown once the read has answered, because an action uses the answer.
   *  `"failure"`: it is shown at once, and a failed read shows its message in the
   *  page's place, because no element tests for one. */
  waits?: "answer" | "failure";
  /** The page tests whether the read failed (`order.error != null`). */
  testsFailure?: true;
}

/** One call into the generated translation runtime, handed to the
 *  optional `renderTranslate` seam.  `key` is the D-I18N-KEY content hash
 *  (`page.<Page>.<role>.<hash>`), identical to the catalog entry; `message` is
 *  the SOURCE-language default (the fallback when the active locale carries no
 *  entry, and the string the ICU engine formats); `values` carries one entry per
 *  interpolation hole, already rendered in the target's expression language. */
export interface TranslateSpec {
  key: string;
  message: string;
  values?: ReadonlyArray<{ name: string; expr: string }>;
  /** The runtime function's name, on the JS frontends. */
  fn?: string;
}

/** Per-target lowering interface.  An implementation is selected by
 *  the deployable's framework: `tsxTarget` for `react`/`static`,
 *  `heexTarget` for `phoenixLiveView`. */
/** Why an interpolated value may be absent (`WalkerTarget.renderInterpolation`). */
export type InterpolationAbsence = "value" | "path";

export interface WalkerTarget {
  /** Framework discriminator — informational; matches the IR's
   *  `DeployableIR.uiFramework` value (`"react"` / `"phoenixLiveView"`). */
  readonly framework: string;

  /** Where this target keeps page state, where its handlers sit, and the data
   *  access that follows (`src/util/frontend-axes.ts`).  Behaviour that
   *  depends on either property reads these, never `framework`. */
  readonly axes: FrontendAxes;

  // --- State seam ---------------------------------------------------------

  /** Render a read of `state.<field>` at the given position.  TSX
   *  returns `step`; HEEx returns `@step` (template) or
   *  `socket.assigns.step` (handler). */
  renderStateRead(ref: StateRef, position: RenderPosition): string;

  /** Render a read of a `derived <name>: T = expr` binding.  Optional: a target
   *  that leaves it undefined falls back to `renderStateRead`, which is right
   *  wherever a derived binding is spelled exactly like a state cell (the JSX
   *  frontends hoist both as plain locals / computed refs, HEEx assigns both).
   *
   *  It is NOT right where the state idiom names a container the derived value
   *  does not live in: Flutter reads state off the Riverpod model (`state.<f>`)
   *  and Feliz off the Elmish Model (`model.<F>`), while a derived binding on
   *  those targets is a plain in-scope binding (a class getter / an F# `let`).
   *  Both therefore override this to the bare name — without it a
   *  `derived`-bearing user component could not be emitted at all, because its
   *  body would name a Model field nothing declares. */
  renderDerivedRead?(ref: StateRef, position: RenderPosition): string;

  /** Render a `currentUser.<claim>` access in a body expression (D-AUTH-OIDC,
   *  the read-side of the auth gate) — the whole member access, since the
   *  session user may be loosely / optionally bound.  Entering the seam sets
   *  `usesCurrentUser`, which is what makes the page / component shell bind the
   *  session user; a target that leaves it undefined falls through to the
   *  plain member emit, whose `current-user` receiver renders as the
   *  `unresolved` sentinel.  The JSX frontends read the shell-bound
   *  `currentUser` local (Angular: the `this.currentUser` getter over the
   *  injected `SessionService`).  Feliz binds the decoded claims on the
   *  Model (`model.CurrentUser : CurrentUser option`), so it renders an
   *  option-match against the pascal-cased record field.  `memberType` is the
   *  claim's declared type (for the None-branch zero value). */
  renderCurrentUserAccess?(field: string, memberType: TypeIR): string;

  /** The function that writes the state cell `name`, handed to a pack's inputs as `setter`.
   *  `set<Name>` unless the target spells it otherwise. */
  stateSetter?(name: string): string;

  /** Render a write to `state.<field>` from a `state.field := <expr>`
   *  statement encountered inside a block-body lambda.  TSX returns
   *  the React setter call (`setStep(value)`); HEEx returns the
   *  `assign(socket, :step, value)` form.  `value` is already
   *  rendered via `renderExpression`. */
  renderStateWrite(ref: StateRef, value: string): string;

  /** The value a state has while an action runs, for a state planned as a cell
   *  (`state-now.ts`). */
  renderStateNow?(name: string): string;

  /** A change of a state from its own current value, bound to the state's name
   *  in `value`. */
  renderStateUpdate?(name: string, value: string): string;

  /** The value a store's field has while an action runs. */
  renderStoreFieldNow?(ref: { storeName: string; field: string }): string;

  /** Render a write to a MULTI-SEGMENT state target (`order.shipping.zip
   *  := v`, `cart.items += x`).  `segments` is the full dotted path (its
   *  root is a `state` field); `valueJs` is the already-rendered RHS.
   *  React state is immutable, so TSX builds a nested-spread update +
   *  setter (`setOrder({ ...order, shipping: { ...order.shipping, zip: v }})`);
   *  Vue refs and Svelte `$state` are mutated in place
   *  (`order.shipping.zip = v`).  Single-segment writes go through
   *  `renderStateWrite`; HEEx writes state in hoisted `handle_event` clauses
   *  and never reaches this seam. */
  renderNestedStateWrite(segments: readonly string[], valueJs: string): string;

  // --- Data-access seam ---------------------------------------------------

  /** Bind one data access the body performs (`DataAccess`, produced by
   *  `data-access.ts::detectDataAccess`).  A client-state target names its
   *  query / mutation binding (React Query `useCreateCustomer` from
   *  `../api/customer`, a Riverpod provider, an Elmish Model field); a
   *  server-session target names the in-process context call.
   *
   *  `renderArg` is the caller's walker-context-aware expression renderer, so
   *  any param/state refs inside parameterised-query args
   *  (`Customer.byId(id)`) propagate to the walker's `usedParams` /
   *  `usesState` side-effects.  The target invokes it on each entry of
   *  `access.args` in source order, or renders the args through its own
   *  engine when the shared expression renderer is not its language.  `ctx`
   *  is the walk the access belongs to; the shared core always passes it, and
   *  a target that names a module only the walk knows requires it. */
  bindDataAccess(
    access: DataAccess,
    renderArg: (e: ExprIR) => string,
    ctx?: WalkContext,
  ): DataBinding;

  /** Render a data access SITE — what the body writes where it reads.
   *
   *  A client-state target reads its binding's local (`customerCreate`), declared
   *  once per component (see `renderDataBindings`); the surrounding IR walk
   *  emits any chained property access (`.data` / `.mutate(args)` /
   *  `.isPending`) via standard member / method-call rendering.  `call.varName`
   *  carries the binding's name when the shared core renders the site.
   *
   *  A server-session target writes the in-process context call
   *  (`create_customer!(args)`) at the site; nothing is declared per page.
   *
   *  `renderedArgs` is the pre-rendered argument list for a target that
   *  splices it; a var-only target ignores it.  `ctx` is the walk the site
   *  belongs to, for a target whose call names a module only the walk knows. */
  renderApiCall(call: ApiCallSite, renderedArgs: string, ctx?: WalkContext): string;

  /** The per-page declarations of the body's data bindings — TSX returns the
   *  React Query lines (`const customerCreate = useCreateCustomer();`)
   *  emitted at page-component top; a target whose bindings need no
   *  declaration (an Elmish Model field, a LiveView in-process call) returns
   *  an empty array.  Called once per page after the body walk completes. */
  renderDataBindings(uses: ApiCallSite[]): string[];

  /** The error type an awaited data access raises, imported where a
   *  `variant-match` narrows on an error arm.  Absent on a target whose
   *  access raises none the page names. */
  readonly dataErrorType?: { readonly from: string; readonly name: string };

  // --- Match expression seam ----------------------------------------------

  /** Render a `match { arm => expr, ..., else => expr }` expression.
   *  `arms` are pre-rendered (predicate + value strings); `elseArm`
   *  is the `else` branch's pre-rendered value, or undefined.
   *  TSX returns chained ternary (`a ? b : c ? d : fallback`);
   *  HEEx returns a `<%= cond do … end %>` block. */
  renderMatch(
    arms: ReadonlyArray<{ predicate: string; value: string }>,
    elseArm: string | undefined,
  ): string;

  /** Render a `match` whose arms are MARKUP (child position — the
   *  page-metamodel §7 predicate-arms conditional).  TSX wraps the
   *  flat `renderMatch` ternary chain in braces at depth > 0; Vue
   *  renders a structural `<template v-if>` / `v-else-if` / `v-else`
   *  chain (template expressions cannot evaluate to markup); HEEx
   *  renders a `<%= cond do %>` block whose arms are markup. */
  renderMatchChild(
    arms: ReadonlyArray<{ predicate: string; value: string }>,
    elseArm: string | undefined,
    depth: number,
  ): string;

  /** OPTIONAL — the sink a child scope walks under.
   *
   *  The walk's sink is one object shared by every context.  A target whose
   *  per-scope state lives in that sink — what a row variable is, which data
   *  loads an arm's condition gates — returns the child scope's sink here, and
   *  the core walks the scope under it.  Omitted, or `undefined` returned, the
   *  scope walks under the parent's sink, which is what every target that
   *  keeps no per-scope state in the sink wants. */
  scopeSink?(sink: unknown, scope: WalkScope): unknown;

  // --- List-comprehension seam --------------------------------------------

  /** Render a `For { each: <coll>, <item> => <markup> }` list
   *  comprehension in markup-child position.  This is the structural
   *  iteration seam — distinct from the DOMAIN collection ops
   *  (`xs.map(...)` / `xs.sum(...)`) the walker leaves to each
   *  backend's expression renderer; here the per-item lambda body is
   *  MARKUP, so the output topology is framework-shaped exactly like
   *  `renderMatchChild` / `renderConditionalChild`.
   *
   *    TSX:    `coll.map((item, idx) => (<Fragment key={key}>body</Fragment>))`
   *            — brace-wrapped below depth 0 (JSX-child syntax); the
   *            keyed Fragment satisfies `useJsxKeyInIterable` without
   *            wrapping a DOM node.
   *    Vue:    `<template v-for="(item, idx) in coll" :key="key">body</template>`.
   *    Svelte: `{#each coll as item, idx (key)}body{/each}`.
   *
   *  `coll` / `keyExpr` are pre-rendered JS expressions; `itemVar` is
   *  the emitted iteration identifier (the source lambda param);
   *  `indexVar` is the synthesised index identifier — emit it as a
   *  loop binding ONLY when `keyExpr` or `body` references it (unused
   *  bindings trip `noUnusedFunctionParameters` / framework warnings).
   *  `depth` drives indentation and (TSX) the brace wrap.
   *
   *  `emptyBody` (the optional `empty:` arm, pre-rendered markup) is the
   *  fallback when `coll` is empty.  When omitted the output is
   *  byte-identical to the un-`empty:` form; when present each target
   *  reaches for its native idiom — Svelte's `{:else}`, a TSX
   *  `coll.length === 0 ? (emptyBody) : (.map(…))` ternary, a Vue
   *  `v-if="!coll.length"` sibling `<template>`, a HEEx `Enum.empty?/1`
   *  guard around the comprehension.
   *
   *  `slot` says whether the `For` sits in a container's children SEQUENCE
   *  or is the whole of a single-expression slot (see `ChildSlot`).  The
   *  splice-based targets MUST honour it: `yield!` (F#) and `...` (Dart)
   *  are only legal inside a list literal, so a `"value"` slot takes a
   *  single wrapped element instead.  Absent ⇒ `"value"`: the seam fails
   *  closed like every other `ChildSlot` position, so a future primitive
   *  that reaches for `renderForEach` directly and forgets the argument
   *  gets a wrapper rather than an app that will not build. */
  renderForEach(
    coll: string,
    itemVar: string,
    indexVar: string,
    keyExpr: string,
    body: string,
    depth: number,
    emptyBody?: string,
    slot?: ChildSlot,
  ): string;

  // --- Navigation seam ----------------------------------------------------

  /** Render a cross-page navigation call — `navigate(<TargetPage>,
   *  { ...args })` from a block-body lambda.  TSX returns
   *  `navigate("/path", { state: args })`; HEEx returns
   *  `push_navigate(socket, to: ~p"/path")` with args interpolated
   *  into the route.  `routeTemplate` is the target page's route
   *  with `:param` placeholders; `args` is the rendered argument
   *  map.
   *
   *  `stateExpr` is an escape hatch for the case where the source's
   *  second `navigate(...)` arg is not an object literal that
   *  decomposes cleanly into `{name, value}` pairs (e.g.
   *  `navigate(Page, someRef)` where `someRef` resolves to a
   *  pre-built state object).  When supplied, the target embeds
   *  the pre-rendered expression directly and IGNORES `args` —
   *  TSX emits `navigate("/path", { state: <stateExpr> })`; HEEx
   *  falls back to the args-empty `push_navigate` (Phoenix routes
   *  can't interpolate an arbitrary expression into a `~p` sigil). */
  renderNavigate(
    routeTemplate: string,
    args: ReadonlyArray<{ name: string; value: string }>,
    stateExpr?: string,
  ): string;

  // --- Type-default seam --------------------------------------------------

  /** Default initial value for a state field whose declaration omits
   *  `= <init>`.  TSX returns JS literals (`0`, `""`, `false`, `null`,
   *  `[]`, `{}`); HEEx returns Elixir literals (`0`, `""`, `false`,
   *  `nil`, `[]`, `%{}`). */
  defaultInitFor(type: TypeIR): string;

  // --- Markup seams ---------------------------------------------------------
  //
  // The shared markup walker (src/generator/_walker — the walker the
  // TSX and Svelte frontends share) emits framework markup through
  // pack templates plus a few inline forms.  Most inline forms are
  // identical across JSX-family frameworks (`{expr}` interpolation,
  // `<Comp x={y}/>`, `data-testid={expr}`) and stay hardcoded; the
  // four below diverge.

  /** Render an inline placeholder/diagnostic comment in markup-child
   *  position.  TSX: `{/* text *​/}`; Svelte: `<!-- text -->`;
   *  HEEx: `<%!-- text --%>`. */
  renderComment(text: string): string;

  /** OPTIONAL — wrap a body whose ENTIRE rendering is one {@link renderComment}
   *  (a top-level give-up, e.g. `body: CreateForm { }`) so it is still a valid
   *  root element.  Needed only where a comment is not an expression on its
   *  own: TSX's `return ( {/* … *​/} )` is the empty object `{}`, and an F#
   *  `let view … =` followed only by `(* … *)` has no body.  Markup-template
   *  targets (Vue/Svelte/Angular) accept a comment-only template, and Flutter's
   *  comment already carries a widget — those omit it.  `walkBody` calls it only
   *  for a lone root comment, so every other output is untouched. */
  wrapCommentOnlyRoot?(comment: string): string;

  /** OPTIONAL — render a VISIBLE degradation notice in markup-child position.
   *
   *  A comment is the right shape for a diagnostic aimed at whoever reads the
   *  generated source.  It is the WRONG shape when the missing thing had a
   *  visible frame around it: the scaffolded Detail page's History card renders
   *  its border and its translated "History" heading either way, so a comment
   *  leaves the reader an empty panel that says the entity was never touched —
   *  a lie with no compile-time signal anywhere.  A target that cannot serve a
   *  whole section implements this to say so on the page instead.
   *
   *  Defaults to `renderComment` for the targets whose every unported primitive
   *  IS just a missing widget (the JSX family), so nothing changes for them. */
  renderNotice?(text: string): string;

  /** Render a JS expression in markup TEXT/child position — the
   *  framework's inline interpolation.  TSX and Svelte share JSX's
   *  `{expr}`; Vue uses the mustache `\{\{ expr \}\}`; HEEx's own
   *  walker never reaches this (modern HEEx `{expr}` returned for
   *  contract completeness).  The expression is already rendered
   *  JS — the target only supplies the delimiters.
   *
   *  `exprType` is supplied only when the value is *provably* a given
   *  type from its own structure (via `provableStringType`).  The
   *  JSX-family targets ignore it (interpolation auto-coerces to text);
   *  Feliz reads it to drop a redundant `string (…)` coercion when the
   *  value is already a `string` (`Html.text` needs a string, so
   *  non-string leaves keep the wrap).  Optional — an omitted/unknown
   *  type means "coerce".
   *
   *  `absent` says the value may be absent at run time, and why: `"value"`
   *  when its own declared type is optional, `"path"` when an optional
   *  receiver on its access path is (`vehicle?.vin` on an absent `vehicle`).
   *  An absent value renders as empty text on every target: the JSX family,
   *  Vue and Angular already render `undefined` as nothing, while Feliz's
   *  `string` and Dart's interpolation would print `undefined` / `null`, so
   *  those targets read it. */
  renderInterpolation(jsExpr: string, exprType?: TypeIR, absent?: InterpolationAbsence): string;

  /** The text of a `json` value, for a target whose markup takes no arbitrary
   *  value as a child: React types one as `ReactNode`.  An absent value has no
   *  text.  Omitted, the value is interpolated as it is. */
  renderJsonText?(jsExpr: string): string;

  /** A RICH-TEXT sentence in child position — `Text { "Read the ", Bold { "terms" },
   *  " first" }`.  The message is ONE catalog entry whose emphasis is carried as
   *  `<b>` / `<i>` / `<code>` tags, so the translated sentence can reorder its
   *  parts; the target renders the runtime's answer as styled inline markup.
   *
   *  The four JS frontends call the runtime's `tRich` (which returns escaped
   *  HTML restricted to `<strong>` / `<em>` / `<code>`) and bind it as inner HTML
   *  (`jsRichTranslateCall`); Feliz and Flutter parse the translated sentence
   *  into styled spans natively.  `spec.values` are already rendered in the
   *  target's expression language.  HEEx calls `rich_text/2`. */
  renderRichText(spec: TranslateSpec): string;

  /** Render a DYNAMIC attribute bound to a JS expression, leading
   *  space included (` name={expr}` on TSX/Svelte; ` :name="expr"`
   *  on Vue — Vue quotes the expression, so the target picks a
   *  quote character the rendered JS doesn't collide with).
   *  Static string-literal attributes don't come through here —
   *  every framework spells those ` name="value"` and the call
   *  sites keep them inline. */
  renderAttrBinding(name: string, jsExpr: string): string;

  /** OPTIONAL — escape a rendered JS expression for an attribute-VALUE position
   *  that a PACK TEMPLATE quotes itself (`v-for="{{{rowsAttrExpr}}}"`), rather
   *  than one `renderAttrBinding` builds.  The delimiters stay the template's;
   *  this only makes the expression safe INSIDE them.
   *
   *  Only Vue implements it, and it is not cosmetic: a Vue template attribute is
   *  HTML, so a rendered expression carrying the delimiter terminates the
   *  attribute early.  `Table { rows: rows.filter(i => i.status == Todo) }`
   *  emitted
   *      <tr v-for="(row) in rows.filter((i) => (i.status === "Todo"))" …>
   *  which fails `vite build` in `parseForExpression` — from a model that
   *  validates clean.  Any enum or string comparison in a `rows:` / `key:`
   *  expression hits it, which is most of them.
   *
   *  The other frontends leave it undefined: JSX (`{…}`), Svelte (`{#each …}`)
   *  and Angular (`@for` inside a backtick template) put the expression in a
   *  brace/block position where a quote is ordinary text, so their packs read
   *  the raw `rowsExpr` and stay byte-identical. */
  escapeAttrExpr?(jsExpr: string): string;

  /** Prefix a bound HTML ATTRIBUTE (aria-*, data-*) needs before its name when
   *  it rides `renderAttrBinding` (i18n aria labels).  Angular binds
   *  plain element attributes as `[attr.aria-label]="…"` — a bare
   *  `[aria-label]` targets a non-existent property and fails `ng build` — so
   *  the Angular target sets this to `"attr."`; every other frontend binds the
   *  attribute directly (` aria-label={…}` / ` :aria-label="…"`) and leaves it
   *  undefined.  Only the i18n-prefixed JS frontends read it (Feliz/Flutter
   *  never reach the aria-`t()` path), so it is an optional data field, not a
   *  method every target must implement. */
  ariaAttrPrefix?: string;

  /** OPTIONAL — bind a NAVIGATION attribute (`to` / `href` / `routerLink`)
   *  through `renderAttrBinding` even when the destination is a static string
   *  literal.  Angular sets it: its packs have always spelled a static link
   *  `[routerLink]='"/orders"'` (a property binding over a JS string), and a
   *  plain `routerLink="/orders"` — while equally valid — would be a gratuitous
   *  change of emitted bytes.  Every other frontend leaves it undefined and
   *  spells a static path as a plain quoted attribute (` to="/orders"`), which
   *  is what they emitted before computed destinations were supported at all.
   *  Read only by `navAttrFragment`. */
  navAttrAlwaysBound?: boolean;

  /** OPTIONAL — the SPELLING of a plain STRING LITERAL in the target's own
   *  expression language.  Needed only where a user-visible string
   *  reaches a pack as a VALUE rather than as an HTML-ish attribute fragment —
   *  the `localizedNamedValue` seam, whose two consumers are the frontends
   *  whose markup is not HTML (Feliz's F# `"…"`, Flutter's Dart `'…'`).
   *
   *  The four JSX/markup frontends never call it (they splice the
   *  `localizedAriaLabelAttr` fragment instead), so an omitted seam — the
   *  JSON-quoted default — keeps them byte-identical. */
  renderStringLiteral?(text: string): string;

  /** OPTIONAL — the SPELLING of a call into the generated translation runtime
   *  The four JS frontends share one `t(key, default, values?)`
   *  shim, so an omitted seam yields exactly that JavaScript call and those
   *  targets stay BYTE-IDENTICAL.  A frontend whose runtime is a different
   *  LANGUAGE (Feliz's F#, Flutter's Dart) overrides it to spell the same call
   *  in its own syntax — the key, the source-language default and the ICU hole
   *  values are identical either way, so the catalog is shared verbatim.
   *
   *  `values` is present only for an interpolated (ICU) message; its `expr` is
   *  already rendered in the target's own expression language. */
  renderTranslate?(spec: TranslateSpec): string;

  /** Render a conditional CHILD — a ternary whose arms are markup
   *  (`body: cond ? Stack(…) : Empty(…)`).  `cond` is a rendered JS
   *  expression; `thenS` / `elseS` are rendered markup fragments.
   *  `depth` is the walk depth (drives indentation and, for TSX,
   *  whether the ternary needs a brace wrap — depth 0 sits inside the
   *  component's `return (…)` parens).  TSX returns the
   *  parenthesised ternary; Svelte returns an `{#if}{:else}{/if}`
   *  block (Svelte template expressions cannot evaluate to markup). */
  renderConditionalChild(cond: string, thenS: string, elseS: string, depth: number): string;

  /** OPTIONAL — spell the present/absent split around ONE optional VALUE, for a
   *  target whose language cannot test an optional for truthiness.
   *
   *  {@link renderConditionalChild} is the JS/markup family's whole answer to
   *  "guard this nullable": `row.lastKnownLocation` is itself a usable
   *  condition, and inside the true arm TypeScript narrows it to the non-null
   *  type, so the same expression serves as both guard and value.  Neither half
   *  of that holds on the two statically-typed non-JS frontends.  F# `if` takes
   *  a `bool`, not a `string option`, and Dart's `? :` takes a `bool`, not a
   *  `String?` — and even past the guard, `"/locations/" + <string option>` and
   *  `'/locations/' + <String?>` are still not the concatenations the pack
   *  template wants.  Both need the value UNWRAPPED, which in both languages
   *  means BINDING it.
   *
   *  So the caller renders `present` over `bound` — a local name it picks and
   *  passes in — and the target spells the binding construct around it: F#
   *  `match … with Some __id -> … | None -> …`, Dart's null-check pattern
   *  `switch (…) { final __id? => …, _ => … }`.  The ABSENT arm belongs to the
   *  target too, because "nothing here" has no cross-language spelling: the
   *  markup family's `<span>—</span>` is not F# and not a Dart widget.  Every
   *  implementation renders the same USER-VISIBLE thing — a plain em dash, no
   *  link — the same placeholder `FileLink` renders for an unset `File?`.
   *
   *  A target that omits this seam keeps the truthiness path and stays
   *  byte-identical. */
  renderOptionalSplit?(spec: OptionalSplitSpec): string;

  /** OPTIONAL — wrap an `IdLink`'s label in a per-cell CHILD that reads the
   *  referenced record's `display` (fleet slice B).
   *
   *  The lookup cannot be a hook in the page: an `IdLink` usually sits in a
   *  `Table` row loop, and one `useXById` per row in the page body breaks
   *  React's rules-of-hooks (and has no equivalent at all in an Angular
   *  template or an Elmish view).  A child component owns its own read, so the
   *  hook is legal on every target, and the per-framework query cache (TanStack
   *  on the JS family, a Riverpod `.family` on Flutter, a keyed promise cache on
   *  Feliz) collapses repeated ids to ONE request each.
   *
   *  The walker only asks when the referenced aggregate carries a `display`
   *  on the wire; a target that omits the seam keeps the truncated-id label,
   *  byte-identical.  The target is responsible for its own import / component
   *  registration of the child. */
  renderRefLabelWrap?(spec: RefLabelSpec, ctx: WalkContext): RefLabelWrap;

  /** OPTIONAL — the markup for "render NOTHING" in a child position: what the
   *  walker hands a pack template for an ABSENT optional slot (a `QueryView`
   *  with no `loading:` / `error:` / `empty:`).
   *
   *  The default is the string `null`, which is correct for the JSX family and
   *  ONLY there: react's `primitive-query-view` wraps each branch in
   *  `{ cond && ( … ) }`, so the slot sits in a JS EXPRESSION position where
   *  `null` renders nothing — and where an empty string would be a syntax
   *  error.  A target whose template puts the slot in a MARKUP-BLOCK position
   *  instead (`@if (…) { … }`, `<template v-if>…</template>`, `{#if …}`)
   *  renders that same `null` as literal TEXT — the user sees the word "null"
   *  while the query loads — so those targets override this with the empty
   *  string and get an empty branch.
   *
   *  Targets that own their no-op spelling elsewhere need no override: the
   *  Feliz pack maps `""`/`"null"` to `Html.none`, Flutter's to
   *  `SizedBox.shrink()`, and the HEEx pack substitutes its own default
   *  loading/error/empty chrome.
   *
   *  Distinct from `renderConditionalChild`'s `elseS === "null"` sentinel: that
   *  one is INTERPRETED by each target (Angular drops the `@else` entirely),
   *  whereas a pack template only interpolates, so the walker has to hand it
   *  something already correct for the host language. */
  emptyChild?: string;

  /** True when this target's pack templates consume the identity-keyed tokens
   *  of the IMPLICIT model-text sites — a form field's label (`labelExpr`), an
   *  enum select's option labels (`enumLabelFn`), a submit button
   *  (`submitLabel` / `humanOp` as markup), an `EnumBadge`'s value label
   *  (`src/generator/_walker/model-text-sites.ts`).  Unset ⇒ those sites keep
   *  their humanized English, byte-identical.  A target flips it on once its
   *  packs read the tokens. */
  modelTextImplicitSites?: true;

  /** The label of an enum value as one expression, for a target whose language
   *  cannot spell the default typed lookup (a JS arrow function with a `Record`
   *  assertion — `model-text-sites.ts`'s `enumLabelFn`): an Angular template,
   *  or a non-JavaScript target (F#, Dart).  `entries` pair each wire value
   *  with its translation-call expression; `valueExpr` is the rendered value.
   *  Returns an expression of the target language yielding the label (the raw
   *  value when no entry matches).  Unset ⇒ the typed lookup. */
  renderEnumLabelLookup?(
    entries: ReadonlyArray<{ value: string; label: string }>,
    valueExpr: string,
  ): string;

  /** Render the `style: { … }` named arg as a markup attribute
   *  fragment (leading space included; empty string for no entries).
   *  Each entry carries the source CSS key plus the rendered value
   *  expression (`rendered`) and, when the source value was a string
   *  literal, its raw text (`literal`).  TSX camel-cases keys into a
   *  JSX object (` style={{ backgroundColor: v }}`); Svelte emits a
   *  CSS string with `{expr}` interpolation; HEEx emits the flat
   *  quoted CSS string. */
  renderStyleAttr(
    entries: ReadonlyArray<{ key: string; rendered: string; literal?: string }>,
  ): string;

  /** Escape raw text for markup TEXT position.  TSX escapes JSX's
   *  significant punctuation (`&`, `{`, `}`, `<`, `>`) as HTML
   *  entities; Svelte's template grammar shares the same significant
   *  set, so the entity escape carries over; HEEx escapes its own. */
  escapeText(text: string): string;

  /** Escape raw `.ddd`-authored text for a STATIC markup ATTRIBUTE VALUE —
   *  the attribute-position twin of `escapeText` (Wave 2 packet 2.2,
   *  F2-ELX-ESCAPE-FUNNEL; `test/system/escape-funnel-census.test.ts`).
   *  Distinct from `renderAttrBinding`, which quotes an already-rendered JS
   *  EXPRESSION for a BOUND attribute (`[name]="expr"`); this escapes a bare
   *  author STRING for a plain ` name="value"` fragment — the shape
   *  `ariaLabelAttr` / `localizedAriaLabelAttr` / a static `label:`/`title:`
   *  hint (`_walker/a11y-emit.ts`, `_walker/i18n-emit.ts`,
   *  `_walker/primitives/layout.ts`) already builds via the free function
   *  `escapeHtmlAttr` — this seam is that same rule, declared on the
   *  contract so a NEW target can't add a markup attribute position without
   *  being asked for its own escaping rule (the exhaustive-implementation
   *  discipline `escapeText` already gets).  The four HTML-ish frontends
   *  (React/Vue/Svelte/Angular) share ONE rule — HTML entity-escape `&`,
   *  `"`, `<`, `>` — because a double-quoted markup attribute means the same
   *  thing on all four; Feliz and Flutter have no separate "attribute"
   *  syntax (a widget property takes the same string literal `escapeText`
   *  already renders), so both alias this to `escapeText`. */
  escapeAttr(text: string): string;

  /** OPTIONAL — page-side import lines the form runtime needs.
   *  Omitted targets fall back to the react-hook-form import set
   *  (TSX's `useForm` / `Controller`); Svelte returns `[]` — the
   *  runes `createForm` import rides the pack templates. */
  formRuntimeImports?(
    useController: boolean,
  ): ReadonlyArray<{ from: string; named: readonly string[] }>;

  /** OPTIONAL — children-slot spelling for the `Slot()` primitive.
   *  Omitted targets fall back to the JSX `{children}` idiom (TSX,
   *  Vue's render path); Svelte 5 overrides with
   *  `{@render children?.()}` (snippets aren't interpolatable).  The walk
   *  context and depth are for a target whose slot depends on where the body
   *  renders: HEEx inlines a component's body at its call site, where the slot
   *  is the caller's children rather than `@inner_block`. */
  renderChildrenSlot?(ctx: WalkContext, depth: number): string;

  /** OPTIONAL — separator token placed between a container's rendered
   *  children (before the `\n<indent>` the walker always inserts).
   *  Omitted → `""`: the JSX/HEEx/F# families need no inter-child token
   *  (JSX siblings, F# list newlines).  Flutter sets `","` because Dart
   *  `<Widget>[ … ]` list literals are comma-separated — without it the
   *  emitted `Column(children: […])` is a syntax error. */
  interChildSeparator?: string;

  /** OPTIONAL — assemble a lambda event-handler body (a `Button`'s
   *  `onClick:` etc.) from its already-rendered pieces.  The JSX-family
   *  frameworks (TSX / Vue / Svelte) bind a function VALUE in event
   *  position — `onClick={() => { … }}` / `@click="() => { … }"` — so
   *  the omitted default returns the arrow form.  Angular `(click)`
   *  binds a STATEMENT, not a function (an arrow there is created and
   *  immediately discarded — a silent no-op), so its target inlines the
   *  statements (`count.set(count() + 1)`).  `statements` is the
   *  block-body form (each entry already `;`-terminated); `expr` the
   *  expression-body form; both undefined means an empty handler. */
  renderEventHandler?(statements: readonly string[] | undefined, expr: string | undefined): string;

  /** OPTIONAL — how a QueryView read handle's data is dereferenced.  The
   *  shared QueryView walker binds the `data:` lambda param to the handle's
   *  data (`<handle>.data`), the TanStack-result shape the TSX/Vue/Svelte
   *  packs read directly — so the omitted default returns `${handle}.data`.
   *  Angular's read handle exposes `data` as a SIGNAL, so its target returns
   *  `${handle}.data()` (signals are called to read).  The QueryView template
   *  itself owns the `isLoading` / `isError` reads; this seam is only the
   *  data-lambda binding the walker injects.  `single` is set for byId reads
   *  (`T | null` data) so a target can non-null-assert inside the truthy
   *  guard — Angular's template typechecker won't narrow a `data()` call.
   *  `autoPaged` marks a hand-written QueryView over a paged `.all` that
   *  wasn't opted into `paged:` — the target unwraps to the `.items` array so
   *  the body keeps bare-array semantics (Feliz already decodes to a list, so
   *  it ignores the flag). */
  renderQueryDataAccess?(
    handle: string,
    single?: boolean,
    paged?: boolean,
    autoPaged?: boolean,
  ): string;

  /** OPTIONAL — bind a `QueryView`'s read where the target keeps the read's
   *  state itself rather than behind a handle the body declares.
   *
   *  A server-session target loads the read into session state (a LiveView
   *  assign filled when the page loads), so the view's ladder tests that
   *  state, and the read's shape is the target's own answer.  Called once
   *  per view, after its branches are walked, so a read nested in a branch
   *  is bound first.  Omitted, or `undefined` returned, the view reads the
   *  handle `emitExpr` bound for its `of:` expression. */
  bindQueryView?(spec: QueryViewSpec, ctx: WalkContext): QueryViewRead | undefined;

  /** OPTIONAL — resolve a member read off a PAGED query binding for a target
   *  whose Model does NOT hold the `Paged<T>` envelope.
   *
   *  The scaffold's server-paged list writes `rows.items` and `rows.totalPages`
   *  against the envelope its `data:` lambda binds.  Every JSX target holds
   *  exactly that, so they omit this seam and the accesses render verbatim.
   *  Feliz splits the envelope at the decoder — the rows land in the read's
   *  `Remote<'T list>` Model field and the count in a sibling int — so it
   *  resolves `items` to the binding itself and `totalPages` to that sibling.
   *  Returning `undefined` for an unrecognised member falls through to the
   *  plain `<recv>.<member>` emit. */
  renderPagedEnvelopeMember?(spec: PagedEnvelopeMemberSpec): string | undefined;

  /** OPTIONAL — spell the QUERY-ARGS bag a paged / user find takes.
   *
   *  `adjustFindHookArgs` collapses a find's positional args into one named bag
   *  (`useAllProducts({ page, pageSize, sort, dir })`).  That literal is
   *  JavaScript, which is right for the four JSX targets and wrong everywhere
   *  else: Flutter emitted it verbatim into Dart, where bare `page:` keys are
   *  not identifiers and the whole page failed to compile.  A target returning
   *  its own spelling (Dart's named record, `(page: 1, …)`) gets valid source;
   *  omitting the seam keeps the JS object, so the JSX targets are
   *  byte-identical. */
  renderQueryArgsBag?(pairs: ReadonlyArray<{ name: string; value: string }>): string;

  /** OPTIONAL — spell a plain member READ in the target's own language.
   *
   *  The default emit is `<recv>.<member>`, which is right for every frontend
   *  whose embedded language is JavaScript.  Feliz's is F#, where the same IR
   *  member has a different name: `xs.length` is `xs.Length` on an F# list, and
   *  a body that reads a `string[]` page-state field's length (the sibling that
   *  makes `DataGrid(selection:)` worth having) otherwise emits code Fable
   *  rejects.  Returning `undefined` — or omitting the seam — falls through to
   *  the verbatim access, so the JSX targets are byte-identical.
   *
   *  Reads only.  Member CALLS (`xs.contains(y)`) already route through
   *  `emitMethodCall`, and Feliz maps those in `fs-expr.ts`. */
  renderMemberRead?(spec: MemberReadSpec): string | undefined;

  /** OPTIONAL — read `member` off a receiver that may be absent, yielding an
   *  absent result.  The default is JavaScript's `<recv>?.<member>`, which Dart
   *  spells the same; F# maps through the option instead.  `memberOptional`
   *  says the member is itself optional, so an option-typed target flattens
   *  rather than nests.  Used for the hop into a provenanced field's carrier,
   *  which a masked field sends as `null`. */
  renderOptionalHop?(spec: { receiver: string; member: string; memberOptional: boolean }): string;

  /** OPTIONAL — `list`, which the record may answer without (a masked one), as a
   *  list that is always there: empty when absent.  A target without it reads the
   *  list as it is. */
  renderMaybeAbsentList?(list: string): string;

  /** OPTIONAL — the two tests a three-way display of an optional `bool` needs:
   *  is it absent, and is it present and true.  The default is JavaScript's
   *  `== null` / `=== true`. */
  renderOptionalBoolTest?(value: string): { absent: string; isTrue: string };

  /** OPTIONAL — spell a MODEL-DERIVED IDENTIFIER (a component/page param, a
   *  shell local, a `let` binding) in the target's own language.
   *
   *  Every JSX frontend emits these bare, because a Loom identifier is always a
   *  legal JS one.  F# is the exception: `member`, `end`, `val`, `base`, … are
   *  keywords there, so `component Row(member: string)` emitted
   *  `Html.text (string (member))` and `dotnet fable` stopped on "Unexpected
   *  keyword 'member'" — from a `.ddd` that validates clean (F-022).  Feliz
   *  returns the double-backtick spelling for those names; returning
   *  `undefined` — or omitting the seam — emits the bare name, so the five JSX
   *  targets are byte-identical.
   *
   *  NOT for names the WALKER chose (a lambda's `row`, a hoisted hook local):
   *  those are the emitter's own and are safe by construction. */
  escapeIdent?(name: string): string | undefined;

  /** OPTIONAL — render a stdlib COLLECTION OP applied to a collection
   *  (`rows.count`, `rows.where(λ)`, `names.sortBy(λ)`).
   *
   *  Loom's collection vocabulary (`src/util/collection-ops.ts`) is spelled
   *  Loom's way, not the host language's, so the shared `member` /
   *  `method-call` arms cannot emit it verbatim: `rows.count` on the four JS
   *  frontends is `TS2339 — Property 'count' does not exist on type 'T[]'`, on
   *  Feliz it is not F#, on Flutter it is not Dart.  That verbatim emission is
   *  precisely what `loom.frontend-collection-op-unsupported` was created to
   *  refuse, so a target WITHOUT this seam keeps being refused — the gate and
   *  this seam are two halves of one contract (see
   *  `ir/util/collection-op-site.ts`, the one recognizer both consult).
   *
   *  Returning `undefined` for a particular op declines it, and the gate keeps
   *  refusing that op.  Never fall through to verbatim.
   *
   *  Sub-expressions arrive PRE-RENDERED (`recv`, `args`) in this target's own
   *  language — lambda args included, via `exprLambda`. */
  renderCollectionOp?(spec: {
    /** Catalogue op name — `count`, `where`, `sortBy`, … */
    op: string;
    /** The already-rendered receiver, in this target's language. */
    recv: string;
    /** The already-rendered arguments, in this target's language. */
    args: readonly string[];
    receiverType: TypeIR;
    /** The `method-call` node when the op was spelled with parens — carries
     *  `sortBy`'s descending flag and the element type for money /
     *  value-object special-cases.  Absent for the property form
     *  (`rows.count`). */
    call?: Extract<ExprIR, { kind: "method-call" }>;
  }): string | undefined;

  /** OPTIONAL — spell a LAMBDA in expression position (the callback of a
   *  higher-order collection op: `rows.where(o => o.open)`).
   *
   *  The shared default is a JavaScript arrow, `(p) => body`, which is right
   *  for the four JSX frontends and for Dart — and wrong for F#, where the
   *  same node must be `(fun p -> body)`.  Emitting the arrow into an `.fs`
   *  file is what forced `map`'s Feliz carve-out
   *  (`MAP_UNRENDERED_FRAMEWORK`); with this seam Feliz renders the lambda and
   *  the carve-out is gone.
   *
   *  The BODY is pre-rendered with the param already bound in scope. */
  exprLambda?(param: string, body: string): string;

  /** OPTIONAL — the in-scope accessor for the magic route `id` identifier
   *  (`{ kind: "id" }`, e.g. `Order.byId(id)` on a `/orders/:id` page).  The
   *  shared `emitExpr` sets `ctx.usesRouteId` and returns this; the page-shell
   *  binds a matching local `id` from the route param (`useParams` /
   *  `route.params` / `$page.params` / the Angular `ActivatedRoute` snapshot).
   *  A target that omits it leaves the old `unsupported expr` placeholder. */
  renderRouteId?(): string;

  /** OPTIONAL — whole-primitive override for `CreateForm(of: <Agg>)`.  The
   *  shared `emitCreateForm` delegates here first; a non-null return is used
   *  verbatim and the RHF/react-query `emitFormOfAggregate` path is skipped.
   *  Angular forks here to emit idiomatic typed Reactive Forms (a
   *  `[formGroup]`/`(ngSubmit)` shell) and records its `FormGroup` + submit
   *  wiring on `ctx.angularForms` for the page-shell; the other frameworks
   *  omit it and keep the shared react-hook-form pipeline. */
  renderCreateForm?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — whole-primitive override for `Action(inst.op)`.  The shared
   *  `emitAction` delegates here first; a non-null return is used verbatim and
   *  the default (React-shaped `() => void <hook>.mutateAsync({})`) is skipped.
   *  Angular renders an inline `(click)="<var>.mutate(<id>, {})"` button and
   *  records the `use<Op><Agg>()` hoist on `ctx.angularActions`; returning null
   *  (e.g. a `then:` effect it can't express inline) falls back to the shared
   *  path, which records an `actionMutations` entry and stubs the page. */
  renderAction?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — whole-primitive override for `OperationForm(...)` and `Modal {
   *  … }`.  The shared `emitOperationForm` / `emitModal` delegate here first; a
   *  non-null return is used verbatim and the RHF/`field-input-*` path is
   *  skipped.  Angular forks both to idiomatic typed Reactive Forms — a
   *  standalone `OperationForm` renders an always-visible `[formGroup]` shell,
   *  and `Modal { OperationForm(…) }` renders a signal-toggled inline form —
   *  so neither dispatches a `field-input-*` template the inline-forms pack
   *  doesn't ship. */
  renderOperationForm?(call: ExprIR, ctx: WalkContext, depth: number): string | null;
  renderModal?(call: ExprIR, ctx: WalkContext, depth: number): string | null;
  /** OPTIONAL — whole-primitive override for `Dropdown { … }`.  The shared
   *  `emitDropdown` delegates here first; a target whose menu cannot be a
   *  `primitive-dropdown` template call (LiveView's function component) renders
   *  it whole.  `null` falls through to the shared renderer. */
  renderDropdown?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — the boolean expression that DISABLES a `when`-gated operation's
   *  trigger, given the page-scope local bound to its `can_<op>` probe query
   *  (`canComplete`).  True only once the probe has answered `allowed: false`
   *  — a pending or failed probe leaves the trigger enabled, so the server's
   *  409 stays the backstop.  Absent ⇒ the TanStack-object spelling
   *  `<local>.data?.allowed === false` (React, Vue's `reactive(…)` wrap,
   *  Svelte's runes query); a target whose query handle reads differently
   *  (Angular's signal `data()`) overrides it. */
  renderOpGateDisabled?(local: string): string;

  /** OPTIONAL — whole-primitive override for `WorkflowForm(runs: <Wf>)`.  The
   *  shared `emitWorkflowForm` delegates here first; a non-null return is used
   *  verbatim and the RHF `emitFormRuns` path (which records a `formOfs` sink)
   *  is skipped.  Angular forks here to emit a typed Reactive Form posting the
   *  workflow command (`use<Wf>Workflow`) and records its `FormGroup` + submit
   *  wiring on `ctx.angularForms` for the page-shell. */
  renderWorkflowForm?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — whole-primitive override for invoking a user-defined /
   *  `extern` component (a `call` whose name is a known component).  The
   *  shared `emitUserComponent` emits a JSX-family element (`<Name prop={…}
   *  />`) that every JSX/markup frontend consumes; the JSX frontends leave
   *  this undefined so the walker uses that path verbatim (byte-identical).
   *  Angular has no PascalCase component tag and must register the component
   *  in its standalone `imports: []`, so `angularTarget` overrides here to
   *  render `<ng-container [ngComponentOutlet]="<Name>"
   *  [ngComponentOutletInputs]="{ … }">` (v0: extern components, data props).
   *  A non-null return is used verbatim; a null return falls back to the
   *  shared `emitUserComponent`. Implementations must `ctx.usedUserComponents
   *  .add(call.name)` so the shell wires the class import + directive. */
  renderUserComponent?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** A user component's tag, as a reference the file's import follows from.
   *  Without the seam the tag is the bare name, and the shell writes an import
   *  for each name in `usedUserComponents`. */
  componentTag?(name: string): string;

  /** The function the shell binds to go to another page, as a placeholder the
   *  shell names: the model may use the name itself.  Without the seam the walker
   *  writes `navigate`. */
  readonly navigator?: string;

  /** The callee of a call to a function another module of the app holds: an
   *  extern function of the ui (`extern`), or a view effect (`toast`,
   *  `signOut`), as a reference the file's import follows from.  Undefined for a
   *  name that is neither, and without the seam: the bare name is written. */
  importedCallee?(name: string, extern: boolean): string | undefined;

  /** `name` from the module `from` (`../lib/format`), as a reference the file's
   *  import follows from.  Read through `nameFrom` / `typeFrom`; without the seam
   *  the bare name is written. */
  reference?(from: string, name: string, kind?: "type"): string;

  /** OPTIONAL — whole-expression override, consulted by `emitExpr` before
   *  anything else.  A string return is used verbatim as the expression in
   *  the target's own language; `undefined` sends the expression through the
   *  shared leaves.  A target with its own expression renderer (HEEx, whose
   *  Elixir expressions resolve names through its LiveView walk context)
   *  answers every expression here, so a primitive's dynamic argument — a
   *  `testid:` binding, a `style:` value, an ICU hole — renders as that
   *  renderer renders it. */
  renderExprOverride?(expr: ExprIR, ctx: WalkContext): string | undefined;

  /** OPTIONAL — text-position override, consulted by `walk` for every child
   *  and by `renderTextContent` before anything else: the markup an expression
   *  renders as when it is TEXT — a value child of a container, or a
   *  primitive's caption (a `Heading`'s title, a `Divider`'s label).  A string
   *  return is used verbatim; `undefined` sends the node through the shared
   *  path, which is the answer for markup (a primitive or component call, a
   *  `match` over markup).  The text-position twin of `renderExprOverride`,
   *  for the position where the shared path would otherwise resolve refs
   *  against its own lookups. */
  renderTextContentOverride?(expr: ExprIR, ctx: WalkContext): string | undefined;

  /** OPTIONAL — the TEXT an `EnumBadge` shows for `value`, for a target that
   *  resolves an enum value's display label through its own lookup.  Read by
   *  the target's own pack; a target that leaves it undefined renders the
   *  badge from the shared `valueExpr`. */
  renderEnumBadgeText?(value: ExprIR, ctx: WalkContext): string | undefined;

  /** OPTIONAL — whole-primitive override for `FileLink(<file-ref>)`.  The
   *  shared `emitFileLink` delegates here first; a non-null return is used
   *  verbatim and the inline JSX/markup anchor path is skipped.  The JSX/markup
   *  family (React/Vue/Svelte/Angular) omits it — a file download is a native
   *  `<a href download>`, built inline via the markup seams (no pack template).
   *  Feliz overrides here because its "markup" is F# (`Html.a [ … ]`, not an
   *  HTML string), matching a `FileRef option` wire field with a `Some`/`None`
   *  guard.  Phoenix/HEEx overrides it to read the file map's string keys. */
  renderFileLink?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — whole-primitive override for `ProvenanceInfo(of: <record>,
   *  field: <name>)`.  The shared `emitProvenanceInfo` delegates here first; a
   *  non-null return is used verbatim.  The JSX family (React/Vue/Svelte/Angular)
   *  renders the disclosure directly from `emitProvenanceInfo`'s per-framework
   *  branch (no override); everything else falls through to a visible comment.
   *  `felizTarget` forks here to emit the F# `Html.details` disclosure (a
   *  `Some`/`None` match over the `ProvLineage option`), the way `renderFileLink`
   *  forks `Html.a`. */
  renderProvenanceInfo?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — whole-primitive override for `Timeline(of: <entries>)`, the
   *  entity audit trail (docs/audit.md).  Same contract as
   *  `renderProvenanceInfo`: the shared `emitTimeline` delegates here first and
   *  uses a non-null return verbatim.  The JSX family renders from
   *  `emitTimeline`'s per-framework branch; Feliz/Flutter fork here when they
   *  port it, and everything else falls through to a visible comment. */
  renderTimeline?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — whole-primitive override for `IdLink(<id>, of: <Agg>)`.  The
   *  shared `emitIdLink` delegates here first and uses a non-null return
   *  verbatim.  Phoenix/HEEx overrides it: its link label reads the
   *  `@<agg>_labels` assign the LiveView loads in `mount`, which the shared
   *  per-cell label read (`renderRefLabelWrap`) does not model. */
  renderIdLink?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — whole-primitive override for `Chart { … }`.  The shared
   *  `emitChart` delegates here first and uses a non-null return verbatim.
   *  Phoenix/HEEx overrides it: the rows are a projection assign the LiveView
   *  loads, plotted by a server-rendered SVG component, not a client charting
   *  library fed by a query hook. */
  renderChart?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** REQUIRED — the markup for `LocaleSwitcher {}`, the language picker.  The
   *  shared `emitLocaleSwitcher` returns it verbatim, so every target names its
   *  own binding into the generated locale runtime and none can fall through to
   *  a placeholder: React imports its `LocaleSwitcher` component, Vue and Svelte
   *  render the `<LocaleSwitcher />` marker tag the page shell imports, Angular
   *  renders `<app-locale-switcher />`, Feliz calls `I18n.localeSwitcher ()`,
   *  and Flutter builds `const LocaleSwitcher()`.  HEEx renders through its own
   *  walker and never reaches this seam. */
  renderLocaleSwitcher(call: ExprIR, ctx: WalkContext, depth: number): string;

  /** REQUIRED — the markup for `Apps {}`, the gateway's apps.  The shared
   *  `emitApps` returns it verbatim, so every target names its own binding
   *  into its generated apps component: React imports `Apps`, Vue and Svelte
   *  render the `<Apps />` marker tag the page shell imports, Angular renders
   *  `<app-apps />`, Feliz calls `Apps.view ()` and Flutter builds
   *  `const Apps()`.  LiveView cannot be a gateway part, so the capability
   *  table refuses `Apps` there and HEEx never reaches this seam. */
  renderApps(call: ExprIR, ctx: WalkContext, depth: number): string;

  /** OPTIONAL — whole-primitive override for `Table { … }`.  The shared
   *  `emitTable` sorts, filters and pages the bound rows on the client; a
   *  server-session target re-runs the read with the new sort/page arguments
   *  from a hoisted handler, and filters through a server-side helper, so it
   *  renders the whole table here.  A non-null return is used verbatim. */
  renderTable?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — whole-primitive override for `FileUpload { … }`.  The shared
   *  `emitFileUpload` posts the chosen file to `/files` from the client; a
   *  server-session target receives it over its own upload channel, so it
   *  renders the input here.  A non-null return is used verbatim. */
  renderFileUpload?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — whole-primitive override for `DestroyForm(of: <Agg>)`.  The
   *  shared `emitDestroyForm` delegates here first; a non-null return is used
   *  verbatim and the shared path (which records an `actionMutations` sink +
   *  emits a `window.confirm` `primitive-button`) is skipped.  Angular forks
   *  here to emit a confirm-delete button wired to its `useDelete<Agg>` mutation
   *  and records the delete-mutation hoist on `ctx.angularDestroyForms` for the
   *  page-shell. */
  renderDestroyForm?(call: ExprIR, ctx: WalkContext, depth: number): string | null;

  /** OPTIONAL — the navigate CALL for a `Button(to:)` shorthand, given the
   *  already-rendered destination arg.  The JSX family omits it (default
   *  `navigate(<to>)`, wrapped in the arrow handler); Angular returns
   *  `router.navigateByUrl(<to>)`, which `renderEventHandler` then binds as a
   *  statement.  Distinct from `renderNavigate` (raw-route, for `then:`/Anchor)
   *  — this takes the pre-rendered arg the button already resolved. */
  renderNavigateExpr?(toArg: string): string;

  /** OPTIONAL — `navigate(<expression>)`: a path computed at run time.  A
   *  target without it has only page and literal-path navigation. */
  renderComputedNavigate?(path: string): string;

  /** OPTIONAL — bind an event handler whose body the target renders OUTSIDE
   *  the view.
   *
   *  A hoisted handler topology keeps every handler body in one place apart
   *  from the markup (a LiveView `handle_event/3` clause), and the use site
   *  names it.  Such a target registers the handler here — an inline lambda's
   *  body included, which it renders itself — and returns the value the use
   *  site binds (an event name).  Omitted, or `undefined` returned, the core
   *  renders the handler at the use site through `renderEventHandler`. */
  bindEventHandler?(source: EventHandlerSource, ctx: WalkContext): string | undefined;

  /** OPTIONAL — declare a named `action` as a hoisted handler function at the
   *  page/component top (named-actions-and-stores.md, Proposal A Stage 1).
   *  `name` is the action's identifier (the same name a bare handler-arg
   *  reference binds); `param` is the single declared payload param name (or
   *  undefined for a nullary action); `bodyStmts` are the already-rendered
   *  statement strings (each `;`-terminated, via the shared `emitStmt`).  The
   *  JSX/markup family (React/Vue/Svelte) declares an arrow const
   *  (`const <name> = (<param>?) => { <stmts> };`) — the omitted default — so
   *  a call site can bind the bare value.  Angular overrides to a class method
   *  (`<name>(<param>?) { <stmts> }`).  Returned verbatim as one or more
   *  source lines spliced into the shell's declaration region.
   *
   *  `opts.async` is set when the body contains an awaited effect (a
   *  `variant-match` over `await <op>()` — async-actions-and-effects.md
   *  Stage 2); the JSX default then emits an `async` arrow so the body may
   *  `await`.  A target that ignores it produces a synchronous handler
   *  (correct for frameworks that don't await inline). */
  renderNamedHandler?(
    name: string,
    param: string | undefined,
    bodyStmts: readonly string[],
    opts?: { async?: boolean },
  ): string;

  /** OPTIONAL — render a `variant-match` StmtIR in action-body position
   *  (async-actions-and-effects.md Stage 2): the async envelope that awaits an
   *  `or`-union-returning remote op and a discriminant `switch` over its result.
   *  The shared walker-core does the framework-neutral work — detect the awaited
   *  subject's data binding (bound through `data-access.ts::bindAccess`),
   *  classify the error variant, and pre-render every arm's
   *  body — and hands the target a fully-resolved `VariantMatchSpec`.  The
   *  target supplies ONLY the framework-shaped skeleton: React returns an async
   *  `try/catch` (reifying a caught `ApiError` into the error variant) + a
   *  `switch (result.type)` binding each arm's narrowed local; Angular would
   *  emit a method with signal writes.  A target that omits this method makes
   *  walker-core fall back to `unsupportedPageStmt` (fail-loud) — so the
   *  `variant-match` can never be silently dropped on an un-ported frontend. */
  renderVariantMatch?(spec: VariantMatchSpec): string;

  // --- Store seam (named-actions-and-stores.md §3, Stage 5) ---------------
  //
  // CONTRACT FOR FAN-OUT FRONTENDS (Vue / Svelte / Angular):
  // A `store Cart { state {…} action …}` is a shared client-side state
  // container referenced by DOTTED name from page/component bodies
  // (`Cart.lines` read, `Cart.clear()` call).  TWO seam methods cover the USE
  // SITE (the page/component reading/calling).  The store's own emitted FILE
  // is NOT a walker seam: every frontend emits it from its own store builder
  // (`src/generator/{react,vue,svelte,angular}/store-builder.ts`, and
  // `src/generator/elixir/store-emit.ts` for LiveView), outside `walkBody`.
  //
  // The React reference (`tsx-target.ts`) implements both use-site methods
  // against Zustand:
  //
  //   1. `renderStoreFieldRead({ storeName, field })` — a `Cart.lines` read.
  //      React: `useCart((s) => s.lines)`.  The walker records the use in
  //      `ctx.usedStores` so the shell hoists `const lines =
  //      useCart((s) => s.lines)` ONCE and the body references the bare
  //      local — so this method returns the SELECTOR EXPRESSION the shell
  //      binds, while the body emits the bare member name (see `usedStores`).
  //   2. `renderStoreActionCall({ storeName, action }, args)` — a
  //      `Cart.clear()` call.  React: the shell hoists `const clear =
  //      useCart((s) => s.clear)` and the call site emits `clear(args)`.
  //
  // The per-store FILE (React: a Zustand `create<…State>((set) => ({ …fields,
  // …actions }))` whose action bodies reuse the SAME `:=`/`+=` statement
  // lowering as page actions; Vue → a Pinia `defineStore`; Svelte → a `$state`
  // rune module store; Angular → an injectable signal store) is emitted by the
  // per-frontend store builder named above, not through this interface.
  //
  // The use-site methods are OPTIONAL on the interface so a frontend that
  // hasn't wired stores yet still typechecks — walker-core fails loud at the
  // seam rather than dropping the read/call.  Phoenix
  // LiveView renders store reads and calls in its expression renderer (a
  // dedicated `<App>Web.Stores.<Store>` module + per-page assign), NOT through
  // these methods — see `src/generator/elixir/store-emit.ts` and
  // the store seams in `heex-target.ts`.

  /** Render the SELECTOR for a `<Store>.<field>` read (Stage 5).  React
   *  returns `use<Store>((s) => s.<field>)`; the shell binds it to a local
   *  named `<field>` and the body references the bare name.  `field` is the
   *  field identifier, `storeName` the declaring store. */
  renderStoreFieldRead?(ref: { storeName: string; field: string }): string;

  /** Render a `<Store>.<action>(args)` call (Stage 5).  React binds the
   *  action via `useStore` in the shell and returns the bound-local call
   *  `<local>(args)`.  `local` is the shell-bound local name (collision-resolved
   *  by walker-core — usually `action`, store-qualified when it clashes with a
   *  page binding); `renderedArgs` is the already-rendered arg list.  Angular
   *  ignores `local` and calls the injected member `this.<store>.<action>(…)`. */
  renderStoreActionCall?(
    ref: { storeName: string; action: string; local: string },
    renderedArgs: string,
  ): string;

  // --- Interactive-table seam ---------------------------------------------
  //
  // A `Table` gains client-side column sort when it carries `sortKey:` /
  // `sortDir:` state refs and one or more `Column(..., sortable: true)`.  The
  // shared table primitive (`primitives/table.ts`) delegates the two
  // framework-shaped pieces here — the clickable header markup and the sorted
  // rows expression.  Both are OPTIONAL: a target that omits them renders the
  // plain header + unsorted rows (byte-identical to a table with no sort args),
  // so the feature degrades gracefully instead of emitting broken framework
  // syntax on a target that does not implement them.

  /** Render a sortable column header.  React returns a clickable
   *  `<span onClick=…>` that toggles `sortDir` when the column is already
   *  active, else sets `sortKey` to this column and `sortDir` to `"asc"`, plus
   *  a ↑/↓ indicator when active.  `header` is the already-escaped header
   *  content; `field` is the row property this column sorts by. */
  renderSortableHeader?(spec: SortableHeaderSpec): string;

  /** Wrap a `Table`'s already-rendered `rows` expression in a client-side
   *  sort by the active `sortKey` / `sortDir` state fields.  React returns a
   *  `[...(rows)].sort((a, b) => …)` chain; omitted → rows render unsorted. */
  renderSortedRows?(spec: SortedRowsSpec): string;

  /** Render the client-side pager control emitted below a paged `Table` — a
   *  "Prev" / "Next" pair around a "Page N" label, wired to the `page` state
   *  field (writes clamp to `[1, ceil(total/pageSize)]`).  Framework-shaped
   *  (button markup, disabled-attr syntax, click/state-write idiom), so it's a
   *  seam; the `.slice(...)` windowing itself is built generically from
   *  `renderStateRead`.  Omitted → the table renders unpaged (all rows). */
  renderPager?(spec: PagerSpec): string;

  /** Build the CLIENT-side page window: the sliced rows expression + the total
   *  page count.  Omitted → the shared JS default (`.slice(…)` +
   *  `Math.max(1, Math.ceil(len / size))`), which is what every JSX target
   *  uses.  A non-JS target (Feliz's F#, Flutter's Dart) implements this to
   *  express the same window in its own language — without it, `renderPager`
   *  alone cannot make client paging work there, because the arithmetic around
   *  it would still be JavaScript. */
  renderClientPaging?(spec: ClientPagingSpec): ClientPagingResult;

  /** Build the PLOTTED DATA expression a `Chart` hands its pack template.
   *  Omitted → the shared JS default: the projection read's rows, `.map`ped to
   *  an object literal of just the two plotted columns with the series coerced
   *  through `Number(...)`.
   *
   *  Same reason `renderClientPaging` is a seam: that default is literal
   *  JavaScript, which the F# and Dart targets cannot host, so `Chart` was
   *  unreachable for them however their pack rendered.  A non-JS target returns
   *  whatever its own `primitive-chart` renderer consumes — Feliz hands the
   *  `Remote<'T list>` Model field straight through and lets `View.chart` match
   *  on it; Flutter hands the Riverpod `AsyncValue`'s rows. */
  renderChartData?(spec: ChartDataSpec): string;

  /** OPTIONAL — set `false` when this target cannot drive a SERVER-paged
   *  `Table`, even though it implements the control seams.  Server mode needs
   *  two things the client mode doesn't: a `totalPages` off the paged ENVELOPE,
   *  and a refetch that feeds the sort/page state back through the query's
   *  `of:` args.  Suppressing both renders the table as the plain,
   *  server-ORDERED page it already is — correct, just not interactive —
   *  rather than emitting a control that lies.
   *
   *  **NO TARGET SETS THIS.**  Every target decodes the paged envelope's page
   *  count and refetches from its control setters (Feliz's coverage:
   *  `test/generator/feliz/table-controls.test.ts` §"feliz server-paged
   *  scaffold list").  The slot exists for a non-JS target that arrives
   *  without an envelope unwrap.  Omitted → server mode is supported. */
  serverPagedControls?: boolean;

  /** Clamp the SERVER-supplied page count to at least 1.  Omitted → the JS
   *  default `Math.max(1, <expr>)`.  Split from `renderClientPaging` because
   *  server mode does no windowing at all — the envelope already carries one
   *  page — so a target can support one mode without the other. */
  renderServerTotalPages?(totalPagesExpr: string): string;

  /** Render the search `<input>` emitted ABOVE a filterable `Table` — bound
   *  to the `filter:` page-state string field, it drives a case-insensitive
   *  client-side substring match across every row value.  Framework-shaped
   *  (two-way binding idiom: React's controlled `value`/`onChange`, Vue
   *  `v-model`, Svelte `bind:value`, Angular `[value]`/`(input)`), so it's a
   *  seam.  Omitted → no filter box renders. */
  renderFilterInput?(filter: StateRef, labels: FilterInputLabels): string;

  /** Wrap a `Table`'s already-rendered `rows` expression in a client-side
   *  filter by the active `filter:` state field (case-insensitive substring
   *  over `Object.values(row)`; an empty query passes every row).  Applied
   *  BEFORE sort/slice, so the pager counts the filtered set.  React returns
   *  an inline `.filter(...)`; the strict-template frameworks (Vue/Svelte/
   *  Angular) call the shared `filterRows` helper.  Omitted → rows render
   *  unfiltered. */
  renderFilteredRows?(spec: FilteredRowsSpec): string;

  /** OPTIONAL — wrap a `Table`'s multi-root markup (a filter box and/or a
   *  pager rendered as siblings of the `<table>`) into a SINGLE root.  JSX
   *  forbids adjacent elements in a single-expression slot — a `QueryView`'s
   *  `{cond && ( … )}`, a conditional child, a lambda body — so React returns
   *  `<>…</>`.  Vue/Svelte/Angular permit multiple template roots in those
   *  positions and omit the seam (markup returned unchanged, byte-identical).
   *  Called only when the table actually emitted >1 root; a plain table never
   *  reaches it. */
  wrapMultiRoot?(markup: string): string;

  /** OPTIONAL — combine a `Table`'s sibling roots (filter box, table, pager)
   *  into one expression.  The markup languages need nothing here: adjacent
   *  elements separated by a newline ARE the concatenation, which is why the
   *  four JSX targets omit this and only reach for `wrapMultiRoot`.  An
   *  EXPRESSION language cannot do that — two adjacent F# expressions are a
   *  sequential expression that discards the first, and two adjacent Dart
   *  expressions do not parse at all — so those targets implement this to build
   *  a real container (`Html.div [ prop.children [ a; b ] ]`).  Called only
   *  when the table emitted >1 root; a plain table returns its markup
   *  untouched either way. */
  joinRoots?(parts: readonly string[]): string;

  // --- DataGrid seam ---------------------------------------------
  //
  // Unlike the `Table` seams above, a `DataGrid` cannot be expressed as markup
  // around a rows expression: it is a TanStack row model driven by a component
  // full of framework-specific reactive state, and it must live OUTSIDE the
  // page component (see `DataGridChild`).  The shared primitive
  // (`primitives/data-grid.ts`) resolves the args and the columns — that part
  // is framework-neutral — and hands the whole child to the target.
  //
  // OPTIONAL, but unlike the `Table` seams the absence is NOT a graceful
  // degradation: a grid that renders nothing is a blank page region, not a
  // simpler table.  So `loom.target-unsupported#datagrid` rejects `DataGrid`
  // on any framework without this seam at IR-validate, and the sentinel the
  // primitive emits when it is missing is unreachable from valid input.

  /** Expression the walker binds a `DataGrid` `Column` accessor's lambda param
   *  to, for a column whose accessor is too rich for a TanStack `accessorKey`
   *  (`Column("Name", o => Badge(o.name))` → the markup must read the row).
   *
   *  Target-specific because the row reaches the cell differently: React's
   *  `cell` callback destructures `{ row }` and casts `row.original` to a local,
   *  while Vue renders the cell in the template off the visible-cell binding.
   *  Both go through a cast — the child is generic over the row type, so raw
   *  property access on it would not typecheck.  Defaults to `"row"`. */
  dataGridRowVar?: string;

  /** Build the `DataGrid`'s child component and the page's call site.  Takes
   *  `ctx` so the target can register its own framework imports (`addImport`)
   *  — the TanStack package differs per framework (`react-table` /
   *  `vue-table` / `svelte-table` / `angular-table`) and so do the reactive
   *  primitives the child needs. */
  renderDataGridChild?(spec: DataGridSpec, ctx: WalkContext): DataGridChild;

  // --- Expression-syntax seam (fable-elmish-frontend.md) -------------------
  //
  // `emitExpr` renders the pure-syntax `ExprIR` arms (operators, literals,
  // list/object spelling, the `convert` cast) by delegating to these leaf
  // formatters — the frontend twin of the backend `ExprTarget`
  // (src/generator/_expr/target.ts).  The JSX-family frontends
  // (React/Vue/Svelte/Angular) all embed JAVASCRIPT, so they share ONE leaf
  // table, `jsExprLeaves` (src/generator/_walker/js-expr-leaves.ts), spread in.
  // Feliz — the first frontend whose embedded language is F#, not JS — supplies
  // its own F# leaves (`FS_LEAVES`).  Sub-expressions arrive already rendered,
  // so each leaf is a pure formatter.  REQUIRED: a new frontend must decide its
  // expression syntax (the exhaustive delegation in `emitExpr` has no JS
  // fallback — one dispatcher, one leaf table per embedded language).

  /** Literal formatter — `null` → `null` on JS, `None` on F#. */
  exprLiteral(lit: LiteralKind, value: string): string;
  /** Binary op — operator spelling (`==` → `===` on JS, `=` on F#). */
  exprBinary(left: string, right: string, op: string): string;
  /** Unary op — `(!x)` on JS, `(not x)` on F#. */
  exprUnary(op: string, operand: string): string;
  /** Ternary — `(c ? t : e)` on JS, `(if c then t else e)` on F#. */
  exprTernary(cond: string, then: string, otherwise: string): string;
  /** `left ?? fallback` — `left` evaluated once, `fallback` only when `left`
   *  is absent: `(l ?? f)` on JS and Dart. */
  exprCoalesce(left: string, fallback: string): string;
  /** `convert` cast — `String(x)` on JS vs `string x` / `int x` on F#. */
  exprConvert(
    value: string,
    target: string,
    from: string | undefined,
    /** The value may be absent, and stays absent (`ExprIR` `convert.optional`). */
    optional?: boolean,
  ): string;
  /** List literal — `[a, b]` on JS vs `[ a; b ]` on F#. */
  exprList(elements: string[]): string;
  /** Object literal — JS `{ n: v }` vs F# anonymous record `{| n = v |}`. */
  exprObject(fields: ReadonlyArray<{ name: string; value: string }>): string;
  /** A string's `.length`, counted in CODE POINTS — the unit every backend
   *  counts in (`_expr/code-point.ts`).  The host's own string length counts
   *  UTF-16 units on every frontend (JS, Fable, Dart).  The walker routes a
   *  `.length` read here exactly when `readsStringLength` decides its
   *  receiver is a string, and the receiver may carry only the IR's `string`
   *  placeholder type, so a spelling must also stay right on a collection. */
  exprStringLength(recv: string): string;

  /** Duration literal (`days(7)` / `hours(2)` / `minutes(30)`) — the frontend
   *  twin of the backend `ExprTarget.duration` leaf, and for the same reason:
   *  a duration has no universal REPRESENTATION.  The four JS frontends spell
   *  it as the TypeScript backend does — a plain millisecond `number` — so the
   *  walker's own fallback (`((amount) * DURATION_UNIT_MS[unit])`) is already
   *  their answer and they leave this seam undefined.  A target whose
   *  `datetime` is NOT a JS `Date` needs its own type (`System.TimeSpan` on
   *  Feliz, `Duration` on Flutter): a bare millisecond number there is a type
   *  error the moment it meets a datetime.
   *
   *  Every implementation MUST derive its value from `DURATION_UNIT_MS`
   *  (`src/util/temporal.ts`) so `7 days` means the same span on every target
   *  and on both sides of the wire. */
  exprDuration?(unit: "days" | "hours" | "minutes", amount: string): string;

  /** A `NumberField` bound to a `money` cell, for a target whose money is not
   *  the number its input edits: the variables its pack template renders the
   *  money input from (`empty` — what an emptied input writes).  `undefined`
   *  keeps the number input. */
  moneyInput?(bound: ExprIR, ctx: WalkContext): { empty: string } | undefined;

  /** Datetime-involving `+`/`-` (`until + days(7)`) — the frontend twin of the
   *  TypeScript backend's `renderTemporalBinary`.  `exprBinary` sees only two
   *  already-rendered strings and an operator, which is enough where the host
   *  language's `+` accepts the pair (JS: `Date` and a millisecond number are
   *  both numeric-ish) and wrong where it does not (F# `System.DateTime` +
   *  `System.TimeSpan` is `.Add`; Dart's `DateTime` has no `+` at all).
   *
   *  Consulted by `emitExpr` BEFORE `exprBinary`, only for `+`/`-`, with the
   *  lowered node's `leftType`/`rightType`/`resultType` stamps for the
   *  dispatch.  Return `null` for a pair this target has no special form for
   *  and the walker falls through to `exprBinary` — so a target may implement
   *  it partially, and a target that omits it keeps today's behaviour
   *  byte-for-byte. */
  exprTemporalBinary?(
    left: string,
    right: string,
    e: Extract<ExprIR, { kind: "binary" }>,
  ): string | null;

  /** VALUE-OBJECT `==` / `!=` (`a == b`, and `a.equals(b)`, which lowers to
   *  the same node) — the frontend twin of each backend's value-equality leaf.
   *  A value object compares by its fields; where the host's `==` on the
   *  page-side representation compares REFERENCES (a plain JSON object on the
   *  JS frontends, a model class with no `operator ==` on Flutter) the target
   *  renders a structural comparison instead.
   *
   *  Consulted by `emitExpr` FIRST in the binary arm, and only for a node
   *  `isValueObjectEquality` (`_frontend/value-equals.ts`) accepts — so every
   *  scalar comparison is untouched.  Return `null` to fall through to the
   *  other binary seams and `exprBinary`; a target that omits the seam keeps
   *  its host operator. */
  exprValueEquality?(
    left: string,
    right: string,
    e: Extract<ExprIR, { kind: "binary" }>,
  ): string | null;

  /** NUMERIC binary-operand adaptation, for a target whose host language does
   *  not follow Loom's numeric-widening rules by itself.  Two divergences:
   *
   *   - Integer division WIDENS to `decimal` (`a / b` with both operands
   *     integral and the lowered `resultType` `decimal` —
   *     `isIntDivWidenedToDecimal` in `_expr/target.ts`).  Loom says `5 / 2`
   *     is `2.5`; a host whose integer `/` TRUNCATES (F#, like C# and Java)
   *     has to convert the operands itself, or a page body silently computes
   *     `2` where every backend computes `2.5`.
   *   - MIXED numeric operands (`intField + longField`, `price * qty`).
   *     Loom's type system widens along `int → long → decimal`; a host with
   *     no implicit numeric conversions (F#) has to convert the narrower
   *     operand up, or the emitted operator does not typecheck at all.
   *
   *  The four JS frontends and Flutter get both behaviours from their host's
   *  single `number`/`double`-ish numeric tower for free, so they leave this
   *  seam undefined and stay byte-identical.
   *
   *  Consulted by `emitExpr` for EVERY binary op, after `exprTemporalBinary`
   *  and BEFORE `exprBinary`.  Return `null` to fall through to `exprBinary`,
   *  so a target may implement it partially. */
  exprNumericBinary?(
    left: string,
    right: string,
    e: Extract<ExprIR, { kind: "binary" }>,
  ): string | null;

  /** Money-involving binary (`total + shipping`, `price > limit`) — the same
   *  shape as `exprTemporalBinary` above and for a sharper version of the same
   *  reason: `money` is not the host language's numeric type on every target.
   *
   *  The host's operators are wrong on every target whose money is not a
   *  host numeric.  On the four JSX targets money is a `decimal.js` `Decimal`:
   *  `===` compares references and `<`/`>` order `valueOf()` STRINGS
   *  lexicographically, so the shared `jsExprLeaves` routes comparisons through
   *  `Decimal.sub(…)` (`renderJsMoneyBinary`).  On Flutter money is a STRING
   *  (Dart has no decimal type and holds the wire's digits verbatim): `+`
   *  concatenates and `==` compares text, so `'1.5'` and `'1.5000'` — the same
   *  amount — differ.  On Feliz money is an F# `decimal`, whose operators are
   *  right by value; its seam only lifts a `money?` side (`decimal option`).
   *
   *  Consulted by `emitExpr` for EVERY operator, after `exprTemporalBinary` and
   *  before `exprBinary`, with the lowered node's `leftType`/`rightType` stamps
   *  for the dispatch.  Return `null` for a pair this target has no special form
   *  for and the walker falls through to `exprBinary`. */
  exprMoneyBinary?(
    left: string,
    right: string,
    e: Extract<ExprIR, { kind: "binary" }>,
  ): string | null;

  /** A comparison with `null`, where the target types a cell that holds
   *  nothing yet apart from one that was cleared (`undefined`, `null`): the
   *  test has to admit both.  Return `null` to fall through to `exprBinary`. */
  exprNullTest?(
    left: string,
    right: string,
    e: Extract<ExprIR, { kind: "binary" }>,
    ctx: WalkContext,
  ): string | null;

  /** One field of the request an awaited operation sends: the value `e`
   *  renders as, filling a parameter of type `param`.  Absent → verbatim. */
  renderRequestArgument?(value: string, e: ExprIR, param: TypeIR, ctx: WalkContext): string;

  /** A value handed to an action, an extern function or a component, where the
   *  target types an empty cell apart from the value the callee declares.
   *  Omitted → the value as rendered. */
  renderArgument?(value: string, e: ExprIR, ctx: WalkContext): string;

  /** Scalar-intrinsic renderer (`src/util/intrinsics.ts` — `s.toUpper()`,
   *  `n.abs()`, `d.round(2)`, …).  Loom's intrinsic SPELLING is its own; every
   *  backend translates it through a per-language snippet table, and a target
   *  that omits this seam emits the Loom spelling VERBATIM — which is a
   *  compile error wherever the host language spells the op differently
   *  (`toUpper` vs `toUpperCase`) and, worse, silently wrong wherever it
   *  spells it the same but MEANS something else (`replace` = first vs all,
   *  `substring` = start+end vs start+len).
   *
   *  Returning `undefined` means "not an intrinsic on this receiver, or I have
   *  no arm for it" and the caller falls through to its ordinary method-call
   *  emission — so a target may implement this partially.  The four JS targets
   *  supply the shared `_expr/js-intrinsics.ts` table via `jsExprLeaves`
   *  (they emit the same language the TypeScript backend does).  **Feliz and
   *  Flutter supply it too** — each routes to its own leaf table
   *  (`renderFsIntrinsic` in `feliz/fs-expr.ts`, `renderDartIntrinsic` in
   *  `flutter/dart-expr.ts`), deliberately the SAME table its non-view path
   *  uses (the Feliz MVU `update` walk, the Flutter notifier/action walk), so
   *  `s.replace(a, b)` cannot mean one thing in a page body and another in an
   *  action body.  No target is left on the verbatim fallback. */
  renderIntrinsic?(
    receiverType: TypeIR,
    member: string,
    recv: string,
    args: readonly string[],
  ): string | undefined;
}

/**
 * The seams of the page constructs added after the target freeze
 * (`src/util/post-freeze-constructs.ts`).  Only the live framework's targets
 * are typed with this half (`LiveWalkerTarget`), so a seam added here fails
 * to typecheck until the live target renders it, while a frozen framework's
 * target — typed `WalkerTarget` — needs no edit.  Phase ⑦ refuses the
 * construct on every frozen framework and design pack, so the walker never
 * asks a frozen target for it.
 */
export interface LiveWalkerSeams {
  /** The markup for \`OrgSwitch { mine:, others: }\`, the tenant switcher
   *  (\`src/ir/plan/tenant-switch.ts\`). */
  renderOrgSwitch(call: ExprIR, ctx: WalkContext, depth: number): string;
  /** The markup of `FilterBar`, `DateField` and `DateRangeField`, and of a
   *  `Field`, `NumberField` or `SelectField` that does what only a live frontend
   *  has (`src/ir/plan/filter-controls.ts`); `undefined` for any other, which
   *  the pack's own template renders. */
  renderFilterControl(
    call: ExprIR & { kind: "call" },
    ctx: WalkContext,
    depth: number,
    head: {
      readonly labelText: string;
      readonly error: string | undefined;
      readonly errorId: string | undefined;
    },
  ): string | undefined;
  /** The session user the shell binds, on its own: null where nobody is signed
   *  in (\`currentUser != null\` on a public page).  A claim read goes through
   *  \`renderCurrentUserAccess\`. */
  renderCurrentUser(): string;
}

/** A live framework's walker target: the frozen-era contract plus every
 *  post-freeze seam. */
export type LiveWalkerTarget = WalkerTarget & LiveWalkerSeams;
