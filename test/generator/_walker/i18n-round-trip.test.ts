// ---------------------------------------------------------------------------
// The i18n ROUND-TRIP gate (M-T9.39): every catalog key has a consumption
// site, and every user-visible slot renders through a key — BOTH directions,
// per target, over one fixture that exercises every slot.
//
// Why a new gate when `user-visible-slot-coverage.test.ts` and
// `i18n-dead-key-cross-target.test.ts` exist.  §F5 of the 08-24 generator
// review names the structural reason this class keeps producing findings:
// EXTRACTION and CONSUMPTION read different tables — `user-visible-slots.ts`
// + `_walker/i18n-extract.ts` decide what goes into `contracts/messages.en.json`,
// the per-primitive emitters decide what calls `t(`, and nothing compared the
// two.  The slot-coverage gate compares them one SLOT at a time (it authors a
// sentinel and looks for its key in the page) — the raw-render direction, but
// only for the slots it thought to probe.  The A13 gate is the dead-key
// direction for exactly two instances (the modal trigger, the sidebar).  This
// file closes the class: it reads the WHOLE emitted catalog and the WHOLE
// emitted tree of each target and compares the two sets.
//
//   (a) DEAD KEY — every key in the target's catalog appears, quoted, at a
//       consumption site outside the catalog files (`t("k"`, `t('k'`,
//       `I18n.t "k"`, HEEx `pgettext("k"`).  A key nothing reads is text a
//       translator translates and the app keeps showing in English.
//   (b) RAW RENDER — every authored user-visible literal in the fixture is in
//       the catalog, and EVERY line of the emitted tree that renders it also
//       carries its key.  A slot translated in one place and read raw in
//       another (A13's exact shape: the modal TITLE translated, the TRIGGER
//       raw two lines below) fails here even though (a) passes.
//
// The backend half (the five validation-message catalogs) is the second
// describe: every code in a backend's runtime catalog is RAISED by one of its
// validation / domain-floor sites, and every named rule's code is both in
// the catalog and raised.
//
// Waivers ratchet (the repo rule): a waived dead key must STILL be dead, so a
// fix that lands without deleting its waiver fails; a waiver no target
// matches is stale and fails.  A frozen frontend renders no form (a form writes
// through an api operation, which only React on shadcn renders), so its cells
// leave out the keys only a form reads (`formOnlyKeys`).  Each waiver is either a DESIGN over-merge the
// emitter documents, or a DEFECT this gate found, named with its file.
// ---------------------------------------------------------------------------

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LIVE_WIRE_ERROR_MESSAGES,
  WIRE_ERROR_MESSAGES,
} from "../../../src/generator/_i18n/wire-error-text.js";
import { loadPack, resolvePackDir } from "../../../src/generator/_packs/loader-fs.js";
import { FORM_CHROME } from "../../../src/generator/_walker/i18n-chrome.js";
import { shellChromeAria, shellChromeText } from "../../../src/generator/elixir/i18n.js";
import { uiCapabilityOfFrameworkOrPlatform } from "../../../src/util/target-capabilities.js";
import { USER_VISIBLE_SLOTS } from "../../../src/util/user-visible-slots.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor, platformSource } from "../../fixtures/corpus/backends.js";
import { recordMarkup } from "./record-markup.js";

// --- the fixture -------------------------------------------------------------

/** One authored literal per user-visible slot ROLE (plus the menu and the modal
 *  trigger, the two A13 holes).  The completeness test below pins that every
 *  role in `USER_VISIBLE_SLOTS` is represented. */
const SLOT_ROLES: Readonly<Record<string, string>> = {
  heading: "SlotHeading",
  text: "SlotText",
  bold: "SlotBold",
  italic: "SlotItalic",
  code: "SlotCode",
  empty: "SlotEmpty",
  anchor: "SlotAnchor",
  keyValue: "SlotKeyValue",
  keyValueValue: "SlotKeyValueValue",
  badge: "SlotBadge",
  button: "SlotButton",
  buttonAria: "SlotButtonAria",
  statLabel: "SlotStatLabel",
  statValue: "SlotStatValue",
  cardTitle: "SlotCardTitle",
  alert: "SlotAlert",
  alertTitle: "SlotAlertTitle",
  toolbarAria: "SlotToolbarAria",
  dropdownAria: "SlotDropdownAria",
  navAria: "SlotNavAria",
  navSection: "SlotNavSection",
  navLink: "SlotNavLink",
  dividerLabel: "SlotDividerLabel",
  modalTitle: "SlotModalTitle",
  fileLinkLabel: "SlotFileLinkLabel",
  chartLabel: "SlotChartLabel",
  iconLabel: "SlotIconLabel",
  codeBlockTitle: "SlotCodeBlockTitle",
  inputLabel: "SlotFieldLabel",
  tabLabel: "SlotTabLabel",
  columnHeader: "SlotColumnHeader",
};

const PROBE_BODY = `Stack {
        Heading { "SlotHeading" },
        Text { "SlotText" },
        Bold { "SlotBold" },
        Italic { "SlotItalic" },
        InlineCode { "SlotCode" },
        Empty { "SlotEmpty" },
        Anchor { "SlotAnchor", to: "#x" },
        Breadcrumbs { Anchor { "SlotCrumb", to: "#x" }, Text { "SlotCrumbHere" } },
        KeyValueRow { "SlotKeyValue", "SlotKeyValueValue" },
        Badge { "SlotBadge" },
        Button { "SlotButton", label: "SlotButtonAria", to: "#x" },
        Stat { "SlotStatLabel", "SlotStatValue" },
        Card { "SlotCardTitle", Text { "SlotCardBody" } },
        Alert { "SlotAlert", title: "SlotAlertTitle" },
        Toolbar { label: "SlotToolbarAria", Text { "SlotToolbarChild" } },
        Toolbar { Text { "SlotUnnamedToolbarChild" } },
        Divider { label: "SlotDividerLabel" },
        Modal { Text { "SlotModalBody" }, open: modalOpen, title: "SlotModalTitle" },
        Icon { name: "check", label: "SlotIconLabel" },
        CodeBlock { "let x = 1", language: "typescript", title: "SlotCodeBlockTitle" },
        Field { "SlotFieldLabel", bind: name },
        NumberField { "SlotNumberFieldLabel", bind: qty },
        PasswordField { "SlotPasswordFieldLabel", bind: secret },
        MultilineField { "SlotMultilineFieldLabel", bind: notes },
        SelectField { "SlotSelectFieldLabel", bind: choice, options: ["a", "b"] },
        Toggle { "SlotToggleLabel", bind: flag },
        FileUpload { "SlotFileUploadLabel", bind: doc },
        Tabs { Tab { "SlotTabLabel", Text { "SlotTabPanel" } } },
        __PAGED__,
        Table { rows: picked, filter: tableQuery, Column { "SlotColumnHeader", n => Text { n } } },
        Loader {}__GRID____DROPDOWN____NAV__
      }`;

/** A server-paged `Table` — its pager and sort chrome.  The reference pair
 *  reads the page from the api; a frozen target, which renders no api read,
 *  pages rows the page holds in state. */
const pagedTable = (rows: string, totalPages: string, cell: string): string =>
  `Table { rows: ${rows}, page: pageNum, sortKey: sortKey, sortDir: sortDir, serverPaged: true, totalPages: ${totalPages},
            Column { "SlotColumnHeader", o => Text { ${cell} }, sortable: true, field: "name" } }`;
const pagedProbe = (t: FrontendTarget): string =>
  isReferencePair(t)
    ? `QueryView {
          of: ShopApi.listProduct(page: pageNum, pageSize: 20, sortKey: sortKey, sortDir: sortDir),
          paged: true,
          data: rows => ${pagedTable("rows.items", "rows.totalPages", "o.name")}
        }`
    : pagedTable("picked", "3", "o");

/** A sortable, filterable, selectable `DataGrid` — its pager, filter, sort and
 *  selection chrome.  Only where the grid ships (`loom.target-unsupported` on
 *  Flutter and HEEx). */
const gridTable = (rows: string, cell: string): string => `DataGrid {
            Column { "SlotGridColumn", o => ${cell}, sortable: true, filterable: true },
            rows: ${rows},
            selection: picked
          }`;
const gridProbe = (t: FrontendTarget): string =>
  isReferencePair(t)
    ? `,
        QueryView { of: ShopApi.listProduct(), data: rows => ${gridTable("rows", "o.name")} }`
    : `,
        ${gridTable("products", "o.name")}`;
const GRID_FRAMEWORKS: ReadonlySet<string> = new Set([
  "react",
  "vue",
  "svelte",
  "angular",
  "feliz",
]);

/** A `Dropdown` — its accessible name.  Only where the capability table
 *  admits it (`loom.target-unsupported#dropdown` elsewhere). */
const DROPDOWN_PROBE = `,
        Dropdown { trigger: Text { "SlotDropdownTrigger" }, label: "SlotDropdownAria", Text { "SlotDropdownItem" } }`;
const dropdownRenders = (t: FrontendTarget): boolean =>
  uiCapabilityOfFrameworkOrPlatform(t.framework ?? t.platform, "primitive:Dropdown@body")
    .verdict === "supported";

/** A `Nav` with a section and a link — the frame's menu slots — and the `label:`
 *  of a `FileLink` and a `Chart`.  Rendered by the
 *  reference pair only (React with shadcn); every other target is frozen and
 *  refuses them (`loom.target-frozen-unsupported`). */
const NAV_PROBE = `,
        Nav {
          label: "SlotNavAria",
          NavSection { "SlotNavSection", NavLink { Home(), label: "SlotNavLink" } }
        },
        FileLink { doc, label: "SlotFileLinkLabel" },
        Chart { kind: "bar", of: ShopApi.listPerName(), x: r => r.name, y: r => r.many, label: "SlotChartLabel" }`;
/** What that `Chart` plots. */
const PER_NAME = `
      projection PerName {
        name: string
        many: int
        from Product as p
        group by p.name
        select name = p.name, many = count()
      }`;
/** React on the shadcn pack: the one target that renders a page's api calls —
 *  reads, forms and scaffolded pages — and the frame menu. */
const isReferencePair = (t: FrontendTarget): boolean =>
  t.framework === "react" && t.pack === "shadcn";

const probeBody = (t: FrontendTarget): string =>
  PROBE_BODY.replace("__PAGED__", pagedProbe(t))
    .replace("__GRID__", GRID_FRAMEWORKS.has(t.framework ?? "") ? gridProbe(t) : "")
    .replace("__DROPDOWN__", dropdownRenders(t) ? DROPDOWN_PROBE : "")
    .replace("__NAV__", isReferencePair(t) ? NAV_PROBE : "");

/** Every authored literal the fixture carries — the (b) direction's input. */
const authored = (t: FrontendTarget): string[] => [
  ...new Set([
    ...[...probeBody(t).matchAll(/"(Slot[A-Za-z]+)"/g)].map((m) => m[1]!),
    ...(isReferencePair(t)
      ? ["SlotModalTrigger", "SlotModalTriggerTitle", "SlotAdminHeading"]
      : []),
    ...(hasTitledPage(t) ? ["SlotNavTitle"] : []),
  ]),
];

/** The titled page (a nav label derived from a page `title:`) is probed on the
 *  JS/Feliz/Flutter shells; HEEx pages render `<title>` through `assign(:page_title, …)`,
 *  which the inert-call scan reads as a text node. */
const hasTitledPage = (t: FrontendTarget): boolean => t.platform !== "elixir";

/** The fixture: every slot on one page and, on the reference pair, the pages
 *  that write through the api — a `Modal` with a `trigger:` Button over an
 *  operation form, the conditional form chrome (a `DestroyForm`, a `CreateForm`
 *  over an enum field) and a scaffold (its list/detail/new pages + their frame
 *  menu). */
function uiBlock(t: FrontendTarget): string {
  return `
  ui WebApp${isReferencePair(t) ? " has pages(of: [ShopApi]), home" : ""} {
    ${t.framework ? `framework: ${t.framework}` : ""}
    page Probe {
      route: "/probe"
      state {
        modalOpen: bool = false
        name: string = ""
        qty: int = 0
        secret: string = ""
        notes: string = ""
        choice: string = ""
        flag: bool = false
        doc: File
        picked: string[] = []
        products: Product[] = []
        tableQuery: string = ""
        pageNum: int = 1
        sortKey: string = ""
        sortDir: string = "asc"
      }
      body: ${probeBody(t)}
    }
    ${
      hasTitledPage(t)
        ? `page Titled {
      route: "/titled"
      title: "SlotNavTitle"
      body: Text { "SlotTitledBody" }
    }`
        : ""
    }
    ${
      SIGN_OUT_FRAMEWORKS.has(t.framework ?? "")
        ? `page Gated {
      route: "/gated"
      requires currentUser.role == agent
      body: Text { "SlotGatedBody" }
    }`
        : ""
    }
    ${isReferencePair(t) ? ADMIN_PAGE : ""}
  }`;
}

const ADMIN_PAGE = `page ProductAdmin(id: Product id) {
      route: "/products/:id/admin"
      body: Stack {
        Heading { "SlotAdminHeading" },
        QueryView { of: ShopApi.getProductById(id: id), data: p => Action { p.retire } },
        Modal {
          trigger: Button { "SlotModalTrigger", testid: "products-op-retire" },
          title: "SlotModalTriggerTitle",
          OperationForm { ShopApi.retireProduct(id: id) }
        },
        DestroyForm { ShopApi.destroyProduct(id: id) }
      }
    }`;

const DOMAIN = `
  api ShopApi has routes(of: Catalog)
  subdomain Catalog {
    context Cat has handlers {
      enum Status { Active, Retired }
      aggregate Product has crud {
        name: string
        status: Status
        price: money
        derived display: string = name
        operation retire() { status := Retired }
      }
      aggregate Review has crud {
        product: Product id
        body: string
      }
    }
  }
  storage db { type: postgres }
  storage blobs { type: localDisk }
  resource s { for: Cat, kind: state, use: db }
  resource f { for: Cat, kind: objectStore, use: blobs }`;

/** The frontends whose pack shell draws a Sign out control, and only under
 *  `auth: ui` — so the fixture's web deployable declares it, putting that
 *  control (and its chrome key) in every one of their cells. */
const SIGN_OUT_FRAMEWORKS: ReadonlySet<string> = new Set(["react", "vue", "svelte", "angular"]);

function frontendSystem(t: FrontendTarget): string {
  const deployables =
    t.platform === "elixir"
      ? `deployable phoenixApp {
      platform: elixir, contexts: [Cat], resources: [s, f], serves: ShopApi,
      design: "${t.pack}", ui: WebApp, port: 4000
    }`
      : `deployable api { platform: node contexts: [Cat] resources: [s, f] serves: ShopApi port: 3000${
          SIGN_OUT_FRAMEWORKS.has(t.framework ?? "") ? " auth: required" : ""
        } }
    deployable web {
      platform: ${t.platform}
      ${t.pack ? `design: "${t.pack}"` : designClauseFor(t.platform)}
      targets: api
      ui: WebApp
      port: 3005
      ${SIGN_OUT_FRAMEWORKS.has(t.framework ?? "") ? "auth: ui" : ""}
    }`;
  const user = SIGN_OUT_FRAMEWORKS.has(t.framework ?? "")
    ? "\n  user { id: string  role: string }\n  auth { provider: keycloak  enforcement: opt }"
    : "";
  return bindUiApis(`system Shop { roles { agent }${user}${isReferencePair(t) ? DOMAIN.replace("price: money", "price: money\n        listed: bool?").replace("aggregate Review", `${PER_NAME.trim()}\n      aggregate Review`) : DOMAIN}${uiBlock(t)}
    ${deployables}
  }`);
}

// --- targets -----------------------------------------------------------------

interface FrontendTarget {
  readonly id: string;
  /** The deployable `platform:` (`web`, `feliz`, `flutter`, `elixir`). */
  readonly platform: string;
  readonly pack?: string;
  /** The ui `framework:` clause; absent on the LiveView cells. */
  readonly framework?: string;
}

const FRONTENDS: readonly FrontendTarget[] = [
  { id: "mantine", platform: "web", framework: "react", pack: "mantine" },
  { id: "shadcn", platform: "web", framework: "react", pack: "shadcn" },
  { id: "mui", platform: "web", framework: "react", pack: "mui" },
  { id: "chakra", platform: "web", framework: "react", pack: "chakra" },
  { id: "vuetify", platform: "web", framework: "vue", pack: "vuetify" },
  { id: "shadcnVue", platform: "web", framework: "vue", pack: "shadcnVue" },
  { id: "shadcnSvelte", platform: "web", framework: "svelte", pack: "shadcnSvelte" },
  { id: "flowbite", platform: "web", framework: "svelte", pack: "flowbite" },
  { id: "angularMaterial", platform: "web", framework: "angular", pack: "angularMaterial" },
  { id: "primeng", platform: "web", framework: "angular", pack: "primeng" },
  { id: "spartanNg", platform: "web", framework: "angular", pack: "spartanNg" },
  { id: "feliz", platform: "feliz", framework: "feliz" },
  { id: "flutter", platform: "flutter", framework: "flutter" },
  { id: "coreComponents", platform: "elixir", pack: "coreComponents" },
  { id: "daisyui", platform: "elixir", pack: "daisyui" },
];

// --- waivers -----------------------------------------------------------------

interface Waiver {
  readonly kind: "defect" | "over-merge";
  /** The hand-off id (`D-I18N-n`) or the over-merge's name. */
  readonly id: string;
  /** Target ids the waiver covers (`*` = every frontend). */
  readonly targets: readonly string[] | "*";
  /** The dead keys it covers. */
  readonly key: RegExp;
  readonly reason: string;
}

const REACT = ["mantine", "shadcn", "mui", "chakra"] as const;
const VUE = ["vuetify", "shadcnVue"] as const;
const SVELTE = ["shadcnSvelte", "flowbite"] as const;
const NG = ["angularMaterial", "primeng", "spartanNg"] as const;
const HEEX = ["coreComponents", "daisyui"] as const;

/** `defect` — the key is dead because the target renders the text some other way
 *  (raw English, or not at all) where it should read the key.
 *  `over-merge` — the DESIGN residue `_walker/i18n-chrome.ts` documents (the
 *  app-shell / form / table-controls chrome is merged under the ui-wide i18n
 *  gate, so a target whose shell or pack renders only one of a pair, or a
 *  feature the fixture does not reach, carries the key unused).  An
 *  over-merge waiver may NEVER cover a key whose English the tree renders raw —
 *  that is a defect by definition, and the gate fails it. */
const DEAD_KEY_WAIVERS: readonly Waiver[] = [
  // --- design over-merge (_walker/i18n-chrome.ts) --------------------------
  {
    kind: "over-merge",
    id: "O-openMenu",
    targets: [
      ...REACT.filter((t) => t !== "chakra"),
      ...VUE,
      ...SVELTE,
      ...NG,
      "feliz",
      "flutter",
      ...HEEX,
    ],
    key: /^chrome\.openMenu$/,
    reason:
      "APP_SHELL_CHROME pair: a pack spells the nav toggle 'Open menu' (chakra) OR 'Toggle navigation'",
  },
  {
    kind: "over-merge",
    id: "O-toggleNavigation",
    targets: ["mantine", "mui", "chakra", "vuetify", ...NG, "feliz", "flutter", ...HEEX],
    key: /^chrome\.toggleNavigation$/,
    reason: "the other half of the openMenu/toggleNavigation pair",
  },
  {
    kind: "over-merge",
    id: "O-goBack",
    targets: ["shadcn"],
    key: /^chrome\.goBack$/,
    reason:
      'FORM_CHROME: the op dialog\'s dismiss says "Go back" only for an operation itself ' +
      "named cancel (`opDialogChrome`), and the fixture has none",
  },
  {
    kind: "over-merge",
    id: "O-closeDialog",
    targets: ["shadcn"],
    key: /^chrome\.closeDialog$/,
    reason:
      'FORM_CHROME: a close icon says "Close dialog" only beside an operation itself ' +
      "named close (`opDialogChrome`), and the fixture has none",
  },
  {
    kind: "over-merge",
    id: "O-opNotAllowed",
    targets: ["shadcn"],
    key: /^chrome\.opNotAllowed$/,
    reason:
      "FORM_CHROME: the disabled-trigger reason renders only on a `when`-gated op, and the " +
      "fixture has none (the catalog builders see UiIR, not the op's gate)",
  },
  {
    kind: "over-merge",
    id: "O-backToHome",
    targets: [...SVELTE, "feliz", "flutter", ...HEEX],
    key: /^chrome\.backToHome$/,
    reason: "APP_SHELL_CHROME: this shell's error/404 view has no recovery link",
  },
  {
    kind: "over-merge",
    id: "O-somethingWentWrong",
    targets: ["mui", "chakra", ...SVELTE, "feliz", "flutter", ...HEEX],
    key: /^chrome\.somethingWentWrong$/,
    reason:
      "APP_SHELL_CHROME: this shell has no route-level error view (the root one is rootErrorTitle)",
  },
  {
    kind: "over-merge",
    id: "O-rootErrorTitle",
    targets: [...VUE, ...NG, ...HEEX],
    key: /^chrome\.rootErrorTitle$/,
    reason: "APP_SHELL_CHROME: this shell has no ROOT error boundary (React's main.tsx one)",
  },
  {
    kind: "over-merge",
    id: "O-notFound",
    targets: [...SVELTE, "feliz", "flutter", ...HEEX],
    key: /^chrome\.notFound$/,
    reason: "APP_SHELL_CHROME: this shell emits no 404 view",
  },
  {
    kind: "over-merge",
    id: "O-primaryNav",
    targets: ["mui", "flutter"],
    key: /^chrome\.primaryNav$/,
    reason: "APP_SHELL_CHROME: this shell's nav landmark carries no aria-label",
  },
  {
    kind: "over-merge",
    id: "O-routeLoading",
    targets: [...VUE, ...SVELTE, ...NG, "feliz", "flutter", ...HEEX],
    key: /^chrome\.routeLoading$/,
    reason:
      "APP_SHELL_CHROME: only the React shells render a route-level Suspense fallback " +
      "(vue-router and Angular resolve a lazy route before rendering it; the rest have none)",
  },
  {
    kind: "over-merge",
    id: "O-skipToContent",
    targets: ["flutter"],
    key: /^chrome\.skipToContent$/,
    reason: "APP_SHELL_CHROME: a Flutter app has no skip link (no DOM tab order to skip)",
  },
  {
    kind: "over-merge",
    id: "O-arrayChrome",
    targets: ["shadcn"],
    key: /^pack\.\w+\.(addItem|removeItem|arrayUnsupported)\./,
    reason: "pack form chrome for ARRAY fields, merged per form — the fixture's forms have none",
  },
];

// --- harness -----------------------------------------------------------------

/** Strip Feliz's co-located `I18n` catalog module from `App.fs` (the one target
 *  whose catalog shares a file with its views). */
function stripFelizCatalog(src: string): string {
  const start = src.indexOf("module I18n =");
  if (start < 0) return src;
  const rest = src.slice(start + 1);
  const nextTop = rest.search(/\n(?:module|let|type|open) /);
  return src.slice(0, start) + (nextTop < 0 ? "" : rest.slice(nextTop));
}

/** The pack's no-sidebar app layout (the `{{else}}` branch of `app-shell`),
 *  rendered the way the shell emitter renders it under i18n.  No fixture reaches
 *  it through generation — a LiveView deployable always draws the sidebar layout
 *  — so its consumption sites are rendered from the pack template itself and
 *  joined to the tree the dead-key and raw-render directions read. */
function noSidebarLayout(t: FrontendTarget): string {
  const pack = loadPack(resolvePackDir(t.pack!));
  pack.setChromeI18n(true);
  return pack.render("app-shell", {
    hasSidebar: false,
    webModule: "ShopWeb",
    currentUser: false,
    skipToContent: shellChromeText("skipToContent", true),
    primaryNavAria: shellChromeAria("primaryNav", true),
    localeSwitcher: "",
  });
}

/** The files that can CONSUME a key — the target's app tree minus every file
 *  that IS a catalog (locale JSON, `lib/i18n.dart`, gettext `.po`/`.pot`, the
 *  Feliz `I18n` module) and minus the generated tests (a page object naming a
 *  key would make the check vacuously true). */
function consumptionTree(
  files: ReadonlyMap<string, string>,
  t: FrontendTarget,
): Map<string, string> {
  const root = t.platform === "elixir" ? "phoenix_app/" : "web/";
  const out = new Map<string, string>();
  if (t.platform === "elixir") out.set("phoenix_app/<no-sidebar app layout>", noSidebarLayout(t));
  for (const [p, src] of files) {
    if (!p.startsWith(root)) continue;
    if (/\/(e2e|test|node_modules)\//.test(p)) continue;
    if (/\.(json|po|pot)$/.test(p) || p.endsWith("lib/i18n.dart")) continue;
    out.set(p, p.endsWith("App.fs") ? stripFelizCatalog(src) : src);
  }
  return out;
}

const quoted = (k: string): RegExp =>
  new RegExp(`["'\`]${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`);

interface RoundTrip {
  catalog: Record<string, string>;
  dead: string[];
  /** Dead keys whose English IS rendered — raw, in a string/text position — so
   *  the key is not merely unused: the text ships untranslated at every locale. */
  rawDead: string[];
  raw: { key: string; file: string; line: string }[];
  /** Lines where an authored slot's translation call is inert markup — inside
   *  a plain quoted attribute (`title="t(…)"`) or a bare text node (`>t(…)`),
   *  where the framework renders the call as literal text instead of
   *  evaluating it. */
  unbound: { key: string; file: string; line: string }[];
  missing: string[];
  treeSize: number;
}

/** Files that can carry MARKUP a framework interprets (JSX, SFC templates,
 *  Angular's inline `template:`, HEEx `~H`), where a translation call only runs
 *  inside a binding (`{…}` / `{{…}}` / `:attr` / `[attr]` / `attr={…}`).
 *  Feliz and Flutter emit plain F# / Dart, where every call is an expression,
 *  so they have no inert position. */
const MARKUP_FILE = /\.(tsx?|vue|svelte|html|heex|exs?)$/;

/** A translation call for `key` in an INERT position: the value of a plain
 *  quoted attribute (`title="t('k', …)"` — no `:` / `[` / `{` binding), or a
 *  text node outside any interpolation braces (`>t("k", …)`; a `>` closing an
 *  arrow `=>` / `->`, or an Elixir pipe `|>`, is not a tag end).  Either renders the call's source text
 *  to the user. */
function inertCall(key: string): RegExp {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const call = `(?:\\bt|\\bpgettext)\\(\\s*["']${k}["']`;
  return new RegExp(
    `(?:(?:^|[\\s<])[A-Za-z_][\\w.-]*=(["'])[^"'{]*?${call}|(?<![=|-])>[^<{]*?${call})`,
  );
}

/** Files of a frontend that renders through plain F# / Dart expressions. */
const CODE_FILE = /\.(fs|dart)$/;

/** A translation call for `key` SPLICED into a string literal — the inert
 *  shape on Feliz and Flutter, where a rendered `(I18n.t "k" …)` /
 *  `t('k', …)` dropped into `prop.text "…"` / `Text('…')` keeps the key but
 *  prints the call.  Inside the outer literal the call's own quotes are
 *  escaped, so the key appears as `\"k\"` or `\'k\'`. */
function splicedCall(key: string): RegExp {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\\\["']${k}\\\\["']`);
}

function roundTrip(files: ReadonlyMap<string, string>, t: FrontendTarget): RoundTrip {
  const all = JSON.parse(files.get("contracts/messages.en.json") ?? "{}") as Record<string, string>;
  // The server-error codes (`problem.*` / `field.*`, #4473) are read by the
  // CODE a response carries — `t(pd.code, …)` — never by a literal key in the
  // tree, so they cannot be consumed the way this walk measures.
  const catalog = Object.fromEntries(
    Object.entries(all).filter(
      ([k]) =>
        !k.startsWith("msg.") && !(k in WIRE_ERROR_MESSAGES) && !(k in LIVE_WIRE_ERROR_MESSAGES),
    ),
  );
  const tree = consumptionTree(files, t);
  const text = [...tree.values()].join("\n");
  // The system catalog holds every text of the pack.  The React app's own leaves out
  // those only an unused helper shows, so a key it does hold has to be read.
  const own = isReferencePair(t)
    ? (JSON.parse([...files].find(([p]) => p.endsWith("/src/locales/en.json"))![1]) as object)
    : catalog;
  const dead = Object.keys(catalog).filter((k) => k in own && !quoted(k).test(text));
  const raw: RoundTrip["raw"] = [];
  const missing: string[] = [];
  const esc = (v: string): string => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  /** A line rendering `k`'s English raw — in a string or text position, with
   *  no key carrying that English on the same line (the bound `t(k, "…")`
   *  default is on the call's own line, so it never counts). */
  const rendersRaw = (k: string, textNodes = false): ((line: string) => boolean) => {
    const v = catalog[k]!;
    // The server-error codes count as keys carrying English too: the form-level
    // failure message binds a code's text on its own `t("problem.…", "…")` line.
    const sameText = Object.keys(all).filter((o) => all[o] === v);
    // An ICU message renders with its holes filled ("Delete {entity}" →
    // "Delete Product", case-folded by some emitters), so each hole matches any
    // run of text inside the same string/text node.
    const body = v
      .split(/\{[^}]+\}/)
      .map(esc)
      .join(`[^"'<>]+?`);
    const literal = new RegExp(`(["'>]\\s*)${body}(\\s*["'<])`, v.includes("{") ? "i" : "");
    // A markup text node also renders raw where it fills its own line, or
    // follows decoration inside the tag (`>← Back to home<`).  Only for a key
    // known to be rendered: a bare "Home" line is just as likely another
    // message's text (a derived nav label) as this key's.
    const textNode = new RegExp(`(?:^\\s*|>[^<>{}"'=]*?)${body}\\s*(?:<|$)`);
    return (line) =>
      (literal.test(line) || (textNodes && textNode.test(line))) &&
      !sameText.some((o) => line.includes(o));
  };
  const rawDead = dead.filter((k) => text.split("\n").some(rendersRaw(k)));
  const unbound: RoundTrip["unbound"] = [];
  for (const literal of authored(t)) {
    const keys = Object.keys(catalog).filter((k) => catalog[k] === literal);
    if (keys.length === 0) {
      missing.push(literal);
      continue;
    }
    const word = new RegExp(`(?<![A-Za-z])${literal}(?![A-Za-z])`);
    const inert = keys.map(inertCall);
    const spliced = keys.map(splicedCall);
    for (const [file, src] of tree) {
      const markup = MARKUP_FILE.test(file);
      const code = CODE_FILE.test(file);
      for (const line of src.split("\n")) {
        if (word.test(line) && !keys.some((k) => line.includes(k))) {
          raw.push({ key: keys.join("|"), file, line: line.trim().slice(0, 160) });
        }
        if (
          (markup && inert.some((re) => re.test(line))) ||
          (code && spliced.some((re) => re.test(line)))
        ) {
          unbound.push({ key: keys.join("|"), file, line: line.trim().slice(0, 160) });
        }
      }
    }
  }
  // The same inert-position check over the rest of the catalog: the chrome a
  // pack or shell renders (`pack.<pack>.*`, `chrome.*`) has no authored
  // literal, but its call is just as dead when it lands in a plain attribute.
  const authoredKeys = new Set(
    authored(t).flatMap((l) => Object.keys(catalog).filter((k) => catalog[k] === l)),
  );
  const chrome = Object.keys(catalog)
    .filter((k) => !authoredKeys.has(k))
    .map((k) => [k, inertCall(k)] as const);
  for (const [file, src] of tree) {
    if (!MARKUP_FILE.test(file)) continue;
    for (const line of src.split("\n")) {
      for (const [k, re] of chrome) {
        if (re.test(line)) unbound.push({ key: k, file, line: line.trim().slice(0, 160) });
      }
    }
  }
  // And the raw half for shell / pack chrome (`chrome.*` — a fixed English
  // vocabulary; the scaffold `page.*` keys share theirs with domain names a
  // backend spells as identifiers) that IS consumed somewhere: a key bound at one
  // render site keeps it alive, so a second site that spells the English raw
  // (the shell's 404 view binds "Back to home" while its error view does not)
  // escapes the dead-key direction entirely.  Placeholder-free messages only:
  // an ICU hole matches any run of text, so "Delete {entity}" would also match
  // the bound default of "Delete this {entity}?" — the ICU chrome keeps the
  // dead-key direction alone.  Comment lines quote chrome in prose.
  const liveChrome = Object.keys(catalog)
    .filter((k) => k.startsWith("chrome.") && !catalog[k]!.includes("{") && !dead.includes(k))
    .map((k) => [k, rendersRaw(k, true)] as const);
  for (const [file, src] of tree) {
    for (const line of src.split("\n")) {
      if (/^\s*(?:\/\/|#|<!--|\{\/\*|\*)/.test(line)) continue;
      for (const [k, isRaw] of liveChrome) {
        if (isRaw(line)) raw.push({ key: k, file, line: line.trim().slice(0, 160) });
      }
    }
  }
  return { catalog, dead, rawDead, raw, unbound, missing, treeSize: tree.size };
}

/** The keys only a FORM reads: the shared form chrome, and the pack strings
 *  whose every reader is one of the pack's form templates.  A pack's catalog
 *  carries them whether or not the ui has a form. */
function formOnlyKeys(t: FrontendTarget): (key: string) => boolean {
  // `Toolbar` reads this one; it is in the table for the merge gate alone.
  const shared = new Set(Object.keys(FORM_CHROME).filter((k) => k !== "chrome.toolbarActions"));
  const inForm = new Set<string>();
  const elsewhere = new Set<string>();
  if (t.pack) {
    const dir = resolvePackDir(t.pack);
    for (const file of readdirSync(dir).filter((n) => n.endsWith(".hbs"))) {
      const names = readFileSync(join(dir, file), "utf8").matchAll(
        /\{\{chrome(?:Value|Attr "[^"]+")? "(\w+)"/g,
      );
      const into = /^(?:form|field-input)-/.test(file) ? inForm : elsewhere;
      for (const [, name] of names) into.add(name!);
    }
  }
  return (key) => {
    const packName = /^pack\.\w+\.(\w+)\./.exec(key)?.[1];
    return packName === undefined
      ? shared.has(key)
      : inForm.has(packName) && !elsewhere.has(packName);
  };
}

const waiversFor = (t: FrontendTarget, key: string): Waiver | undefined =>
  DEAD_KEY_WAIVERS.find((w) => (w.targets === "*" || w.targets.includes(t.id)) && w.key.test(key));

// --- the frontend half -------------------------------------------------------

describe("i18n round trip — frontends (M-T9.39)", () => {
  it("the fixture authors one literal for every USER_VISIBLE_SLOTS role", () => {
    const declared = [
      ...new Set(
        Object.values(USER_VISIBLE_SLOTS)
          .flat()
          .map((s) => s.role),
      ),
    ].sort();
    expect(Object.keys(SLOT_ROLES).sort()).toEqual(declared);
    for (const literal of Object.values(SLOT_ROLES)) {
      expect(PROBE_BODY + DROPDOWN_PROBE + NAV_PROBE).toContain(`"${literal}"`);
    }
  });

  const usedWaivers = new Set<Waiver>();

  for (const t of FRONTENDS) {
    it(`${t.id}: every key consumed, every authored slot keyed`, async () => {
      const files = await generateSystemFiles(frontendSystem(t));
      const r = roundTrip(files, t);
      // Vacuity guards: a catalog with the authored slots, a tree to search.
      expect(Object.keys(r.catalog).length, `${t.id}: empty catalog`).toBeGreaterThan(40);
      expect(r.treeSize, `${t.id}: empty consumption tree`).toBeGreaterThan(3);

      // Both directions are computed before anything is asserted, and asserted
      // as ONE object, so a failure names every direction it trips.
      const unwaivedDead: string[] = [];
      const rawOverMerged: string[] = [];
      const outOfForms = isReferencePair(t) ? () => false : formOnlyKeys(t);
      for (const k of r.dead) {
        if (outOfForms(k)) {
          if (r.rawDead.includes(k)) rawOverMerged.push(`form chrome: ${k}`);
          continue;
        }
        const w = waiversFor(t, k);
        if (!w) unwaivedDead.push(k);
        else {
          usedWaivers.add(w);
          // A dead key whose English the tree renders raw is untranslated
          // text, never a design over-merge.
          if (w.kind === "over-merge" && r.rawDead.includes(k)) rawOverMerged.push(`${w.id}: ${k}`);
        }
      }
      expect(
        {
          // (a) catalog keys nothing in the tree reads (after the waivers).
          deadKeys: unwaivedDead,
          // (b) authored literals the extraction pass never catalogued.
          uncatalogued: r.missing,
          // (b) lines that render an authored literal without its key.
          rawRendered: r.raw,
          // (c) lines whose translation call the framework never evaluates.
          unbound: r.unbound,
          // (b) at catalog scope: raw text hiding behind an unused key.
          rawOverMerged,
        },
        t.id,
      ).toEqual({
        deadKeys: [],
        uncatalogued: [],
        rawRendered: [],
        unbound: [],
        rawOverMerged: [],
      });
      // A waiver that covers this cell must still be matched by a dead key —
      // the per-cell stale arm (a key that came alive un-waives itself).
      for (const w of DEAD_KEY_WAIVERS) {
        if (!(w.targets === "*" || w.targets.includes(t.id))) continue;
        const live = Object.keys(r.catalog).filter((k) => w.key.test(k) && !r.dead.includes(k));
        expect(live, `${t.id}: waived keys are consumed now — narrow the waiver`).toEqual([]);
      }
    });
  }

  it("every waiver is still used by some cell (the global stale arm)", () => {
    const stale = DEAD_KEY_WAIVERS.filter((w) => !usedWaivers.has(w)).map((w) => w.id);
    expect(stale).toEqual([]);
  });
});

// --- the forbidden view of a page-level `requires` ---------------------------

/** The four pack-rendered frontends draw their own forbidden fallback for a
 *  `requires`-gated page; one cell per framework. */
const FORBIDDEN_CELLS: readonly FrontendTarget[] = [
  { id: "mantine", platform: "web", framework: "react", pack: "mantine" },
  { id: "vuetify", platform: "web", framework: "vue", pack: "vuetify" },
  { id: "flowbite", platform: "web", framework: "svelte", pack: "flowbite" },
  { id: "angularMaterial", platform: "web", framework: "angular", pack: "angularMaterial" },
];

/** A minimal `auth: ui` frontend with a `requires`-gated page.  `heading` is
 *  the authored text that turns the UI's i18n runtime on (empty ⇒ off). */
const gatedSystem = (t: FrontendTarget, heading: string): string =>
  bindUiApis(`
system Helpdesk {
  roles { agent }
  user { id: string  role: string }
  auth { provider: keycloak oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") } }
  subdomain Support {
    context Tickets has handlers {
      aggregate Ticket { subject: string }
      policy { read Ticket requires true }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi has routes(of: Support)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi resources: [st] port: 8080 auth: required }
  ui WebApp {
    framework: ${t.framework}
    page Secret { route: "/secret" requires currentUser.role == agent body: Stack { ${heading} Divider {} } }
  }
  deployable web { platform: ${t.platform} design: "${t.pack}" targets: api ui: WebApp port: 3001 auth: ui }
}`);

describe("i18n round trip — the page-level `requires` forbidden view", () => {
  for (const t of FORBIDDEN_CELLS) {
    it(`${t.id}: the forbidden text is catalogued, read through its key, and bound`, async () => {
      const files = await generateSystemFiles(gatedSystem(t, 'Heading { "Secret" },'));
      const r = roundTrip(files, t);
      const keys = ["chrome.forbiddenTitle", "chrome.forbiddenBody"];
      expect(keys.map((k) => r.catalog[k])).toEqual([
        "Forbidden",
        "You do not have access to this page.",
      ]);
      const about = (rows: { key: string }[]) => rows.filter((x) => keys.includes(x.key));
      expect({
        dead: r.dead.filter((k) => keys.includes(k)),
        // The English rendered raw next to a catalogued key.
        raw: about(r.raw),
        // The key present but inside inert markup.
        unbound: about(r.unbound),
      }).toEqual({ dead: [], raw: [], unbound: [] });
    });

    it(`${t.id}: an app without a translation runtime keeps the literal English`, async () => {
      const files = await generateSystemFiles(gatedSystem(t, ""));
      const page = [...files].find(
        ([p, src]) => p.startsWith("web/") && /currentUser/.test(src) && /agent/.test(src),
      );
      expect(page, `${t.id}: no gated page emitted`).toBeDefined();
      expect(page![1]).toContain("Forbidden");
      expect(page![1]).not.toContain("chrome.forbidden");
    });
  }
});

// --- chrome slots on the JS frontends ----------------------------------------

const JS_FRONTENDS = FRONTENDS.filter((t) =>
  ["react", "vue", "svelte", "angular"].includes(t.framework ?? ""),
);

/** A titled page, a named rule and, on the reference pair, an operation's
 *  `Action` in a row and on a record's own page. */
const CHROME_SLOTS_SYSTEM = (t: FrontendTarget): string =>
  bindUiApis(`
  system Clinic {
    subdomain S { context C has handlers {
      aggregate Appt {
        status: string
        qty: int
        create(status: string, qty: int) { }
        operation complete() { status := "Done" }
        invariant qtyNonNegative: qty >= 0
      }
    } }
    api A has routes(of: S)
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    ui W {
      framework: ${t.framework}
      page Console {
        route: "/console"
        title: "SlotConsoleTitle"
        body: Stack { ${
          isReferencePair(t)
            ? `QueryView { of: A.listAppt(), paged: true, data: rows => Table { rows: rows.items,
            Column { "Done", o => Action { o.complete } } } }`
            : 'Text { "Nothing booked" }'
        } }
      }
      ${
        isReferencePair(t)
          ? `page New { route: "/new" body: CreateForm { A.createAppt } }
      page Detail(id: Appt id) {
        route: "/detail/:id"
        body: QueryView { of: A.getApptById(id: id), data: a => Stack { Action { a.complete } } }
      }`
          : ""
      }
    }
    deployable api { platform: node contexts: [C] resources: [st] serves: A port: 3000 }
    deployable web { platform: ${t.platform} design: "${t.pack}" targets: api ui: W port: 3001 }
  }`);

describe("i18n chrome slots — nav label from a page title, a rule's message, Action label (JS frontends)", () => {
  for (const t of JS_FRONTENDS) {
    it(`${t.id}: the nav link reuses the page-title key${
      isReferencePair(t) ? "; Action renders the op key" : ""
    }`, async () => {
      const files = await generateSystemFiles(CHROME_SLOTS_SYSTEM(t), { locales: ["ar"] } as never);
      const catalog = JSON.parse(files.get("contracts/messages.en.json")!) as Record<
        string,
        string
      >;
      const titleKeys = Object.keys(catalog).filter((k) => catalog[k] === "SlotConsoleTitle");
      // One translator entry for the title, not one per surface.
      expect(titleKeys).toHaveLength(1);

      const tree = [...consumptionTree(files, t)].filter(([f]) => !/\.(css|svg)$/.test(f));
      const readers = (key: string) =>
        tree.filter(([, src]) => quoted(key).test(src)).map(([f]) => f);
      // A `message`-bearing rule's client refine carries its catalog key as the
      // `code` the form localizes at render time (the English literal is only
      // the fallback), so the rule is read through the catalog.  Angular has no
      // schema module: it checks the rule in the form's own component.
      const ruleKey = Object.keys(catalog).find((k) => /\.Appt\.rule\.qtyNonNegative$/.test(k));
      expect(ruleKey, "the named rule is catalogued").toBeDefined();
      if (t.framework !== "angular") {
        expect(readers(ruleKey!).length, "a client schema reads the rule key").toBeGreaterThan(0);
      }
      // The title key is read by the page AND by the app shell's nav link.
      expect(readers(titleKeys[0]!).length, "page + shell read the title key").toBeGreaterThan(1);
      if (isReferencePair(t)) {
        const opKey = Object.keys(catalog).find((k) => /\.Appt\.op\.complete$/.test(k));
        expect(opKey, "the operation's identity key is catalogued").toBeDefined();
        // The detail and the row `Action` (the only readers of the op key here).
        expect(readers(opKey!).length).toBeGreaterThan(0);
      }
      // Absence claim (string tier, labelled): no emitted line renders the bare
      // English "Complete" button label or the bare title outside a `t()` call.
      for (const [file, src] of tree) {
        for (const line of src.split("\n")) {
          if (/^\s*(\/\/|\*|<!--)/.test(line)) continue;
          expect(line, `${file}: bare op label`).not.toMatch(/>\s*Complete\s*</);
          if (line.includes("SlotConsoleTitle") && !file.endsWith("index.html")) {
            expect(line, `${file}: title outside t()`).toMatch(/\bt\(|\bI18n/);
          }
        }
      }
    });
  }
});

// --- the backend half --------------------------------------------------------

/** The five backends.  None ships a runtime catalog: each answers a rule's
 *  identity key as the wire `code` and the client localizes (#4473), so the
 *  backend half of the round trip is that every named rule is RAISED under
 *  its key and that the system catalog (`contracts/messages.en.json`) carries it. */
const BACKENDS = ["node", "dotnet", "python", "java", "elixir"] as const;

/** Named rules on every rung the catalog serves: a field `check` and a
 *  cross-field `invariant` (the WIRE rung), a precondition over a PARAMETER
 *  (wire) and one over the aggregate's own STATE (the DOMAIN FLOOR — only a
 *  domain throw can see it), and an unnamed invariant (no code at all). */
const RULES = {
  check: "skuRequired",
  invariant: "nameLength",
  paramPre: "amountPositive",
  statePre: "notRetired",
} as const;

const backendSystem = (platform: string): string =>
  bindUiApis(`
  system S {
    subdomain Sales {
      context Cat has handlers {
        aggregate Product {
          sku: string check ${RULES.check}: sku.length > 0
          name: string
          qty: int
          retired: bool
          invariant ${RULES.invariant}: name.length >= 2 and name.length <= 120
          invariant qty >= 0
          create(name: string, sku: string, qty: int, retired: bool) { }
          operation restock(amount: int) {
            precondition ${RULES.paramPre}: amount >= 1
            precondition ${RULES.statePre}: not retired
            qty := qty + amount
          }
        }
      }
    }
    api CatApi has routes(of: Sales)
    storage db { type: postgres }
    resource st { for: Cat, kind: state, use: db }
    deployable api { platform: ${platformSource(platform)} contexts: [Cat] resources: [st] serves: CatApi port: 8080 }
  }`);

describe("i18n round trip — backend rule-key codes", () => {
  // An operation's precondition carries the operation's name; a rule of the
  // aggregate itself does not.
  const expected = [
    `Cat.Product.rule.${RULES.check}`,
    `Cat.Product.rule.${RULES.invariant}`,
    `Cat.Product.restock.rule.${RULES.paramPre}`,
    `Cat.Product.restock.rule.${RULES.statePre}`,
  ].sort();

  for (const platform of BACKENDS) {
    it(`${platform}: every named rule is raised under its key, and catalogued for translators`, async () => {
      const files = await generateSystemFiles(backendSystem(platform));
      const codesIn = (s: string): string[] =>
        [...new Set(s.match(/Cat\.Product\.(?:\w+\.)?rule\.[A-Za-z0-9]+/g) ?? [])].sort();
      // No runtime catalog on the backend: only `.loom/` holds the text.
      expect(
        [...files.keys()].filter((p) =>
          /\.(po|pot|properties)$|LoomMessages\.cs$|app\/i18n\.py$/.test(p),
        ),
        `${platform}: a runtime message catalog`,
      ).toEqual([]);
      // Raise sites: every source file of the backend (not `.loom/`, not
      // generated tests) — the state precondition only by the domain floor.
      const raised = codesIn(
        [...files]
          .filter(([p]) => !p.startsWith(".loom/") && !/(^|\/)(test|tests|e2e)\//.test(p))
          .map(([, s]) => s)
          .join("\n"),
      );
      expect(raised.filter((c) => expected.includes(c))).toEqual(expected);
      // The translators' catalog carries every key the backend raises.
      const system = codesIn(files.get("contracts/messages.en.json") ?? "");
      expect(
        raised.filter((c) => !system.includes(c)),
        `${platform}: raised, not catalogued`,
      ).toEqual([]);
    });
  }
});

// --- untitled page names + the ProvenanceInfo disclosure ----------------------
//
// Two strings the model never authors as a literal, so no fixture slot covers
// them: an UNTITLED page's name (Feliz's navbar link, Flutter's app-bar title)
// and the `ProvenanceInfo` disclosure's accessible name and row labels.  Each
// is catalogued, consumed through its key, and a translated locale value lands
// in the catalog the app compiles in beside the source one.

/** The frontends that are their own deployable platform; every other ui
 *  framework renders on `platform: web`. */
const SELF_HOSTED: ReadonlySet<string> = new Set(["feliz", "flutter"]);

/** An aggregate with a `provenanced` field shown through `ProvenanceInfo` — on
 *  React's by-id read, on every other frontend over a record in hand —
 *  plus one untitled hand-written page, so the nav has two top-level pages. */
const provSystem = (framework: string): string =>
  bindUiApis(`
  system ProvDemo {
    subdomain Ordering {
      context Ordering has handlers {
        aggregate Order has crud {
          reference: string
          total: int provenanced
          derived display: string = reference
        }
      }
    }
    ui Web {
      ${SELF_HOSTED.has(framework) ? "" : `framework: ${framework}`}
      ${
        framework === "react"
          ? `page OrderDetail(id: Order id) {
        route: "/orders/:id"
        body: QueryView {
          of: OrderingApi.getOrderById(id: id),
          data: o => ProvenanceInfo { of: o, field: "total" }
        }
      }`
          : recordMarkup(framework, "Order", {
              record: 'ProvenanceInfo { of: entry, field: "total" }',
            })
      }
      page Notes { route: "/notes" body: Text { "Some notes" } }
    }
    storage primary { type: postgres }
    resource orderingState { for: Ordering, kind: state, use: primary }
    api OrderingApi has routes(of: Ordering)
    deployable api { platform: node, contexts: [Ordering], resources: [orderingState], port: 3000, serves: OrderingApi }
    deployable web { platform: ${SELF_HOSTED.has(framework) ? framework : "web"}${designClauseFor(framework)}, targets: api, ui: Web, port: 3001 }
  }`);

const PROV_KEYS = {
  "chrome.provenanceHowComputed": ["How this value was computed", "Wie der Wert berechnet wurde"],
  "chrome.provenanceRule": ["Rule", "Regel"],
  "chrome.provenanceValue": ["Value", "Wert"],
} as const;

const DE_PROV = Object.fromEntries(Object.entries(PROV_KEYS).map(([k, [, de]]) => [k, de]));

/** Every file of the frontend deployable that consumes keys (not a catalog). */
function appSource(files: ReadonlyMap<string, string>): string {
  return [...files]
    .filter(([p]) => p.startsWith("web/") && !/\.json$|lib\/i18n\.dart$|\/(e2e|test)\//.test(p))
    .map(([p, s]) => (p.endsWith("App.fs") ? stripFelizCatalog(s) : s))
    .join("\n");
}

const json = (files: ReadonlyMap<string, string>, path: string): Record<string, string> =>
  JSON.parse(files.get(path)!) as Record<string, string>;

describe("i18n round trip — ProvenanceInfo chrome", () => {
  // Per target: the file the translated `de` catalog lands in, and how one of
  // its rows reads there.
  const jsRow = (k: string, v: string): string => `"${k}": "${v}"`;
  const TARGETS = [
    { framework: "react", de: /locales\/de\.json$/, row: jsRow },
    { framework: "vue", de: /locales\/de\.json$/, row: jsRow },
    { framework: "svelte", de: /locales\/de\.json$/, row: jsRow },
    { framework: "angular", de: /locales\/de\.json$/, row: jsRow },
    {
      framework: "feliz",
      de: /App\.fs$/,
      row: (k: string, v: string) => `"${k}", "${v}"`,
    },
    {
      framework: "flutter",
      de: /lib\/i18n\.dart$/,
      row: (k: string, v: string) => `'${k}': '${v}'`,
    },
  ] as const;

  for (const t of TARGETS) {
    it(`${t.framework}: catalogued, read through its key, and the translated value ships`, async () => {
      const files = await generateSystemFiles(provSystem(t.framework), {
        translations: new Map([["de", DE_PROV]]),
      });
      const system = json(files, "contracts/messages.en.json");
      const source = appSource(files);
      const deFile = [...files].find(([p]) => p.startsWith("web/") && t.de.test(p))![1];
      for (const [key, [english, german]] of Object.entries(PROV_KEYS)) {
        expect(system[key], `${key} catalogued`).toBe(english);
        expect(source, `${key} consumed`).toMatch(quoted(key));
        expect(deFile, `${key} translated`).toContain(t.row(key, german));
      }
    });
  }

  it("a UI with no ProvenanceInfo carries none of the keys", async () => {
    const files = await generateSystemFiles(
      provSystem("react")
        .replace("total: int provenanced", "total: int")
        .replace('ProvenanceInfo { of: o, field: "total" }', "Text { string(o.total) }"),
    );
    const system = json(files, "contracts/messages.en.json");
    expect(Object.keys(system).filter((k) => k.startsWith("chrome.provenance"))).toEqual([]);
  });
});

describe("i18n round trip — untitled page names", () => {
  const NOTES = /^Web\.page\.Notes\.name\.\w+$/;

  for (const framework of ["feliz", "flutter", "react", "vue", "svelte", "angular"] as const) {
    it(`${framework}: the name is catalogued, bound through its key, and translatable`, async () => {
      const probe = await generateSystemFiles(provSystem(framework));
      const system = json(probe, "contracts/messages.en.json");
      const key = Object.keys(system).find((k) => NOTES.test(k));
      expect(key, "name entry for the untitled page").toBeDefined();
      expect(system[key!]).toBe("Notes");
      const files = await generateSystemFiles(provSystem(framework), {
        translations: new Map([["de", { [key!]: "Notizen" }]]),
      });
      expect(appSource(files)).toMatch(quoted(key!));
      // Flutter's catalog lives in `lib/i18n.dart` (not a consumer); Feliz's in
      // `App.fs`; the SPA frontends' in `locales/de.json`.
      const catalogPath =
        framework === "feliz"
          ? /App\.fs$/
          : framework === "flutter"
            ? /lib\/i18n\.dart$/
            : /locales\/de\.json$/;
      const catalogFile = [...files].find(([p]) => p.startsWith("web/") && catalogPath.test(p))![1];
      expect(catalogFile).toContain(
        framework === "feliz"
          ? `"${key}", "Notizen"`
          : framework === "flutter"
            ? `'${key}': 'Notizen'`
            : `"${key}": "Notizen"`,
      );
    });
  }

  it("a titled page contributes no name entry", async () => {
    const files = await generateSystemFiles(
      provSystem("flutter").replace(
        'route: "/notes" body',
        'route: "/notes" title: "My notes" body',
      ),
    );
    const system = json(files, "contracts/messages.en.json");
    expect(Object.keys(system).filter((k) => NOTES.test(k))).toEqual([]);
  });

  it("a page the nav never links carries no name entry (catalogued only when emitted)", async () => {
    for (const framework of ["react", "vue", "svelte", "angular"] as const) {
      const files = await generateSystemFiles(
        provSystem(framework).replace(
          'page Notes { route: "/notes"',
          'page Notes(id: string) { route: "/notes/:id"',
        ),
      );
      const system = json(files, "contracts/messages.en.json");
      expect(
        Object.keys(system).filter((k) => NOTES.test(k)),
        framework,
      ).toEqual([]);
    }
  });
});
