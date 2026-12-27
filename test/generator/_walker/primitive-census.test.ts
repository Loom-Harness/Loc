// ---------------------------------------------------------------------------
// The driven-primitive census (M-T9.29's open half): every walker primitive ×
// every frontend × every design pack.
//
// Coverage here was counted per FEATURE while the holes live per CELL (audit
// §4.4): a primitive's own `walker-*.test.ts` drives it on the target its author
// cared about, the slot-coverage gate drives the slots, the render-degradation
// gate drives one EXPRESSION fixture per framework — and nothing asked which
// (primitive, frontend, pack) cells no test reaches at all.  So the census does
// not count other tests; it DRIVES every cell itself.  One system per cell,
// one page per primitive (the probe table below, pinned complete against
// `src/util/walker-primitive-names.ts`), and each page must:
//
//   * be emitted, with a non-trivial body;
//   * carry no give-up sentinel — `codegen:unrendered` (M-T9.55's single marker)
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
import { forReferencePair } from "../../_helpers/api-reads.js";
// `Apps {}` is refused in version 1 with the gateway it lists, and keeps its renderers.
import { generateGatewayFiles as generateRaw } from "../../_helpers/generate.js";
import { generateSystemFilesUnchecked } from "../../_helpers/index.js";

const generateSystemFiles = (src: string, ...rest: unknown[]) =>
  (generateRaw as (src: string, ...rest: unknown[]) => ReturnType<typeof generateRaw>)(
    forReferencePair(src),
    ...rest,
  );

import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

// --- probes ------------------------------------------------------------------

interface Probe {
  readonly body: string;
  /** Page-state declarations the body binds. */
  readonly state?: string;
  /** A route carrying `:id` makes the page a detail page over `Customer`. */
  readonly route?: string;
  /** Members spliced into the ui block (`Frame` is a `frame:` value, never a body). */
  readonly uiMembers?: string;
  /** Text the rendered page must carry (the probe's authored content). */
  readonly witness?: string;
}

const ROWS = "QueryView { of: ShopApi.Customer.all, data: rows =>";
const PAGE = "QueryView { of: ShopApi.Customer.all, paged: true, data: rows =>";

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
    uiMembers: `area SubArea { subframe: Subframe { top: Text { "subframeTop" } } }`,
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
    body: `${PAGE} Table { rows: rows.items, Column { "NameHeader", o => Text { o.name } } } }`,
    witness: "NameHeader",
  },
  Column: {
    body: `${PAGE} Table { rows: rows.items, Column { "ColA", o => Text { o.name } }, Column { "ColB", o => EnumBadge { o.tier } } } }`,
    witness: "ColB",
  },
  DataGrid: {
    body: `${ROWS} DataGrid { rows: rows, Column { "GridHeader", o => o.name } } }`,
    witness: "GridHeader",
  },
  Chart: { body: `Chart { kind: "bar", of: ShopApi.ByName, x: r => r.name, y: r => r.n }` },
  Money: { body: `${ROWS} For { each: rows, o => Money { o.balance } } }` },
  DateDisplay: { body: `${ROWS} For { each: rows, o => DateDisplay { o.joined } } }` },
  EnumBadge: { body: `${ROWS} For { each: rows, o => EnumBadge { o.tier } } }` },
  IdLink: { body: `${ROWS} For { each: rows, o => IdLink { o.id, of: Customer } } }` },
  FileLink: { body: `${ROWS} For { each: rows, o => FileLink { o.avatar } } }` },
  ProvenanceInfo: {
    body: `${ROWS} For { each: rows, o => ProvenanceInfo { of: o, field: "score" } } }`,
  },
  Timeline: {
    route: "/p/timeline/:id",
    body: `QueryView { of: Customer.history(id), data: entries => Timeline { of: entries } }`,
  },
  Skeleton: { body: `Skeleton { count: 3 }` },
  Alert: { body: `Alert { "alertBody", title: "AlertTitle" }`, witness: "alertBody" },
  QueryView: {
    body: `QueryView { of: ShopApi.Customer.all, loading: Skeleton { count: 2 }, empty: Empty { "noRows" }, data: rows => Text { "loadedRows" } }`,
    witness: "loadedRows",
  },
  // Refused on every frozen cell (see REFUSED).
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
  CreateForm: { body: `CreateForm { of: Customer }` },
  OperationForm: {
    route: "/p/operationform/:id",
    body: `OperationForm { of: Customer, op: rename }`,
  },
  WorkflowForm: { body: `WorkflowForm { runs: Signup }` },
  DestroyForm: { route: "/p/destroyform/:id", body: `DestroyForm { of: Customer }` },
  // A ROW-scoped Action — the shape an author reaches for first (a button per
  // table row).  That each row's button mutates ITS row is pinned per target by
  // `row-scoped-action.test.ts`; the component-hosted form
  // (`component P(c: Customer) { Action { c.op } }`) is driven by
  // `react/walker-action.test.ts` and the operation-button gates.
  Action: {
    body: `${PAGE} Table { rows: rows.items, Column { "Act", o => Action { o.activate } } } }`,
    witness: "Activate",
  },
  For: { body: `${ROWS} For { each: rows, o => Text { o.name } } }` },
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

/** primitive → the cells that REFUSE it, and the code they refuse with. */
const REFUSED: Readonly<
  Record<string, { cells: readonly string[]; code: string; noUncheckedEmit?: true }>
> = {
  // Post-freeze: only the reference pair renders the frame and its menus.  A
  // frozen emitter takes no new rendering, so emitting the probe anyway has
  // nothing to render it with (`noUncheckedEmit`): the refusal is the whole
  // contract there.
  Frame: { cells: FROZEN_CELLS, code: "loom.target-frozen-unsupported", noUncheckedEmit: true },
  Subframe: {
    cells: FROZEN_CELLS,
    code: "loom.target-frozen-unsupported",
    noUncheckedEmit: true,
  },
  Nav: { cells: FROZEN_CELLS, code: "loom.target-frozen-unsupported", noUncheckedEmit: true },
  NavSection: {
    cells: FROZEN_CELLS,
    code: "loom.target-frozen-unsupported",
    noUncheckedEmit: true,
  },
  NavLink: { cells: FROZEN_CELLS, code: "loom.target-frozen-unsupported", noUncheckedEmit: true },
  InstanceView: {
    cells: FROZEN_CELLS,
    code: "loom.target-frozen-unsupported",
    noUncheckedEmit: true,
  },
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

function systemFor(cell: Cell, probes: readonly string[]): string {
  const pages = probes
    .map((name) => {
      const p = PROBES[name]!;
      const route = p.route ?? `/p/${name.toLowerCase()}`;
      return `    page P${name}${route.includes(":id") ? "(id: Customer id)" : ""} {
      route: "${route}"
      ${p.state ? `state { ${p.state} }` : ""}
      body: ${p.body}
    }`;
    })
    .join("\n");
  const deployables =
    cell.platform === "elixir"
      ? `deployable phoenixApp {
      platform: elixir, contexts: [C], dataSources: [st, fs], serves: ShopApi,
      design: "${cell.pack}", ui: Web { ShopApi: phoenixApp }, port: 4000
    }`
      : `deployable api { platform: node contexts: [C] dataSources: [st, fs] serves: ShopApi port: 3000 }
    deployable web {
      platform: ${cell.platform}
      ${cell.pack ? `design: "${cell.pack}"` : designClauseFor(cell.platform)}
      targets: api
      ui: Web { ShopApi: api }
      port: 3005
    }`;
  return bindUiApis(`system Census {${DOMAIN}
  ui Web {
    ${cell.framework ? `framework: ${cell.framework}` : ""}
    ${probes.map((n) => PROBES[n]!.uiMembers ?? "").join("\n    ")}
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
  const root = cell.platform === "elixir" ? "phoenix_app/" : "web/";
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

/** Primitives whose markup some targets hoist into a separate child file. */
const HOISTED: ReadonlySet<string> = new Set(["DataGrid", "Frame", "Subframe"]);

/** The cell's whole app tree minus catalogs and generated tests — where a
 *  hoisted child's content is looked for.  (Feliz's `App.fs` is kept: its
 *  co-located catalog carries only `page.*`/`chrome.*` keys, never a probe's
 *  bare witness string outside a `"key" "default"` pair the page also has.) */
function appText(files: ReadonlyMap<string, string>, cell: Cell): string {
  const root = cell.platform === "elixir" ? "phoenix_app/" : "web/";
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

describe("driven-primitive census — every primitive × frontend × pack (M-T9.29)", () => {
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
      const probes = Object.keys(PROBES).filter((p) => !refusedOn(cell, p));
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
