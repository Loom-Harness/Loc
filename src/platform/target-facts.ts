// ---------------------------------------------------------------------------
// Per-target FACTS — what each platform and ui framework IS, as data.
//
// The capability table (`src/util/target-capabilities.ts`) says what a target
// can render.  This table holds the other per-target facts the front half of
// the pipeline needs: which ui framework a platform renders by default, which
// design pack it falls back to, whether it serves the realtime stream, and so
// on.  Lowering, the validators and system composition read these fields
// (through `descriptorFor(platform).facts` / `frameworkFacts(framework)`)
// instead of comparing a platform or framework name against a literal, so a
// new target states its facts here and needs no edit under `src/ir/`,
// `src/language/` or `src/system/`.  A Biome plugin
// (`biome-plugins/no-target-name-literal.grit`) refuses such a comparison in
// those directories.
//
// Pure data with no surface import, so the client bundle can read it.  Each
// `PlatformSurface` carries its row as `facts` (`descriptor-consistency.test.ts`
// pins the identity).
// ---------------------------------------------------------------------------

import type { Platform } from "../ir/types/loom-ir.js";
import type { PackFormat } from "../util/builtin-formats.js";
import { type FrontendAxes, requireFrontendAxes } from "../util/frontend-axes.js";

// A design pack's facts sit beside its identity (`src/util/builtin-formats.ts`),
// where the pack loader can read them too; re-exported so every target fact
// has one home to import from.
export { PACK_FAMILY_FACTS, type PackFamilyFacts } from "../util/builtin-formats.js";

/** The credential a frontend's realtime subscription carries once its gate
 *  says it carries one. */
export type RealtimeCredentialShape = "session-cookie" | "cookie-web-bearer-native";

/** A position a predicate is compiled into a query at. */
export type QuerySite = "find" | "rowFilter" | "retrieval";

/** One platform's facts. */
export interface TargetFacts {
  /** The ui framework a deployable on this platform renders a bound ui in when
   *  the ui states no `framework:`.  Absent on a platform that renders no ui. */
  readonly defaultUiFramework?: string;
  /** True on a backend that renders a ui only when the deployable binds one
   *  (it embeds an SPA beside its api); false where the platform always renders
   *  its ui (a frontend, or a fullstack server-render runtime). */
  readonly rendersUiOnlyWhenBound: boolean;
  /** True where a deployable that renders a ui must state its `design:` (a
   *  pack, or a daisyUI theme on Feliz).  No pack is ever picked for it: the
   *  clause is required, so lowering and the generators never default one.
   *  False on a platform that carries no `design:` (a backend that renders no
   *  ui, the gateway, the mock, Flutter). */
  readonly carriesDesign: boolean;
  /** Hosts both a server api and a server-rendered ui in one deployable, so an
   *  e2e block against it follows the block's own call root (`api` or `ui`). */
  readonly fullstack: boolean;
  /** Emits the realtime SSE wire (`GET /realtime/events`). */
  readonly servesRealtime: boolean;
  /** The credential a realtime subscription from this frontend carries. */
  readonly realtimeCredential?: RealtimeCredentialShape;
  /** Implements the shared-table (TPH) inheritance layout. */
  readonly sharedTableInheritance: boolean;
  /** Cannot spell `this.<refColl>.contains(x)` in a row filter or write scope
   *  over relational rows: the renderer there reads the unmapped collection
   *  (or has no membership arm). */
  readonly noRefMembershipRowFilter?: boolean;
  /** The query positions where it cannot spell that membership inside an
   *  `exists` quantifier. */
  readonly noRefMembershipUnderExists?: readonly QuerySite[];
  /** Runs a domain unit test against a pure domain core rather than the
   *  domain object, so an operation's invariants are checked through the
   *  changeset at the one point the operation ends
   *  (`loom.test-throw-unsupported`). */
  readonly unitTestPureCore?: boolean;
  /** Seconds of compose healthcheck start grace the service needs under OIDC
   *  (the app warms the issuer's keys before it serves `/health`). */
  readonly oidcStartGraceSeconds?: number;
  /** Environment the target's runtime needs in a cluster, whatever the model:
   *  the k8s emitters put it in the workload's ConfigMap. */
  readonly clusterEnv?: Readonly<Record<string, string>>;
  /** The format of a frontend that renders its ui procedurally rather than
   *  through a `.hbs` design pack — it names the frontend's implicit
   *  model-text format, and its `design:` names no pack chrome. */
  readonly selfRenderedUiFormat?: string;
  /** Serves other web deployables behind one front door (`gathers:`), each
   *  under its base path; it hosts no ui, context or database of its own. */
  readonly gathersWebDeployables?: boolean;
  /** A contract-class backend: it hosts contexts and `serves:` apis, so a
   *  frontend may `targets:` it, but it runs no domain logic and owns no
   *  persistence, broker, migrations or tenancy filter of its own.  The
   *  checks that are about those skip it; the checks about the api surface
   *  and routing treat it as a backend. */
  readonly servesContractOnly?: boolean;
  /** An in-process listener (projection fold, workflow `on`, event-started
   *  `create`) of an event no broker carries is delivered through the outbox —
   *  retried, deduped on the consumer inbox and parked — rather than inline at
   *  most once. */
  readonly durableListeners?: boolean;
  /** Frozen: the target takes no new rendering and no bug fixes.  Its emitter
   *  changes only by a byte-identical refactor, by a shared change that flows
   *  into it mechanically and passes its existing wire-golden leg, or by an
   *  honest refusal.  The live targets are the reference pair (`docs/
   *  agent-runbook.md` → "Frozen targets"). */
  readonly frozen: boolean;
}

/** One ui framework's facts. */
export interface FrameworkFacts {
  /** The format a `design:` pack on this framework must declare.  Absent on a
   *  framework with no `.hbs` pack pipeline. */
  readonly packFormat?: PackFormat;
  /** The port a `web` deployable rendering this framework listens on when it
   *  states none.  Present exactly on the static-bundle frameworks. */
  readonly webDefaultPort?: number;
  /** What a `design:` value selects: a pack, a daisyUI theme, or nothing. */
  readonly designSlot: "pack" | "daisyui-theme" | "inert";
  /** The framework's forms build their dynamic-row and submit sentences by
   *  hand (`HAND_BUILT_FORM_SENTENCES`, the named set) instead of reading a pack's
   *  `sentenceChrome`. */
  readonly handBuiltFormSentences?: "rows" | "rowsAndGuards";
  /** Where the framework keeps page state, where its handlers sit, and the
   *  data access that follows (`src/util/frontend-axes.ts`). */
  readonly axes: FrontendAxes;
  /** The framework spells its page, store and page-object files with dashes
   *  (`place-order.tsx`); the others with underscores.  A SvelteKit route
   *  folder is a URL and keeps the route's spelling. */
  readonly dashedFiles?: true;
  /** Frozen, as {@link TargetFacts.frozen}: a ui on this framework is rendered
   *  by a frozen generator whatever platform hosts it. */
  readonly frozen: boolean;
}

const NO_UI_BACKEND: Omit<TargetFacts, "frozen"> = {
  rendersUiOnlyWhenBound: false,
  carriesDesign: false,
  fullstack: false,
  servesRealtime: true,
  sharedTableInheritance: true,
};

/** A backend that embeds a React SPA when the deployable binds a ui. */
const SPA_HOST_BACKEND: TargetFacts = {
  defaultUiFramework: "react",
  rendersUiOnlyWhenBound: true,
  carriesDesign: true,
  fullstack: false,
  servesRealtime: true,
  sharedTableInheritance: true,
  frozen: true,
};

const frontend = (defaultUiFramework: string, rest: Partial<TargetFacts> = {}): TargetFacts => ({
  defaultUiFramework,
  rendersUiOnlyWhenBound: false,
  carriesDesign: true,
  fullstack: false,
  servesRealtime: false,
  realtimeCredential: "session-cookie",
  sharedTableInheritance: false,
  frozen: true,
  ...rest,
});

const REACT_FACTS = frontend("react", { frozen: false });

/** Every platform's facts. */
export const TARGET_FACTS: Readonly<Record<Platform, TargetFacts>> = {
  // The reference backend.
  node: { ...NO_UI_BACKEND, durableListeners: true, frozen: false },
  // Embeds an SPA when the deployable binds a ui, like the other hosts.
  python: {
    ...NO_UI_BACKEND,
    rendersUiOnlyWhenBound: true,
    carriesDesign: true,
    frozen: true,
    // SQLAlchemy correlates the join-table subquery with the quantified row
    // only, so it joins the filtered table a second time and matches any row.
    noRefMembershipUnderExists: ["find", "rowFilter", "retrieval"],
  },
  // EF Core's query filter reads the ignored collection property; Java's
  // static `@SQLRestriction` has no membership arm.
  dotnet: { ...SPA_HOST_BACKEND, noRefMembershipRowFilter: true },
  java: { ...SPA_HOST_BACKEND, noRefMembershipRowFilter: true },
  elixir: {
    // LiveView renders server-side; an embedded SPA picks its own pack.
    defaultUiFramework: "phoenixLiveView",
    rendersUiOnlyWhenBound: false,
    carriesDesign: true,
    fullstack: true,
    servesRealtime: true,
    sharedTableInheritance: true,
    unitTestPureCore: true,
    noRefMembershipRowFilter: true,
    // A find renders the in-memory test inside the Ecto query; a retrieval
    // renders a subquery.
    noRefMembershipUnderExists: ["find"],
    // The app warms the issuer's JWKS before its Endpoint starts, so boot
    // waits on the IdP's own boot and realm import.
    oidcStartGraceSeconds: 60,
    // The Erlang VM sizes its port table by the open-file limit, which some
    // container runtimes set to 2^30: a table of over 512 MB, so the pod is
    // killed at its memory limit before the app starts.
    clusterEnv: { ERL_MAX_PORTS: "65536" },
    frozen: true,
  },
  // The static-bundle host: what it renders is its bound ui's framework;
  // a ui that states none renders React.  Live, because it hosts the
  // reference ui; a frozen framework it hosts is frozen by its own fact.
  web: REACT_FACTS,
  // Feliz renders F# procedurally; its `design:` selects a daisyUI theme.
  feliz: frontend("feliz", { selfRenderedUiFormat: "feliz" }),
  // Flutter renders Material widgets procedurally, so it carries no design,
  // and its native build has no HttpOnly cookie jar (D-FLUTTER-BEARER).
  flutter: frontend("flutter", {
    carriesDesign: false,
    realtimeCredential: "cookie-web-bearer-native",
    selfRenderedUiFormat: "flutter",
  }),
  // The front door over the web deployables it gathers: no ui, no contexts,
  // no database.
  gateway: {
    rendersUiOnlyWhenBound: false,
    carriesDesign: false,
    fullstack: false,
    servesRealtime: false,
    sharedTableInheritance: false,
    gathersWebDeployables: true,
    frozen: false,
  },
  // Serves the api surface with no domain logic and no database.
  mock: {
    rendersUiOnlyWhenBound: false,
    carriesDesign: false,
    fullstack: false,
    servesRealtime: false,
    sharedTableInheritance: false,
    servesContractOnly: true,
    frozen: false,
  },
};

/** Every ui framework's facts. */
const FRAMEWORK_FACTS: Readonly<Record<string, FrameworkFacts>> = {
  react: {
    webDefaultPort: 3001,
    packFormat: "tsx",
    designSlot: "pack",
    axes: requireFrontendAxes("react"),
    dashedFiles: true,
    frozen: false,
  },
  svelte: {
    webDefaultPort: 3002,
    packFormat: "svelte",
    designSlot: "pack",
    axes: requireFrontendAxes("svelte"),
    dashedFiles: true,
    frozen: true,
  },
  vue: {
    webDefaultPort: 3003,
    packFormat: "vue",
    designSlot: "pack",
    axes: requireFrontendAxes("vue"),
    dashedFiles: true,
    frozen: true,
  },
  angular: {
    webDefaultPort: 3004,
    packFormat: "angular",
    designSlot: "pack",
    handBuiltFormSentences: "rows",
    axes: requireFrontendAxes("angular"),
    dashedFiles: true,
    frozen: true,
  },
  phoenixLiveView: {
    packFormat: "heex",
    designSlot: "pack",
    axes: requireFrontendAxes("phoenixLiveView"),
    frozen: true,
  },
  feliz: {
    designSlot: "daisyui-theme",
    handBuiltFormSentences: "rows",
    axes: requireFrontendAxes("feliz"),
    dashedFiles: true,
    frozen: true,
  },
  flutter: {
    designSlot: "inert",
    handBuiltFormSentences: "rowsAndGuards",
    axes: requireFrontendAxes("flutter"),
    frozen: true,
  },
};

/** Every ui framework with facts, in a stable order. */
export function uiFrameworkNames(): string[] {
  return Object.keys(FRAMEWORK_FACTS);
}

/** The facts of a ui framework, or `undefined` for an unknown name. */
export function frameworkFacts(framework: string | undefined): FrameworkFacts | undefined {
  if (framework === undefined || !Object.hasOwn(FRAMEWORK_FACTS, framework)) return undefined;
  return FRAMEWORK_FACTS[framework];
}

/** The facts of the ui framework whose design packs declare `format`. */
export function frameworkFactsForPackFormat(
  format: string | undefined,
): FrameworkFacts | undefined {
  if (format === undefined) return undefined;
  return Object.values(FRAMEWORK_FACTS).find((f) => f.packFormat === format);
}
