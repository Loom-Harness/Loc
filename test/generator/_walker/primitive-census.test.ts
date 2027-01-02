// ---------------------------------------------------------------------------
// The driven-primitive census: every walker primitive × every frontend × every
// design pack.
//
// Coverage counted per FEATURE misses the holes, which live per CELL: a
// primitive's own `walker-*.test.ts` drives it on the target its author
// cared about, the slot-coverage gate drives the slots, the render-degradation
// gate drives one EXPRESSION fixture per framework — and nothing asked which
// (primitive, frontend, pack) cells no test reaches at all.  So the census does
// not count other tests; it DRIVES every cell itself.  One system per cell,
// one page per primitive (the probe table below, pinned complete against
// `src/util/walker-primitive-names.ts`), and each page must:
//
//   * be emitted, with a non-trivial body;
//   * carry no give-up sentinel — `codegen:unrendered`
//     or one of the older walker/pack placeholders; and
//   * carry the probe's own witness text, when the probe authors one (a pack
//     that renders the primitive's shell and drops its content is caught).
//
// A cell is then one of three things, and the registers below are the census:
//   REFUSED — the validator answers with a `loom.*` code (an HONEST gap: the
//             author is told).  Asserted, not assumed — the census generates
//             the probe on that cell and reads the code.
//   GAPS    — the cell renders but degrades (a SILENT gap).  A shrink-only
//             ratchet: a registered gap must still degrade, an unregistered
//             one fails.
//   covered — everything else.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { GIVE_UP_SENTINEL } from "../../../src/generator/_walker/give-up.js";
import {
  WALKER_LAYOUT_PRIMITIVES,
  WALKER_SUB_PRIMITIVES,
} from "../../../src/util/walker-primitive-names.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
// `Apps {}` is refused in version 1 with the gateway it lists, and keeps its renderers.
import { generateGatewayFiles as generateSystemFiles } from "../../_helpers/generate.js";
import { generateSystemFilesUnchecked } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

// --- probes ------------------------------------------------------------------

interface Probe {
  /** The page body.  A probe over records takes the rows by name: the reference
   *  pair reads them from the api, a frozen frontend holds them in page state. */
  readonly body?: string | ((rows: string) => string);
  /** The body is a `Table` with these columns, over the same rows; the reference
   *  pair pages it through the api. */
  readonly columns?: string;
  /** Page-state declarations the body binds. */
  readonly state?: string;
  /** A route carrying `:id` makes the page a detail page over `Customer`. */
  readonly route?: string;
  /** Members spliced into the ui block (`Frame` is a `frame:` value, never a body). */
  readonly uiMembers?: string;
  /** What a frozen cell renders instead of `body` / `columns`. */
  readonly frozen?: Pick<Probe, "body" | "uiMembers">;
  /** Text the rendered page must carry (the probe's authored content). */
  readonly witness?: string;
}

/** Markup over one record `o` of the rows. */
const perRow =
  (markup: string) =>
  (rows: string): string =>
    `Stack { For { each: ${rows}, o => ${markup} } }`;

const PROBES: Readonly<Record<string, Probe>> = {
  Stack: { body: `Stack { Text { "stackChild" } }`, witness: "stackChild" },
  Group: { body: `Group { Text { "groupA" }, Text { "groupB" } }`, witness: "groupB" },
  Grid: { body: `Grid { Text { "gridA" }, Text { "gridB" } }`, witness: "gridB" },
  Container: { body: `Container { Text { "contained" }, size: "md" }`, witness: "contained" },
  Tabs: { body: `Tabs { Tab { "TabOne", Text { "panelOne" } } }`, witness: "panelOne" },
  Tab: {
    body: `Tabs { Tab { "TabA", Text { "panelA" } }, Tab { "TabB", Text { "panelB" } } }`,
    witness: "TabB",
  },
  Toolbar: { body: `Toolbar { label: "toolbarAria", Text { "tool" } }`, witness: "tool" },
  Empty: { body: `Empty { "nothingHere" }`, witness: "nothingHere" },
  Card: { body: `Card { "CardTitle", Text { "cardBody" } }`, witness: "CardTitle" },
  Paper: { body: `Paper { Text { "onPaper" }, padding: "lg" }`, witness: "onPaper" },
  Breadcrumbs: {
    body: `Breadcrumbs { Anchor { "Home", to: "#top" }, Text { "HereCrumb" } }`,
    witness: "HereCrumb",
  },
  KeyValueRow: { body: `KeyValueRow { "kvKey", "kvValue" }`, witness: "kvValue" },
  Section: { body: `Section { Heading { "SectionHead", level: 2 } }`, witness: "SectionHead" },
  Sticky: { body: `Sticky { Text { "stuck" } }`, witness: "stuck" },
  Field: {
    state: `name: string = ""`,
    body: `Field { "FieldLbl", bind: name }`,
    witness: "FieldLbl",
  },
  NumberField: {
    state: `qty: int = 0`,
    body: `NumberField { "QtyLbl", bind: qty }`,
    witness: "QtyLbl",
  },
  PasswordField: {
    state: `secret: string = ""`,
    body: `PasswordField { "SecretLbl", bind: secret }`,
    witness: "SecretLbl",
  },
  Toggle: {
    state: `flag: bool = false`,
    body: `Toggle { "FlagLbl", bind: flag }`,
    witness: "FlagLbl",
  },
  MultilineField: {
    state: `notes: string = ""`,
    body: `MultilineField { "NotesLbl", bind: notes }`,
    witness: "NotesLbl",
  },
  SelectField: {
    state: `choice: string = ""`,
    body: `SelectField { "PickLbl", bind: choice, options: ["optA", "optB"] }`,
    witness: "PickLbl",
  },
  DateField: {
    state: `day: date?`,
    body: `DateField { "DayLbl", bind: day }`,
    witness: "DayLbl",
  },
  DateRangeField: {
    state: `first: date?  last: date?`,
    body: `DateRangeField { "RangeLbl", from: first, to: last }`,
    witness: "RangeLbl",
  },
  FilterBar: {
    state: `q: string?`,
    body: `FilterBar { Field { "FilterLbl", bind: q } }`,
    witness: "FilterLbl",
  },
  FileUpload: { state: `doc: File`, body: `FileUpload { "DocLbl", bind: doc }`, witness: "DocLbl" },
  Loader: { body: `Loader {}` },
  LocaleSwitcher: { body: `LocaleSwitcher {}` },
  Apps: { body: `Apps {}` },
  Anchor: { body: `Anchor { "anchorText", to: "#x" }`, witness: "anchorText" },
  Image: { body: `Image { src: "/logo.png", alt: "LogoAlt" }`, witness: "/logo.png" },
  Avatar: { body: `Avatar { alt: "AvatarAlt" }`, witness: "AvatarAlt" },
  Dropdown: {
    body: `Dropdown { trigger: Text { "DropTrigger" }, label: "Account", Text { "DropItem" } }`,
    witness: "DropItem",
  },
  // The frame's primitives render on React with the shadcn pack only; every
  // frozen cell refuses them (see REFUSED).  `Frame` is a `frame:` value on the
  // ui, so its probe is a ui member and its witness lives in the frame file.
  Frame: {
    uiMembers: `frame: Frame { footer: Text { "frameFooter" } }`,
    body: `Text { "frameBody" }`,
    witness: "frameFooter",
  },
  Subframe: {
    // The area holds a page: a subframe around none is shown nowhere.
    uiMembers: `area SubArea { subframe: Subframe { top: Text { "subframeTop" } }  page PSubframed { route: "/subframed" body: Text { "subframed" } } }`,
    body: `Text { "subframeBody" }`,
    witness: "subframeTop",
  },
  Nav: { body: `Nav { label: "navAria", Text { "navChild" } }`, witness: "navChild" },
  NavSection: {
    body: `Nav { NavSection { "NavSectionHead", Text { "sectionChild" } } }`,
    witness: "sectionChild",
  },
  NavLink: {
    body: `Nav { NavLink { PNavLink(), label: "navLinkLbl" } }`,
    witness: "navLinkLbl",
  },
  // `Slot` is only legal inside a component body; the probe renders the
  // component WITH children, which is what a Slot has to place.
  Slot: { body: `Framed { Text { "slotted" } }`, witness: "slotted" },
  Heading: { body: `Heading { "HeadingText" }`, witness: "HeadingText" },
  Text: { body: `Text { "plainText" }`, witness: "plainText" },
  Bold: { body: `Bold { "boldText" }`, witness: "boldText" },
  Italic: { body: `Italic { "italicText" }`, witness: "italicText" },
  InlineCode: { body: `InlineCode { "codeText" }`, witness: "codeText" },
  Button: { body: `Button { "ButtonText", to: "#x" }`, witness: "ButtonText" },
  Stat: { body: `Stat { "StatLabel", "42" }`, witness: "StatLabel" },
  Badge: { body: `Badge { "badgeText" }`, witness: "badgeText" },
  Divider: { body: `Divider { label: "dividerLbl" }`, witness: "dividerLbl" },
  Table: {
    columns: `Column { "NameHeader", o => Text { o.name } }`,
    witness: "NameHeader",
  },
  Column: {
    columns: `Column { "ColA", o => Text { o.name } }, Column { "ColB", o => EnumBadge { o.tier } }`,
    witness: "ColB",
  },
  DataGrid: {
    body: (rows) => `DataGrid { rows: ${rows}, Column { "GridHeader", o => o.name } }`,
    witness: "GridHeader",
  },
  Chart: { body: `Chart { kind: "bar", of: ShopApi.listByName(), x: r => r.name, y: r => r.n }` },
  Money: { body: perRow(`Money { o.balance }`) },
  DateDisplay: { body: perRow(`DateDisplay { o.joined }`) },
  EnumBadge: { body: perRow(`EnumBadge { o.tier }`) },
  IdLink: { body: perRow(`IdLink { o.id, of: Customer }`) },
  FileLink: { body: perRow(`FileLink { o.avatar }`) },
  ProvenanceInfo: {
    body: perRow(`ProvenanceInfo { of: o, field: "score" }`),
  },
  Timeline: {
    route: "/p/timeline/:id",
    body: `QueryView { of: ShopApi.getCustomerHistory(id: id), data: entries => Timeline { of: entries } }`,
  },
  Skeleton: { body: `Skeleton { count: 3 }` },
  Alert: { body: `Alert { "alertBody", title: "AlertTitle" }`, witness: "alertBody" },
  QueryView: {
    body: `QueryView { of: ShopApi.listCustomer(), loading: Skeleton { count: 2 }, empty: Empty { "noRows" }, data: rows => Text { "loadedRows" } }`,
    witness: "loadedRows",
  },
  InstanceView: {
    body: `InstanceView { of: ShopApi.getPairingInstance(id: "l1") }`,
    witness: "pairing-instance-note",
  },
  Modal: {
    state: `open: bool = false`,
    body: `Modal { Text { "modalBody" }, open: open, title: "ModalTitle" }`,
    witness: "modalBody",
  },
  CodeBlock: {
    body: `CodeBlock { "let x = 1", language: "typescript", title: "SnippetTitle" }`,
    witness: "SnippetTitle",
  },
  Icon: { body: `Icon { name: "check", label: "IconLbl" }`, witness: "IconLbl" },
  CreateForm: { body: `CreateForm { ShopApi.createCustomer }` },
  OperationForm: {
    route: "/p/operationform/:id",
    body: `OperationForm { ShopApi.renameCustomer(id: id) }`,
  },
  WorkflowForm: { body: `WorkflowForm { ShopApi.startSignup }` },
  DestroyForm: {
    route: "/p/destroyform/:id",
    body: `DestroyForm { ShopApi.destroyCustomer(id: id) }`,
  },
  // The reference pair renders a ROW-scoped Action — the shape an author reaches
  // for first (a button per table row); that each row's button mutates ITS row
  // is pinned by `row-scoped-action.test.ts`.  A frozen frontend reads no rows
  // from the api, and renders the component-hosted form.
  Action: {
    columns: `Column { "Act", o => Action { o.activate } }`,
    frozen: {
      uiMembers: "component ActOn(c: Customer) { body: Action { c.activate } }",
      body: perRow("ActOn(c: o)"),
    },
    witness: "Activate",
  },
  For: { body: perRow(`Text { o.name }`) },
};

const DOMAIN = `
  subdomain S {
    context C has handlers {
      enum Tier { Bronze, Gold }
      aggregate Customer is changeAudited, optimisticallyConcurrent, has crud {
        name: string
        tier: Tier
        joined: datetime
        balance: money
        avatar: File?
        score: int provenanced
        operation rename(n: string) { name := n }
        operation activate() { tier := Gold }
        derived display: string = name
      }
      aggregate Lead is optimisticallyConcurrent, has crud { name: string }
      projection ByName {
        name: string
        n: int
        from Customer as c
        group by c.name
        select name = c.name, n = count()
      }
      workflow Signup { create(n: string) { send CreateLead { name: n } } }
      workflow Pairing { lead: Lead id  note: string?  create(l: Lead id) { lead := l } }
    }
  }
  api ShopApi has routes(of: S)
  storage db { type: postgres }
  storage blobs { type: localDisk }
  resource st { for: C, kind: state, use: db }
  resource fs { for: C, kind: objectStore, use: blobs }`;

// --- cells -------------------------------------------------------------------

/** Primitives a page of this census's one-tenant model cannot place, and the
 *  fixture that renders each. */
const PROBED_ELSEWHERE: Readonly<Record<string, string>> = {
  OrgSwitch: "test/behavioral/org-switch-ui.ddd (needs a tenancy with a membership)",
};

/** Primitives a cell renders only on a record its page reads from the api, which
 *  a frozen frontend does not render: `<cell>|<primitive>`. */
const API_BOUND: ReadonlySet<string> = new Set(["flutter|Action"]);

interface Cell {
  readonly id: string;
  readonly platform: string;
  readonly pack?: string;
  readonly framework?: string;
}

const CELLS: readonly Cell[] = [
  { id: "react/mantine", platform: "web", framework: "react", pack: "mantine" },
  { id: "react/shadcn", platform: "web", framework: "react", pack: "shadcn" },
  { id: "react/mui", platform: "web", framework: "react", pack: "mui" },
  { id: "react/chakra", platform: "web", framework: "react", pack: "chakra" },
  { id: "vue/vuetify", platform: "web", framework: "vue", pack: "vuetify" },
  { id: "vue/shadcnVue", platform: "web", framework: "vue", pack: "shadcnVue" },
  { id: "svelte/shadcnSvelte", platform: "web", framework: "svelte", pack: "shadcnSvelte" },
  { id: "svelte/flowbite", platform: "web", framework: "svelte", pack: "flowbite" },
  { id: "angular/angularMaterial", platform: "web", framework: "angular", pack: "angularMaterial" },
  { id: "angular/primeng", platform: "web", framework: "angular", pack: "primeng" },
  { id: "angular/spartanNg", platform: "web", framework: "angular", pack: "spartanNg" },
  { id: "feliz", platform: "feliz", framework: "feliz" },
  { id: "flutter", platform: "flutter", framework: "flutter" },
  { id: "heex/coreComponents", platform: "elixir", pack: "coreComponents" },
  { id: "heex/daisyui", platform: "elixir", pack: "daisyui" },
];

// --- the registers -----------------------------------------------------------

/** Every cell but the reference pair (React with shadcn): the frozen targets. */
const FROZEN_CELLS: readonly string[] = CELLS.filter((c) => c.id !== "react/shadcn").map(
  (c) => c.id,
);

interface Refusal {
  readonly cells: readonly string[];
  readonly code: string;
  readonly noUncheckedEmit?: true;
}

/** Refused on every frozen cell.  A frozen emitter takes no new rendering, so
 *  emitting the probe anyway has nothing to render it with (`noUncheckedEmit`):
 *  the refusal is the whole contract there. */
const FROZEN_REFUSAL: Refusal = {
  cells: FROZEN_CELLS,
  code: "loom.target-frozen-unsupported",
  noUncheckedEmit: true,
};

/** primitive → the cells that REFUSE it, and the code they refuse with. */
const REFUSED: Readonly<Record<string, Refusal>> = {
  // Only the reference pair renders the frame and its menus, and a page's calls
  // on an api: the reads, the forms and the row and record actions.
  Frame: FROZEN_REFUSAL,
  Subframe: FROZEN_REFUSAL,
  Nav: FROZEN_REFUSAL,
  NavSection: FROZEN_REFUSAL,
  NavLink: FROZEN_REFUSAL,
  DateField: FROZEN_REFUSAL,
  DateRangeField: FROZEN_REFUSAL,
  FilterBar: FROZEN_REFUSAL,
  InstanceView: FROZEN_REFUSAL,
  QueryView: FROZEN_REFUSAL,
  Chart: FROZEN_REFUSAL,
  Timeline: FROZEN_REFUSAL,
  CreateForm: FROZEN_REFUSAL,
  OperationForm: FROZEN_REFUSAL,
  WorkflowForm: FROZEN_REFUSAL,
  DestroyForm: FROZEN_REFUSAL,
  // A component there has no route of its own to take the record's id from.
  Action: { cells: ["feliz"], code: "loom.user-component-deferred-target" },
  // Each frontend's packs land the menu button in their own change.
  Dropdown: {
    cells: [
      "vue/vuetify",
      "vue/shadcnVue",
      "svelte/shadcnSvelte",
      "svelte/flowbite",
      "angular/angularMaterial",
      "angular/primeng",
      "angular/spartanNg",
      "feliz",
      "flutter",
      "heex/coreComponents",
      "heex/daisyui",
    ],
    code: "loom.target-unsupported",
  },
  DataGrid: {
    cells: ["flutter", "heex/coreComponents", "heex/daisyui"],
    code: "loom.target-unsupported",
  },
};

/** `<cell>|<primitive>` → why the cell renders but degrades.  Shrink-only.
 *  Empty: every gap the first run measured (2026-09-28) is fixed.  A new row is
 *  a defect handed off with a repro, and goes in the change that fixes it. */
const GAPS: Readonly<Record<string, string>> = {};

// --- harness -----------------------------------------------------------------

const SENTINELS: readonly RegExp[] = [
  new RegExp(GIVE_UP_SENTINEL),
  /unsupported expr:\s*\w+/,
  /receiver did not resolve/,
  /\bref:\s*\w+\s*\*\//,
  /unresolved:\s*\w+\s*\*\/\s*undefined/,
  /\w+ pack: no renderer for "/,
  /unknown layout component:/,
  /unknown page element:/,
  /not supported by (?:the (?:\w+ )?walker yet|Phoenix LiveView target)/,
  /not (?:yet )?supported on \w+/,
];

const refusedOn = (cell: Cell, primitive: string): boolean =>
  REFUSED[primitive]?.cells.includes(cell.id) ?? false;

const isFrozen = (cell: Cell): boolean => FROZEN_CELLS.includes(cell.id);

/** The probe's page state, body and ui members on `cell`. */
function placed(cell: Cell, probe: Probe): { state?: string; body: string; uiMembers?: string } {
  const p = isFrozen(cell) && probe.frozen ? probe.frozen : probe;
  const { uiMembers } = p;
  if (typeof p.body === "string") return { state: probe.state, body: p.body, uiMembers };
  const columns = probe.columns ?? "";
  if (isFrozen(cell)) {
    const body = p.body?.("rows") ?? `Table { rows: rows, ${columns} }`;
    return { state: "rows: Customer[] = []", body, uiMembers };
  }
  if (p.body) {
    const body = `QueryView { of: ShopApi.listCustomer(), data: rows => ${p.body("rows")} }`;
    return { body, uiMembers };
  }
  return {
    state: "pageNum: int = 1",
    body: `QueryView { of: ShopApi.listCustomer(page: pageNum, pageSize: 20), paged: true, data: rows =>
        Table { rows: rows.items, page: pageNum, serverPaged: true, totalPages: rows.totalPages, ${columns} } }`,
    uiMembers,
  };
}

function systemFor(cell: Cell, probes: readonly string[]): string {
  const pages = probes
    .map((name) => {
      const p = PROBES[name]!;
      const { state, body } = placed(cell, p);
      const route = p.route ?? `/p/${name.toLowerCase()}`;
      return `    page P${name}${route.includes(":id") ? "(id: Customer id)" : ""} {
      route: "${route}"
      ${state ? `state { ${state} }` : ""}
      body: ${body}
    }`;
    })
    .join("\n");
  const deployables =
    cell.platform === "elixir"
      ? `deployable phoenixApp {
      platform: elixir, contexts: [C], resources: [st, fs], serves: ShopApi,
      design: "${cell.pack}", ui: Web, port: 4000
    }`
      : `deployable api { platform: node contexts: [C] resources: [st, fs] serves: ShopApi port: 3000 }
    deployable web {
      platform: ${cell.platform}
      ${cell.pack ? `design: "${cell.pack}"` : designClauseFor(cell.platform)}
      targets: api
      ui: Web
      port: 3005
    }`;
  return bindUiApis(`system Census {${DOMAIN}
  ui Web {
    ${cell.framework ? `framework: ${cell.framework}` : ""}
    ${probes.map((n) => placed(cell, PROBES[n]!).uiMembers ?? "").join("\n    ")}
    component Framed() { body: Card { "Frame", Slot {} } }
${pages}
  }
  ${deployables}
}`);
}

/** Lower-cased alphanumerics — the one spelling every target's page path
 *  reduces to (`p_date_display.tsx`, `p/datedisplay/+page.svelte`,
 *  `pdatedisplay.component.ts`, `p_date_display_page.dart`, `p_date_display_live.ex`). */
const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The page-file extension per framework, or per platform for a host that is
 *  not `web` (a Svelte route also has `+page.ts`). */
const PAGE_EXT: Readonly<Record<string, string>> = {
  react: ".tsx",
  vue: ".vue",
  svelte: ".svelte",
  angular: ".component.ts",
  flutter: ".dart",
  elixir: ".ex",
};

/** The emitted source of page `P<primitive>` on `cell`. */
function pageSource(files: ReadonlyMap<string, string>, cell: Cell, primitive: string): string {
  if (cell.platform === "feliz") {
    // Feliz renders every page into `App.fs`; a page is its `let p<Name>View` block.
    const app = [...files].find(([p]) => p.endsWith("/src/App.fs"))?.[1] ?? "";
    const head = `let p${primitive}View`;
    const start = app.indexOf(head);
    if (start < 0) return "";
    const rest = app.slice(start + head.length);
    const next = rest.search(/\n(?:let|and|type|module) /);
    return app.slice(start, start + head.length + (next < 0 ? rest.length : next));
  }
  const want = `p${primitive.toLowerCase()}`;
  const root = cell.platform === "elixir" ? "phoenix-app/" : "web/";
  const ext = PAGE_EXT[cell.framework ?? cell.platform]!;
  for (const [p, src] of files) {
    if (!p.startsWith(root) || !p.endsWith(ext) || /\/(e2e|test)\//.test(p)) continue;
    const stem = p
      .replace(/\.[a-z]+$/, "")
      .replace(/(\+page|\[id\]|_page|_live|\.component)/g, "")
      .replace(/\/+$/, "");
    if (norm(stem).endsWith(want)) return src;
  }
  return "";
}

/** Primitives whose markup lands in a separate file on some target. */
const HOISTED: ReadonlySet<string> = new Set(["DataGrid", "Frame", "Subframe", "Action"]);

/** The cell's whole app tree minus catalogs and generated tests — where a
 *  hoisted child's content is looked for.  (Feliz's `App.fs` is kept: its
 *  co-located catalog carries only `page.*`/`chrome.*` keys, never a probe's
 *  bare witness string outside a `"key" "default"` pair the page also has.) */
function appText(files: ReadonlyMap<string, string>, cell: Cell): string {
  const root = cell.platform === "elixir" ? "phoenix-app/" : "web/";
  return [...files]
    .filter(
      ([p]) =>
        p.startsWith(root) &&
        !/\/(e2e|test)\//.test(p) &&
        !/\.(json|po|pot)$/.test(p) &&
        !p.endsWith("lib/i18n.dart"),
    )
    .map(([, s]) => s)
    .join("\n");
}

type Verdict = { primitive: string; problem: string };

function censusCell(files: ReadonlyMap<string, string>, cell: Cell, probes: readonly string[]) {
  const problems: Verdict[] = [];
  for (const primitive of probes) {
    const src = pageSource(files, cell, primitive);
    if (src.trim().length < 40) {
      problems.push({ primitive, problem: "page not emitted" });
      continue;
    }
    const hit = SENTINELS.find((re) => re.test(src));
    if (hit) {
      const line = src
        .split("\n")
        .find((l) => hit.test(l))!
        .trim()
        .slice(0, 140);
      problems.push({ primitive, problem: `degraded: ${line}` });
      continue;
    }
    const witness = PROBES[primitive]!.witness;
    // Vue/Svelte/Angular/Feliz hoist a DataGrid's markup into its own child
    // component, so its content lives outside the page file.
    const scope = HOISTED.has(primitive) ? `${src}\n${appText(files, cell)}` : src;
    if (witness && !scope.includes(witness)) {
      problems.push({ primitive, problem: `content dropped: no "${witness}"` });
    }
  }
  return problems;
}

// --- the gate ----------------------------------------------------------------

describe("driven-primitive census — every primitive × frontend × pack", () => {
  it("the probe table covers every walker primitive exactly", () => {
    const declared = [...WALKER_LAYOUT_PRIMITIVES, ...WALKER_SUB_PRIMITIVES].sort();
    expect([...Object.keys(PROBES), ...Object.keys(PROBED_ELSEWHERE)].sort()).toEqual(declared);
  });

  it("every register row names a real primitive and cell", () => {
    const cells = new Set(CELLS.map((c) => c.id));
    for (const [p, r] of Object.entries(REFUSED)) {
      expect(PROBES[p], p).toBeDefined();
      for (const c of r.cells) expect(cells.has(c), c).toBe(true);
    }
    for (const k of Object.keys(GAPS)) {
      const [c, p] = k.split("|");
      expect(cells.has(c!), k).toBe(true);
      expect(PROBES[p!], k).toBeDefined();
    }
  });

  for (const cell of CELLS) {
    it(`${cell.id}: every primitive renders (or is refused / registered)`, async () => {
      const probes = Object.keys(PROBES).filter(
        (p) => !refusedOn(cell, p) && !API_BOUND.has(`${cell.id}|${p}`),
      );
      const files = await generateSystemFiles(systemFor(cell, probes));
      const problems = censusCell(files, cell, probes);
      const unregistered = problems.filter((v) => !GAPS[`${cell.id}|${v.primitive}`]);
      expect(unregistered, `${cell.id}: silent gaps`).toEqual([]);
      // The shrink-only arm: a registered gap that renders now must be deleted.
      const stale = Object.keys(GAPS)
        .filter((k) => k.startsWith(`${cell.id}|`))
        .filter((k) => !problems.some((v) => `${cell.id}|${v.primitive}` === k));
      expect(stale, `${cell.id}: registered gaps that render now — delete them`).toEqual([]);
    });
  }

  for (const [primitive, r] of Object.entries(REFUSED)) {
    for (const id of r.cells) {
      it(`${id}: ${primitive} is refused with ${r.code} (the honest gap is still honest)`, async () => {
        const cell = CELLS.find((c) => c.id === id)!;
        await expect(generateSystemFiles(systemFor(cell, [primitive]))).rejects.toThrow(r.code);
        if (r.noUncheckedEmit) return;
        // …and the refusal is the ONLY thing wrong with the probe.
        const files = await generateSystemFilesUnchecked(
          systemFor(cell, [primitive]),
          `${primitive} is refused on ${id}; emitting anyway proves the refusal is the only error`,
        );
        expect(files.size).toBeGreaterThan(0);
      });
    }
  }
});
