import type { FormScalarKind } from "./form-spec.js";
// ---------------------------------------------------------------------------
// View-model types for the template-pack rendering layer.
//
// View-models are framework-neutral: they carry every *decision* the
// generator has made (humanized labels, formatter choice per type,
// link targets) but no UI-library-specific text.  Every pack
// (Mantine, shadcn, MUI, chakra, coreComponents) renders against the same VMs.
//
// VMs lean on string-typed JS expression slots (`valueExpr`,
// `errorExpr`) where the template needs to splice raw JS.  Templates
// are responsible for placing these inside `{}`/`{{{ }}}` JSX braces;
// preparers are responsible for ensuring the expressions evaluate
// correctly in the surrounding scope.
//
// Scope: only the VMs consumed by the live preparers + walker survive.
// The archetype-era VMs (ListPageVM / DetailPageVM / NewPageVM /
// WorkflowFormVM / ViewTablePageVM / HomeVM / OperationModalVM /
// ColumnVM / FieldRowVM / BreadcrumbSegmentVM / MainVM) were deleted
// alongside their preparers + templates when the walker became the
// single codegen path.
// ---------------------------------------------------------------------------

/** Theme view-model — semantic design tokens, framework-neutral.
 *  Each pack's `theme` template projects these tokens to its idiom:
 *  Mantine emits a `createTheme(...)` config with the shade arrays
 *  baked in; shadcn emits CSS variables on :root; MUI / chakra use
 *  their own theming APIs.  Defaults are applied by the preparer so
 *  every generated app gets a coherent baseline even when the DSL
 *  declares no `theme { ... }` block. */
export interface ThemeVM {
  /** 10-shade brand colour ramp.  Index 6 anchors the user's input
   *  hex; the rest are interpolated against white (lighter half) and
   *  black (darker half) using HSL lightness. */
  brandShades: string[];
  /** 10-shade neutral / surface colour ramp, same indexing scheme. */
  neutralShades: string[];
  /** 10-shade secondary brand ramp.  Only populated when the DSL
   *  `theme { secondary: ... }` token is set; otherwise mirrors
   *  `brandShades` so packs that always read `secondaryShades` get
   *  a sensible baseline. */
  secondaryShades: string[];
  /** 10-shade accent ramp (third accent slot). */
  accentShades: string[];
  /** Semantic 10-shade ramps — success / warning / error.  Each
   *  defaults to a pack-agnostic green / amber / red when the DSL
   *  leaves the token blank, so packs that always project these
   *  slots get a coherent baseline. */
  successShades: string[];
  warningShades: string[];
  errorShades: string[];
  /** Default border radius for primitives — "xs" / "sm" / "md" /
   *  "lg" / "xl".  Mantine reads it directly; shadcn maps to
   *  `--radius` CSS variable. */
  radius: string;
  /** Body / heading font-family value, verbatim — exactly as the
   *  template should embed it inside the JSON-stringified config.
   *  Includes the full fallback chain. */
  fontFamily: string;
  /** Monospace font-family for code / id displays. */
  fontFamilyMonospace: string;
  /** Initial colour scheme — `"light"`, `"dark"`, or `"auto"`.
   *  Packs that support theme toggling read this as the boot-time
   *  default. */
  colorScheme: "light" | "dark" | "auto";
}

/** A single import statement to emit at the top of a generated
 *  module.  `specifier` is the imported symbol exactly as written
 *  on the import line — for default imports this is just the local
 *  name (`OrderList`); for named imports it can include braces. */
export interface ImportVM {
  /** Name binding as it appears between `import` and `from`, e.g.
   *  "OrderList" or "{ Routes, Route }". */
  specifier: string;
  /** Module path including any `.tsx` / `.ts` discriminator the
   *  target tsconfig requires.  React frontend uses Bundler
   *  resolution so extension-less is correct. */
  from: string;
}

/** A single React Router route the App.tsx Routes block emits. */
export interface RouteVM {
  /** URL pattern, e.g. "/orders/:id". */
  path: string;
  /** JSX expression for the `element` prop, verbatim — e.g.
   *  "<OrderDetail />". */
  elementJsx: string;
}

// Nav view-models moved to `src/generator/_frontend/menu-emitter.ts`
// (shared with the Svelte app shell); re-exported here so the React
// templates' import path stays stable.
import type { NavSectionVM } from "./menu-emitter.js";

export type { NavEntryVM, NavSectionVM } from "./menu-emitter.js";

/** Top-level view-model for the App.tsx shell. */
export interface AppShellVM {
  /** Where "/" leads in an app with no page there; read by the live pack. */
  startPath?: string;
  /** Humanised system name for the header brand mark. */
  systemNameHuman: string;
  /** Eager imports the shell itself needs (the i18n runtime, named-layout
   *  slot components). */
  imports: ImportVM[];
  /** Routed page components, each rendered as
   *  `const <specifier> = React.lazy(() => import("<from>"))` so every page
   *  lands in its own chunk.  The shell wraps each layout's `<Outlet />` in a
   *  `Suspense` whose fallback is the pack's loader. */
  lazyPages: ImportVM[];
  /** Every route the Router renders inside the AppShell chrome, in
   *  source order.  Pages under `frame: none` are routed via
   *  `outOfShellRoutes` instead — they mount at the top of the
   *  router with no header / sidebar / main padding. */
  routes: RouteVM[];
  /** Routes that mount OUTSIDE the AppShell chrome — the pages
   *  under `frame: none`.  Rendered as sibling `<Route>`
   *  entries to the AppShell layout-route in App.tsx.  Empty when
   *  no page opted out, in which case the template emits zero
   *  out-of-shell route entries. */
  outOfShellRoutes: RouteVM[];
  /** One entry per area `frame:`.  Each emits a `function <Name>Layout() { … }`
   *  component in App.tsx plus a matching `<Route element={<Name>Layout />}>`
   *  wrapping the area's routes. */
  namedLayouts: NamedLayoutVM[];
  /** True when `namedLayouts.length > 0`.  Drives conditional pack
   *  imports in the AppShell template — Box/Card/Container/Grid/Image/
   *  Badge are pre-imported for frame JSX and are unused (Biome
   *  flags) when no area frame exists. */
  hasNamedLayouts: boolean;
  /** True when at least one area frame uses programmatic
   *  navigation.  Gates the `useNavigate` import — unused otherwise. */
  anyLayoutUsesNavigate: boolean;
  /** One section per construct kind that has at least one entry. */
  navSections: NavSectionVM[];
  /** Whether the deployable is `auth: ui`.  Drives the per-entry `requiresJs`
   *  wrap (only gated entries carry one). */
  authUi: boolean;
  /** True when `auth: ui` AND at least one nav entry is gated (`requiresJs`).
   *  Gates the `useSession` import + `currentUser` binding so they're emitted
   *  only when actually consumed — an unused binding would be a Biome error in
   *  the generated project.  False ⇒ byte-identical to non-auth output. */
  navUsesSession: boolean;
  /** App-shell chrome text tokens (M-T1.11, pack-chrome).  Each is either the
   *  raw source string (byte-identical, i18n off) or a `{t("chrome.<name>", …)}`
   *  interpolation (i18n on) the shell template drops into its 404 / skip-link
   *  text position.  The template renders them via `{{{notFoundText}}}` /
   *  `{{{skipToContentText}}}` (raw triple-stache, so the `t()` call isn't
   *  HTML-escaped).  Optional: only the React shell threads them today; the
   *  other frontends' shells stay on their raw templates until ported. */
  notFoundText?: string;
  skipToContentText?: string;
  /** The header's `<LocaleSwitcher />` (React), or empty when fewer than two
   *  locales ship.  Spliced raw (`{{{localeSwitcherJsx}}}`). */
  localeSwitcherJsx?: string;
  /** `useLocale();` — the root component's subscription to the locale store, or
   *  empty.  Spliced raw as the first statement of `App`. */
  useLocaleStatement?: string;
  /** `aria-label` attribute fragment (NO leading space) for the route-level
   *  `Suspense` fallback shown while a lazy page chunk downloads. */
  routeLoadingAria?: string;
  /** `aria-label` attribute fragment (NO leading space — the template keeps the
   *  surrounding whitespace) for the primary-navigation landmark — the raw
   *  `aria-label="Primary navigation"` when i18n is off (byte-identical), else a
   *  `t("chrome.primaryNav", …)` binding in the frontend's attribute form.
   *  Rendered via `{{{primaryNavAria}}}`. */
  primaryNavAria?: string;
  /** The app-level error boundary's "Something went wrong" heading.  Two tokens
   *  because the packs put the SAME string in different positions: a TEXT child
   *  (`<AlertTitle>{{{errorTitleText}}}</AlertTitle>` — shadcn, shadcnVue) or a
   *  `title=` ATTRIBUTE on the alert component (`{{{errorTitleAttr}}}` — mantine,
   *  vuetify).  Both are the raw source string when i18n is off. */
  errorTitleText?: string;
  errorTitleAttr?: string;
  /** `aria-label` attribute fragments (NO leading space) for the mobile nav
   *  toggle.  Two keys, not one: chakra spells it "Open menu", the
   *  shadcn/flowbite family "Toggle navigation" — a pack renders whichever token
   *  matches the string it already carried, so i18n-off stays byte-identical. */
  openMenuAria?: string;
  toggleNavAria?: string;
  /** The "Back to home" recovery link, shared by the error boundary's button and
   *  the 404 page's anchor.  The 404's `← ` prefix is decoration the template
   *  keeps outside the token, so i18n-off still renders `← Back to home`. */
  backToHomeText?: string;
  /** The crash panel's reload action and correlation-id label (reference pack). */
  reloadText?: string;
  crashReferenceText?: string;
}

/** An area-frame wrapper view-model: the layout route that holds the area's
 *  pages, with the frame's pre-walked JSX. */
export interface NamedLayoutVM {
  name: string;
  /** The frame uses a `Button { to: }` (or other primitive that
   *  lowers to `navigate(...)`).  Template injects
   *  `const navigate = useNavigate()` at the top of the wrapper
   *  function when set. */
  usesNavigate: boolean;
  /** The frame renders a gated `NavLink`: the wrapper binds `currentUser`. */
  usesCurrentUser?: boolean;
  /** The pages routed through this frame (page name + path JSX). */
  routes: RouteVM[];
}

/** A single form input.  Picked per field type by the preparer:
 *  string → field-input-string, int/long → field-input-int, etc.
 *  Value-objects compose recursively: the preparer returns the
 *  Fieldset VM with `children: FormFieldVM[]`, the renderer walks
 *  them in TS, pre-renders each child, then joins the HTML into
 *  `innerHtml` before rendering the parent template.
 *
 *  Fields whose template doesn't need a particular optional
 *  field leave it undefined; templates index-only into the keys
 *  they care about. */
export interface FormFieldVM {
  /** A select that can be set back to nothing (an optional field). */
  clearable?: true;
  /** Logical template name. */
  template: string;
  /** Set on an optional value object (`field-input-valueobject`): the group is
   *  opt-in, and `zeroTs` is the object its presence box seeds
   *  (`_frontend/form-optional-group.ts`). */
  optionalGroup?: { zeroTs: string };
  /** Set on a scalar / enum / reference collection: rendered by the active
   *  framework's collection input (`_frontend/form-array-input.ts`), not a pack
   *  template.  `enum` carries its values, `ref` its picker's option source. */
  arrayInput?:
    | { kind: "enum"; valuesJson: string }
    | { kind: "ref"; optionsExpr: string; hookVar: string; hasDisplay: boolean }
    | { kind: "scalar"; element: FormScalarKind };
  /** A `field-input-file` that holds a list of files. */
  many?: true;
  /** RHF dotted path (e.g. "customerId", "price.amount"). */
  path: string;
  /** Humanised label, derived from the leaf path segment so nested
   *  value-object fields render as "Amount" not "price.amount". */
  label: string;
  /** The model-identity catalog key of {@link label}
   *  (`Projects.Task.field.title`, `src/util/model-text-key.ts`) when the field
   *  is a declared field of a model type; absent for a form input that names
   *  no model fact (an operation parameter with no same-named field). */
  labelKey?: string;
  /** For an enum select: the identity key of each of `enumValuesJson`'s
   *  values, in the same order (`Projects.Status.value.Draft`). */
  enumValueKeys?: string[];
  /** Stable testid for Playwright drivers. */
  testId: string;
  /** RHF errors expression — `errors.customerId?.message` or
   *  `errors.price?.amount?.message` (dotted path → optional-chained
   *  access).  Templates splice via `error={{expr errorExpr}}`. */
  errorExpr: string;
  /** Local variable name for `useXList().data` in id-select fields. */
  hookVar?: string;
  /** Target aggregate's display field name (becomes the option label). */
  displayField?: string;
  /** The id-select picker's OPTION SOURCE, already resolved against the shape
   *  the target's list route actually serves — `(<hookVar>.data?.items ?? [])`
   *  for the paged auto-`findAll`, `(<hookVar>.data ?? [])` for a declared
   *  `find all(): T[]`, whose signature makes the route return a bare array.
   *
   *  Resolved HERE, not in the pack template: the shape is a model fact
   *  (`isPagedAllRead`), and twelve packs each spelling it themselves is twelve
   *  chances to get it wrong — as all twelve did, hard-coding `.items`.  On a
   *  typed client that is a compile error; elsewhere `(x.data?.items ?? [])`
   *  quietly evaluates to `[]` and the dropdown is simply empty. */
  optionsExpr?: string;
  /** Pre-quoted JSON literal for the `placeholder` attribute on the
   *  fallback id-text field (when target / display is missing). */
  placeholderJson?: string;
  /** Pre-quoted JSON array literal for the enum-select `data` prop. */
  enumValuesJson?: string;
  /** `field-input-variant`: the variants the select offers.  `zeroTs` is the value
   *  choosing one starts on, its tag included. */
  variants?: readonly {
    tag: string;
    label: string;
    /** The catalog key of its name; absent for a scalar. */
    labelKey?: string;
    zeroTs: string;
    children: FormFieldVM[];
  }[];
  /** Recursive children for value-object Fieldsets.  Renderer walks
   *  these, pre-renders each, joins into `innerHtml`. */
  children?: FormFieldVM[];
  /** Set on a field-array (`X[]` of a value-object / entity part): the
   *  element's sub-field VMs, keyed by their BARE sub-path (`sku`, not
   *  `items.sku`) so a dynamic-row template can splice the runtime index
   *  (`items.${index}.sku`).  Present only for object arrays — a scalar array
   *  leaves it undefined (stub / comma-separated).  A pack template renders
   *  `rowFields` as repeatable rows (React `useFieldArray`, Feliz MVU list …);
   *  a pack that doesn't yet ignores it and keeps the disabled stub. */
  rowFields?: FormFieldVM[];
  /** The row element's DSL name (`LineItem`) — the subject of the add-button's
   *  whole-sentence label (`chrome.addItem.<name>`). */
  elementName?: string;
  /** Pascal-cased array name (`Items`) — for the hoisted `useFieldArray` var
   *  names a dynamic-row template references (`appendItems` / `removeItems`). */
  arrayPascal?: string;
  /** JSON literal for a fresh appended row (`{ sku: "", qty: 0 }`) — the
   *  argument to RHF `append(...)` in the Add button. */
  defaultRowJson?: string;
  /** Set on a numeric row sub-field so a dynamic-row register uses
   *  `{ valueAsNumber: true }` (RHF coerces the string input to a number, so a
   *  `z.number()` schema validates). */
  valueAsNumber?: boolean;
  /** Set on a row sub-field: the RHF error access for THAT row, index-spliced
   *  (`errors.legs?.[index]?.voyage?.message`).  A row sub-field's own
   *  `errorExpr` is built from its BARE sub-path (`errors.voyage?.message`) and
   *  so points at nothing — the errors object is shaped like the form values,
   *  where the sub-field lives under the array element.  Computed here rather
   *  than string-built per pack because only this preparer knows both halves
   *  (the array's dotted path and the sub-field's name); `index` is the row
   *  template's own loop variable, spliced by the template. */
  rowErrorExpr?: string;
}
