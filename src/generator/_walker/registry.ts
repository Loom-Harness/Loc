// ---------------------------------------------------------------------------
// Walker primitive registry — the typed dispatch table the shared walker core
// (`walker-core.ts`) renders every frontend's primitives through, Phoenix
// LiveView included.
//
// One entry per closed-primitive-library name (`Stack`, `Heading`,
// `Button`, …).  The entry carries:
//
//   - `group`              : layout / sub — drives the language-side
//                            admissibility sets in
//                            src/language/walker-stdlib.ts.
//   - `admissibleInSource` : whether the validator accepts the name
//                            as a v2 `BuilderCall` type without it
//                            resolving to a user-declared type.
//   - `tsx`                : the shared renderer, which renders through
//                            the active target's seams and design pack,
//                            or undefined for a sub-primitive its parent
//                            consumes inline (`Tab`, `Column`).
//
// Without this registry the walker hand-codes a `switch` over primitive
// names and the language-side stdlib mirrors it with three
// `ReadonlySet<string>` exports — sources of truth kept in sync by code
// review.  Instead:
//
//   - The walker consumes `WALKER_PRIMITIVES[name].tsx?.(call, ctx,
//     depth)`.  No switches.
//   - The language-side stdlib's three sets are pinned to this
//     registry by `test/language/walker-stdlib-completeness.test.ts`
//     — drift surfaces as a test failure, not as a runtime gap.
//
// Adding a 34th layout primitive is now a one-file change here +
// implementing the renderer(s); the language-side set is verified
// against the registry by the completeness test, and the walkers
// pick the renderer up via this registry without code changes.
//
// Layering note: this module lives under `src/generator/` so it can
// import the per-platform renderer functions.  `src/language/` does
// NOT import this module — the language-side admissibility sets in
// walker-stdlib.ts are hand-listed and pinned via a test.  This
// preserves the one-directional rule "language/ knows nothing about
// generator/" from CLAUDE.md.
// ---------------------------------------------------------------------------

import type { ExprIR } from "../../ir/types/loom-ir.js";
import type { A11yContract } from "./a11y.js";
import { emitApps } from "./primitives/apps.js";
// Re-exported emitters from the React/TSX walker.  Each function
// takes `(call, ctx, depth)` and returns the JSX fragment.
import { emitChart } from "./primitives/chart.js";
import { emitCodeBlock } from "./primitives/code-block.js";
import { emitAction, emitButton, emitQueryView } from "./primitives/controls.js";
import { emitDataGrid } from "./primitives/data-grid.js";
import {
  emitAlert,
  emitBadge,
  emitBreadcrumbs,
  emitDivider,
  emitPaper,
  emitSkeleton,
  emitSlot,
  emitStat,
} from "./primitives/display.js";
import { emitDropdown } from "./primitives/dropdown.js";
import { emitFileLink } from "./primitives/file-link.js";
import { emitFor } from "./primitives/for.js";
import {
  emitCreateForm,
  emitDestroyForm,
  emitModal,
  emitOperationForm,
  emitWorkflowForm,
} from "./primitives/forms.js";
import {
  emitFrame,
  emitNav,
  emitNavLink,
  emitNavSection,
  emitSubframe,
} from "./primitives/frame.js";
import { emitIcon } from "./primitives/icon.js";
import { emitIdLink } from "./primitives/id-link.js";
import {
  emitField,
  emitFileUpload,
  emitFilterControl,
  emitMultilineField,
  emitNumberField,
  emitPasswordField,
  emitSelectField,
  emitToggle,
} from "./primitives/inputs.js";
import { emitInstanceView } from "./primitives/instance-view.js";
import {
  emitCard,
  emitContainer,
  emitGrid,
  emitGroup,
  emitSection,
  emitStack,
  emitSticky,
  emitTabs,
  emitToolbar,
} from "./primitives/layout.js";
import { emitLocaleSwitcher } from "./primitives/locale-switcher.js";
import { emitOrgSwitch } from "./primitives/org-switch.js";
import { emitProvenanceInfo } from "./primitives/provenance-info.js";
import { emitTable } from "./primitives/table.js";
import {
  emitAnchor,
  emitAvatar,
  emitBold,
  emitDateDisplay,
  emitEmpty,
  emitEnumBadge,
  emitHeading,
  emitImage,
  emitInlineCode,
  emitItalic,
  emitKeyValueRow,
  emitLoader,
  emitMoney,
  emitText,
} from "./primitives/text.js";
import { emitTimeline } from "./primitives/timeline.js";
import type { ChildSlot } from "./target.js";
import type { WalkContext as TsxWalkContext } from "./walker-core.js";

/** Renderer signature for the React/TSX target.  Returns the
 *  rendered JSX fragment.  Reads/writes pass through `ctx` (the
 *  TSX walker's combined `WalkEnv & Sink`). */
export type TsxRenderer = (
  call: ExprIR & { kind: "call" },
  ctx: TsxWalkContext,
  depth: number,
  /** The KIND of slot this call lands in — a children SEQUENCE or a
   *  single-expression VALUE slot (see `ChildSlot`).  Only the primitives
   *  that SPLICE a list (`For`) read it; every other renderer takes three
   *  parameters and is assignable unchanged. */
  slot?: ChildSlot,
) => string;

/** Grouping — drives the language-side admissibility sets:
 *    layout → top-level layout / display / formatter primitives.
 *    sub    → sub-elements only valid nested inside a parent
 *             (`Tab` inside `Tabs`, `Column` inside `Table`). */
export type PrimitiveGroup = "layout" | "sub";

export interface PrimitiveDef {
  group: PrimitiveGroup;
  /** Whether the validator accepts this name as a v2 `BuilderCall`
   *  type without it resolving to a user-declared type.  Always
   *  true today — kept as an explicit flag so future "internal-only"
   *  primitives (lowered to via IR rewrites, never written by users)
   *  can opt out by setting this to false. */
  admissibleInSource: boolean;
  /** This primitive takes an `of:` argument that is an API/PROJECTION READ, so
   *  a target which MATERIALISES reads (rather than hoisting them inline at the
   *  call site) has to collect it.
   *
   *  Only the two non-JSX targets care: Feliz turns each read into a Model
   *  field + `Msg` case + init `Cmd` + update arm, and Flutter into a Riverpod
   *  provider.  Enumerating the read-bearing primitives BY NAME in each
   *  collector is a copy of a list that must match this registry, and a new
   *  primitive gets missed by both: a chart-only page names a Model field
   *  nothing declared (Feliz) and watches a provider nothing wrote (Flutter).
   *  So the fact is declared HERE, where primitives are declared, and both
   *  collectors ask `isOfReadPrimitive` (see `_walker/of-reads.ts`).
   *
   *  Adding a read-bearing primitive is this flag, and nothing else. */
  readsOf?: true;
  /** React/TSX target renderer, or undefined if the TSX walker does
   *  NOT dispatch on this primitive directly (e.g. `Tab`/`Column` only
   *  appear as children of their parent, which consumes them inline). */
  tsx?: TsxRenderer;
  /** WCAG 2.2 AA obligation this primitive's emit must clear — the
   *  single source of truth for the a11y semantics later phases render
   *  (accessibility.md).  Either `"presentational"` (no ARIA obligation)
   *  or a concrete `A11yObligation`.  REQUIRED: a new primitive without
   * an a11y decision fails to type-check. is data only — no
   *  emit consumes it yet. */
  a11y: A11yContract;
}

/** The typed dispatch table.  Single source of truth: adding a new
 *  primitive here + writing the renderer(s) is all it takes.  The
 *  language-side admissibility sets in walker-stdlib.ts are pinned
 *  to this table by test/language/walker-stdlib-completeness.test.ts. */
export const WALKER_PRIMITIVES: Record<string, PrimitiveDef> = {
  // --- Layout / surface --------------------------------------------------
  // Generic flex/grid/surface containers carry no ARIA obligation of their
  // own — their children carry the semantics.  Exceptions below (Tabs,
  // Toolbar, Breadcrumbs, Section, Card) own a role/landmark or contribute
  // to heading-level derivation.
  Stack: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitStack,
    a11y: "presentational",
  },
  Group: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitGroup,
    a11y: "presentational",
  },
  Grid: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitGrid,
    a11y: "presentational",
  },
  Container: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitContainer,
    a11y: "presentational",
  },
  // Composite widget: a `tablist` owning `Tab`s, arrow-key navigable.
  Tabs: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitTabs,
    a11y: { role: "tablist", keyboard: "arrows", owns: "Tab" },
  },
  // A `toolbar` groups controls and needs an accessible name (aria-label).
  Toolbar: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitToolbar,
    a11y: { role: "toolbar", needsName: true },
  },
  Empty: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitEmpty,
    a11y: "presentational",
  },
  // A card is visual grouping, not a landmark, but it increments the
  // heading-nesting depth used to derive `Heading` levels.
  Card: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitCard,
    a11y: { nesting: true },
  },
  Paper: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitPaper,
    a11y: "presentational",
  },
  // A breadcrumb trail is a navigation landmark (`<nav aria-label>`).
  Breadcrumbs: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitBreadcrumbs,
    a11y: { landmark: "navigation", needsName: true },
  },
  // Description-list row (`<dt>`/`<dd>`) — native semantics, no ARIA.
  KeyValueRow: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitKeyValueRow,
    a11y: "presentational",
  },
  // --- Semantic anchor target + sticky-position wrapper ---------
  // A `<section>` is a region landmark (when named) and increments the
  // heading-nesting depth.
  Section: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitSection,
    a11y: { landmark: "region", nesting: true },
  },
  Sticky: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitSticky,
    a11y: "presentational",
  },
  // --- Inputs ------------------------------------------------------------
  // (`Switch` is deliberately absent: docs/page-metamodel.md removed it from
  // the closed set — control-flow `Switch` is subsumed by `match`, and the
  // boolean input is `Toggle`.)
  // Every input associates a `<label>` with its control + wires
  // aria-invalid/aria-describedby to the validation error.
  Field: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitField,
    a11y: { labelled: "associate" },
  },
  NumberField: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitNumberField,
    a11y: { labelled: "associate" },
  },
  PasswordField: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitPasswordField,
    a11y: { labelled: "associate" },
  },
  // A boolean toggle is a `switch` with an associated label.
  Toggle: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitToggle,
    a11y: { role: "switch", labelled: "associate" },
  },
  MultilineField: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitMultilineField,
    a11y: { labelled: "associate" },
  },
  SelectField: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitSelectField,
    a11y: { labelled: "associate" },
  },
  DateField: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitFilterControl,
    a11y: { labelled: "associate" },
  },
  // Two day inputs in a group its label names.
  DateRangeField: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitFilterControl,
    a11y: { role: "group", labelled: "associate" },
  },
  // The controls that narrow a list: a search landmark.
  FilterBar: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitFilterControl,
    a11y: { landmark: "search", needsName: true },
  },
  // A standalone file-upload input bound to a `File`-typed state field.
  // The JSX frontends POST the file to `/files` and bind the returned FileRef;
  // Phoenix has no such endpoint, so the HEEx renderer uses the LiveView-native
  // `allow_upload`/`<.live_file_input>` flow (a channel-streamed upload consumed
  // into the bound state assign) — see `heexTarget.renderFileUpload`.
  FileUpload: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitFileUpload,
    a11y: { labelled: "associate" },
  },
  // --- Display -----------------------------------------------------------
  // A loading spinner announces busy state politely.
  Loader: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitLoader,
    a11y: { role: "status", live: "polite", busy: true },
  },
  // The language picker.  No arguments: the shipped locales are a fact about the
  // system.  React renders the generated `LocaleSwitcher` component; HEEx a
  // `<select>` that writes the `<namespace>_locale` cookie and reloads under `?lang=`.
  LocaleSwitcher: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitLocaleSwitcher,
    // A native `<select>` (its built-in role needs no `role=`) that must carry a
    // discernible name: every target labels it with the active locale (`aria-label`).
    a11y: { needsName: true },
  },
  // The tenant switcher over the two routes its arguments name.  A native
  // `<select>` and a search box, named by the generated component.
  OrgSwitch: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitOrgSwitch,
    a11y: { needsName: true },
  },
  // The apps the gateway in front of this ui serves, fetched at run time from
  // the gateway's own list (`GATEWAY_APPS_PATH`): one link per app, or nothing
  // outside a gateway.  No arguments: no ui names another.
  Apps: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitApps,
    a11y: { landmark: "navigation", needsName: true },
  },
  // A link needs discernible text (native `<a href>` role="link").
  Anchor: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitAnchor,
    a11y: { needsName: true },
  },
  Image: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitImage,
    a11y: { needsAlt: true },
  },
  // The frame around every routed page and its menus (`primitives/frame.ts`).
  // `Frame` renders only as a `frame:` value; a `NavLink` marks the link to
  // the current page active.
  // The frame renders the banner / main / contentinfo landmark regions; the
  // landmark vocabulary names them as page regions.
  Frame: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitFrame,
    a11y: { landmark: "region" },
  },
  // The sub-frame of an area, inside the frame: adds a side column and a top bar
  // but no landmark of its own (the frame's `<main>` already holds it).
  Subframe: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitSubframe,
    a11y: "presentational",
  },
  Nav: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitNav,
    a11y: { landmark: "navigation", needsName: true },
  },
  // A section is a labelled group of links, named by its heading.
  NavSection: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitNavSection,
    a11y: { role: "group", needsName: true },
  },
  NavLink: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitNavLink,
    a11y: { needsName: true },
  },
  // A menu button: the trigger opens a `role="menu"` of the items, named by
  // `label:`, with keyboard open/close and focus return (`primitives/dropdown.ts`).
  Dropdown: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitDropdown,
    a11y: { role: "menu", needsName: true },
  },
  Avatar: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitAvatar,
    a11y: { needsAlt: true },
  },
  // Children passthrough — carries no semantics of its own.
  Slot: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitSlot,
    a11y: "presentational",
  },
  // Heading level is derived from Section/Card nesting depth — never authored.
  Heading: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitHeading,
    a11y: { headingLevel: "derive" },
  },
  Text: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitText,
    a11y: "presentational",
  },
  // Inline-emphasis primitives — `<strong>`/`<em>`/`<code>` spans on
  // every target, through its design pack.
  // Native inline semantics; no ARIA obligation.
  Bold: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitBold,
    a11y: "presentational",
  },
  Italic: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitItalic,
    a11y: "presentational",
  },
  InlineCode: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitInlineCode,
    a11y: "presentational",
  },
  // A command control — button role, accessible name, Enter/Space activation.
  Button: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitButton,
    a11y: { role: "button", needsName: true, keyboard: "activate" },
  },
  // A stat tile is decorative presentation of a value (proposal example).
  Stat: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitStat,
    a11y: "presentational",
  },
  Badge: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitBadge,
    a11y: "presentational",
  },
  Divider: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitDivider,
    a11y: { role: "separator" },
  },
  // A data table — native `<table>` semantics; Column supplies columnheaders.
  Table: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitTable,
    a11y: { role: "table", owns: "Column" },
  },
  // TanStack-Table-backed grid (multi-sort / per-column filters / column
  // visibility).  React-only for now: it emits a hook-bearing child component,
  // which the other frontends need their own port of.  LiveView refuses it
  // (`loom.datagrid-unsupported-target`) — it would need a server round-trip
  // per interaction, a different design, not a markup mapping.
  DataGrid: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitDataGrid,
    a11y: { role: "table", owns: "Column" },
  },
  // Kind-discriminated (line | bar) chart over a GROUPED query-time projection
  // (M-T1.3).  The `tsx` renderer serves react — all eight packs, each
  // binding its own charting library — AND, through the `renderChartData` seam
  // plus their procedural packs, Feliz and Flutter, which render it as inline
  // SVG / a `CustomPainter` with no library at all.  HEEx overrides the whole
  // primitive (`renderChart`) on the same terms: the rows are already server-side in an assign, so
  // the geometry is arithmetic (`renderChart` → the generated `AppChart.chart/1`
  // component).  Vue, Svelte and Angular render it too — one SHARED template
  // per format (`vue/`, `sveltekit/`, `angular/` `primitive-chart.hbs`) that
  // the loader merges into every pack of that format, which is why they carry
  // no per-pack entry (see `CHART_PRIMITIVES` in
  // `_packs/required-primitives.ts`).  So the capability table
  // (`src/util/target-capabilities.ts`) marks `Chart` supported on all seven,
  // and `loom.target-unsupported#chart` gates only a not-yet-ported FUTURE
  // frontend.
  // A chart is an image of data: `role="img"` + a derived `aria-label`.
  Chart: {
    group: "layout",
    admissibleInSource: true,
    readsOf: true,
    tsx: emitChart,
    a11y: { role: "img", needsName: true },
  },
  Money: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitMoney,
    a11y: "presentational",
  },
  DateDisplay: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitDateDisplay,
    a11y: "presentational",
  },
  EnumBadge: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitEnumBadge,
    a11y: "presentational",
  },
  // A link to an entity — link text derived from the entity display.  Dispatched
  // through `primitives/id-link.ts`, which null-guards an OPTIONAL reference
  // (`Location id?`) and delegates the link markup itself, unchanged, to the
  // pack-contract emitter in `primitives/controls.ts` (M-T1.33).
  IdLink: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitIdLink,
    a11y: { needsName: true },
  },
  // A download link for a `File` field — a plain `<a href download>` labelled
  // by the FileRef `key`.  Built inline via the target markup seams (no pack
  // template); Feliz and HEEx override the whole primitive (`renderFileLink`).
  // A link needs discernible text (the file's `key`).
  FileLink: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitFileLink,
    a11y: { needsName: true },
  },
  // A "?" disclosure over a `provenanced` field's lineage — a native
  // `<details>`/`<summary>` (no design-pack component, no client state) that
  // expands to the rule id + computed value + the input list that produced the
  // value.  The JSX frontends render it from the shared emitter; Feliz and
  // HEEx override the whole primitive (`renderProvenanceInfo`).
  // Native disclosure carries its own semantics — no ARIA obligation.
  ProvenanceInfo: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitProvenanceInfo,
    a11y: "presentational",
  },
  // Entity audit trail (docs/audit.md) — the `AuditEntry[]` a backend serves at
  // `GET /<agg>/{id}/history`, as an ordered list of what changed, when and by
  // whom.  Native `<ol>`/`<li>`/`<time>`/`<dl>`, like ProvenanceInfo: no
  // design-pack component to keep in sync across 13 packs, no client state, and
  // a timeline IS an ordered list — saying so in HTML beats styling a `<div>`.
  // HEEx renders it too (`renderTimeline`): Phoenix serves the endpoint.
  // `<ol>` carries its own list semantics — no ARIA obligation.
  Timeline: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitTimeline,
    a11y: "presentational",
  },
  // Loading placeholder — content hidden from AT (aria-busy) while pending.
  Skeleton: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitSkeleton,
    a11y: { busy: true, live: "polite" },
  },
  // An alert announces assertively.
  Alert: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitAlert,
    a11y: { role: "alert", live: "assertive" },
  },
  QueryView: {
    group: "layout",
    admissibleInSource: true,
    readsOf: true,
    tsx: emitQueryView,
    a11y: "presentational",
  },
  // A dialog — role, aria-modal, named, focus trap + restore on close.
  Modal: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitModal,
    a11y: { role: "dialog", modal: true, needsName: true, focus: "trap-restore" },
  },
  // The state fields of one workflow instance: a `QueryView` ladder around rows,
  // all native semantics.
  InstanceView: {
    group: "layout",
    admissibleInSource: true,
    readsOf: true,
    tsx: emitInstanceView,
    a11y: "presentational",
  },
  // --- Code / icon primitives ------------------------------------
  CodeBlock: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitCodeBlock,
    a11y: "presentational",
  },
  // Decorative by default (aria-hidden inside a named control); a standalone
  // meaning-bearing icon needs a name (accessibility.md open question 1).
  Icon: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitIcon,
    a11y: { decorativeByDefault: true },
  },
  // --- Named-leaf form variants (post-#512) ------------------------------
  // A form is a named landmark; submit success/error announce via live regions
  // (derived structure) and fields self-associate their labels.
  CreateForm: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitCreateForm,
    a11y: { landmark: "form", needsName: true, live: "polite" },
  },
  OperationForm: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitOperationForm,
    a11y: { landmark: "form", needsName: true, live: "polite" },
  },
  WorkflowForm: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitWorkflowForm,
    a11y: { landmark: "form", needsName: true, live: "polite" },
  },
  // Confirmation-only destroy form (loom-forms.md).  HEEx renders a
  // confirm-delete `<.button>` wired to the aggregate's delete context function
  // (`heexTarget.renderDestroyForm`).
  DestroyForm: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitDestroyForm,
    a11y: { landmark: "form", needsName: true },
  },
  // --- Action primitive --------------------------------------------------
  // A command control like Button; name derived from the operation (or the
  // `label:` hint when icon-only), Enter/Space activation.
  Action: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitAction,
    a11y: { role: "button", needsName: true, keyboard: "activate" },
  },
  // --- For-comprehension — list rendering with an item lambda.
  // TSX `.map` + keyed Fragment / Vue `v-for` / Svelte `{#each}` via
  // the target's `renderForEach` seam; HEEx `for`-comprehension block.
  // Structural repeat — the rendered items carry their own semantics.
  For: {
    group: "layout",
    admissibleInSource: true,
    tsx: emitFor,
    a11y: "presentational",
  },
  // --- Sub-element primitives (always nested inside a parent) ----------
  // `Tab` is consumed inline by `Tabs`; `Column` by `Table`.  Validator
  // accepts them as builder-call types; neither has a renderer of its own.
  Tab: { group: "sub", admissibleInSource: true, a11y: { role: "tab", needsName: true } },
  Column: {
    group: "sub",
    admissibleInSource: true,
    a11y: { role: "columnheader", needsName: true },
  },
};

/** Names of every primitive in the named group, lexically sorted.
 *  Consumed by `test/language/walker-stdlib-completeness.test.ts`
 *  to pin the language-side sets against this registry. */
export function namesInGroup(group: PrimitiveGroup): string[] {
  return Object.keys(WALKER_PRIMITIVES)
    .filter(
      (k) => WALKER_PRIMITIVES[k]!.group === group && WALKER_PRIMITIVES[k]!.admissibleInSource,
    )
    .sort();
}
