import type {
  PlatformAdapterDefaults,
  PlatformAdapters,
  StyleAdapter,
} from "../generator/_adapters/index.js";
import type { SourceMapRecorder } from "../generator/_trace/sourcemap.js";
import type {
  HandWrittenProject,
  HandWrittenRefusal,
} from "../generator/typescript/hand-written.js";
import type { FrontendContract } from "../ir/contract/frontend-contract.js";
import type {
  ComponentIR,
  DeployableIR,
  EnrichedBoundedContextIR,
  Platform,
  SystemIR,
} from "../ir/types/loom-ir.js";
import type { MigrationsIR } from "../ir/types/migrations-ir.js";
import type { TargetCapabilityTable } from "../util/target-capabilities.js";
import type { PlatformOperations } from "./operations.js";
import type { TargetFacts } from "./target-facts.js";

// ---------------------------------------------------------------------------
// D-PHOENIX-SURFACE — framework host-capability building blocks.
//
// Encode the "host serves a framework iff it provides that framework's
// runtime" rule ONCE, as composable sets, rather than re-listing
// frameworks on every surface object (the lookup-table anti-pattern
// D-PHOENIX-SURFACE open-question #3 warns against).  A static-asset
// host's `hostableFrameworks` is exactly `STATIC_BUNDLE_FRAMEWORKS`;
// a runtime-coupled host unions its runtime framework on top.
// ---------------------------------------------------------------------------

/** Frameworks that compile to static assets and are therefore hostable
 *  by any platform that serves a static root — the frameworks a `web`
 *  deployable renders.  `react` is the Vite-built bundle; `svelte` is the SvelteKit
 *  adapter-static bundle; `vue` is the Vite-built Vue 3 bundle;
 *  `angular` is the `ng build` static `dist/<app>/browser` bundle.
 *  A new static-bundle framework joins here and becomes embeddable in
 *  every static-asset host with no per-host edit.
 *  (Phoenix is the one exception — it serves embedded SPAs under the
 *  `/app` path prefix, which SvelteKit needs `paths.base` wiring
 *  for; its surface lists its hostable set explicitly until that
 *  lands.) */
export const STATIC_BUNDLE_FRAMEWORKS: ReadonlySet<string> = new Set([
  "react",
  "svelte",
  "vue",
  "angular",
]);

/** Frameworks a BACKEND host can embed under its served static root.  A
 *  superset of `STATIC_BUNDLE_FRAMEWORKS` that adds `feliz`: Feliz is NOT a
 *  vite-only static bundle (it builds via `dotnet fable` → JS → `vite build`),
 *  so a static-asset FRONTEND host can't serve it — but a backend host owns
 *  its own Dockerfile and can run a `dotnet fable` SPA-build stage before
 *  serving the resulting static bundle.  Backend hosts advertise this set;
 *  the `web` platform stays on `STATIC_BUNDLE_FRAMEWORKS`.  Feliz still self-hosts only its own framework. */
export const EMBEDDABLE_FRAMEWORKS: ReadonlySet<string> = new Set([
  ...STATIC_BUNDLE_FRAMEWORKS,
  "feliz",
]);

// ---------------------------------------------------------------------------
// Platform surface contract.
//
// A small public interface every platform implementation
// (dotnet / node / web / …) exposes to the system orchestrator.
// Lets `system/index.ts` dispatch over a registry instead of
// `if (platform === "dotnet") ... else if (platform === "node") ...`
// branches, while INTENTIONALLY leaving each platform's internal
// emission strategy unconstrained — Hono uses procedural routes
// builders, .NET uses CQRS templates, React uses procedural TSX.
// That drift is a feature: the generated code reads idiomatically
// for each ecosystem.
//
// Add a new platform by:
//   1. Implement `PlatformSurface`.  Two layouts exist (see
//      docs/platforms.md):
//      - DEFAULT — a thin `src/platform/<name>.ts` surface delegating to
//        the emitters under `src/generator/<name>/`.  dotnet, elixir, java,
//        python, react, vue and svelte all follow this.
//      - VERSIONED PACKAGE — `src/platform/<family>/v<N>/index.ts`, a full
//        in-tree backend package (only `hono` today; see
//        docs/backend-packages.md).
//   2. Register it in `src/platform/registry.ts`.
//   3. Extend the `Platform` IR type + grammar.
// ---------------------------------------------------------------------------

export interface ComposeServiceShape {
  /** Environment variables: ordered tuples to keep yaml output stable. */
  env: Array<[string, string]>;
  /** Names of the env entries above that are SENSITIVE (passwords, app
   *  secret keys, tokens) and must NOT be emitted as plaintext in a
   *  k8s `ConfigMap`.  The backend is the source of truth for this — the
   *  k8s emitter routes these into a `Secret` instead (see
   *  docs/kubernetes.md), rather than guessing from the variable name.
   *  Compose ignores it (dev secrets are inline either way).  The DB
   *  connection string is handled separately via `dependsOnDb` and does
   *  not need to be listed here.  Omit / empty when the backend has no
   *  non-DB secrets (hono / .NET / python / the frontends). */
  secretEnvKeys?: readonly string[];
  /** Whether this service should `depends_on: db` with a healthcheck wait. */
  dependsOnDb: boolean;
  /** The internal port the service's HTTP listener binds to. */
  internalPort: number;
  /** Frontend whose built bundle fetches the API at a RELATIVE `/api`, served
   *  in compose by an in-process proxy (vite `preview` for react/vue/svelte; a
   *  tiny static+proxy `server.mjs` for angular).  That proxy needs to know
   *  where the backend is — and inside the compose network the backend is its
   *  SERVICE name, not `localhost`.  When set, the orchestrator injects
   *  `VITE_API_PROXY_TARGET` (→ the target backend's compose service) into the
   *  frontend's env so the proxy reaches it; the bundle stays same-origin
   *  (no CORS, no separate API host). */
  injectsApiProxyTarget?: boolean;
  /** Deployables this service waits on (`depends_on`, healthy): a gateway's
   *  parts and their backend, whose hosts its proxy resolves at start. */
  awaits?: readonly string[];
}

/** The pure-data half of a platform surface — the static descriptor
 *  fields with NO code-generation behaviour.  Split out from
 *  `PlatformSurface` so the front half of the toolchain (language
 *  validators, IR lowering / enrich / validate) can read platform
 *  facts from `platform/metadata.ts` WITHOUT importing the surface
 *  objects (which statically pull every backend generator).  The
 *  descriptor table in `metadata.ts` is the client-safe source of
 *  truth for these fields; `descriptor-consistency.test.ts` pins it
 *  against the live surfaces.  See docs/decisions.md / the registry
 *  metadata/generation split. */
export interface PlatformDescriptor {
  /** Discriminator value matching `Platform` in the IR / grammar. */
  readonly name: Platform;
  /** Default deployable port when the user doesn't specify one. */
  readonly defaultPort: number;
  /** Whether deployables on this platform get a postgres database
   * created by the db-init script. */
  readonly needsDb: boolean;
  /** Whether deployables on this platform mount a `ui:` binding
   * (i.e. render pages from a `ui { ... }` SystemMember).  React
   * and static frontends do; dotnet and hono backends don't;
   * phoenixLiveView does AS A FULLSTACK platform — its single
   * deployable both `serves:` an Api and mounts a `ui:`.
   * Consulted by the deployable validator instead of hardcoded
   * platform-string lists. */
  readonly mountsUi: boolean;
  /** Whether the platform is a frontend-only deployable (renders a
   * UI bundle but owns no server logic / DB).  True for `web`, `feliz`
   * and `flutter`; false for every backend.
   *
   * Frontend-only platforms get their `moduleNames` inherited from
   * the deployable they `targets:`, since they have no domain code
   * of their own — they just consume the backend's wire shapes. */
  readonly isFrontend: boolean;
  /** The set of `ui { framework: … }` values this platform can serve
   * when it `hosts:` a UI — the capability behind D-PHOENIX-SURFACE
   * (`docs/decisions.md`).
   *
   * Principled rule, not a hand-maintained lookup table: a host can
   * serve a framework **iff it provides the runtime that framework
   * requires**.  A framework that compiles to static assets
   * (`STATIC_BUNDLE_FRAMEWORKS`: react, vue, svelte, angular) is hostable by
   * any static-asset host — every backend that serves a static root
   * (`dotnet` → `wwwroot`, `node` → static middleware, `elixir` →
   * `priv/static`) plus the `web` platform.  A runtime-coupled framework
   * (LiveView, spelled `phoenixLiveView` here) is hostable only by its
   * runtime — Phoenix alone.  This is why Phoenix has the richest set: it is
   * the only platform that is *both* a server-render runtime *and* a
   * static-asset host.
   *
   * Dormant in this phase: the field records the capability; the
   * deployable validator's `hosts:`/`framework:` membership check that
   * consumes it lands with the grammar work.  Until then nothing reads
   * it, so populating it changes no generated output.  Values are
   * `Framework` grammar strings. */
  readonly hostableFrameworks: ReadonlySet<string>;
  /** What this target renders, per construct × position — supported, or
   *  refused with a stable reason.  The validator refuses a refused construct
   *  at compile time (`loom.target-unsupported`), so the emitter never meets
   *  it.  Pure data from `src/util/target-capabilities.ts`, shared with the
   *  emitters that pick a path per target. */
  readonly capabilities: TargetCapabilityTable;
  /** What this target is — its default ui framework and design pack, whether
   *  it serves realtime, and the other per-target facts the front half reads
   *  instead of comparing platform names.  Pure data from
   *  `src/platform/target-facts.ts`. */
  readonly facts: TargetFacts;
}

/** The full platform surface — its data descriptor plus the
 *  code-generation behaviour (`emitProject` / `composeService` / the
 *  adapter menu and the reserved lifecycle hooks).  Implemented by each
 *  `src/platform/<name>.ts`; resolved only through the generation
 *  registry (`platform/registry.ts`), which is server-side / never
 *  bundled into the client.  The front half consumes
 *  `PlatformDescriptor` via `metadata.ts` instead. */
/** What a platform's skeleton form C shell is built from (docs/skeleton.md):
 *  the contract and the briefs of one backend deployable, never its routes. */
export interface SkeletonShellInput {
  readonly sys: SystemIR;
  readonly deployable: DeployableIR;
  /** The deployable's reference OpenAPI document, as text. */
  readonly openapi: string;
  /** Each brief's route, its page in the bundle and the lines it outlines. */
  readonly briefs: readonly {
    readonly route: { readonly method: string; readonly path: string };
    readonly file: string;
    readonly outline: readonly string[];
  }[];
  /** The bundle's schema manifest, when the deployable has tables. */
  readonly schemaManifest?: string;
}

/** A skeleton form C shell: its files, and the ones the agent writes (written
 *  once, never over an existing file). */
export interface SkeletonShell {
  readonly files: Map<string, string>;
  readonly agentFiles: readonly string[];
}

/** Why a contract has no shell: the place and the shape that cannot be typed. */
export interface SkeletonShellRefusal {
  readonly refusal: string;
}

export interface PlatformSurface extends PlatformDescriptor {
  /** Skeleton form C: the typed shell around the form A bundle, paths from
   *  the bundle's root.  Absent on a platform that builds no shell. */
  skeletonShell?(input: SkeletonShellInput): SkeletonShell | SkeletonShellRefusal;
  /** All files for one deployable's project, paths relative to the
   * deployable's folder under `<outdir>/`.
   *
   * Contexts are typed as `EnrichedBoundedContextIR[]` because the
   * system orchestrator (`src/system/index.ts`) only ever invokes
   * `emitProject` after `enrichLoomModel` has run.  Threading the brand
   * through the surface lets each platform see enriched aggregates /
   * parts (associations / createInput populated) at compile time,
   * without local `as Enriched...` casts. */
  emitProject(args: {
    contexts: EnrichedBoundedContextIR[];
    deployable: DeployableIR;
    sys: SystemIR;
    /** The migrations this deployable carries and applies at boot: its
     *  deployable chain and the chain of every context it hosts
     *  (`src/ir/plan/migration-chains.ts`), in version order.
     *  When absent / empty, the platform emits no migration files.
     *  Frontend platforms (web / feliz / flutter) ignore this arg. */
    migrations?: MigrationsIR[];
    /** Generate-time observability switch — when true, the platform
     * emits trace-level domain instrumentation (domain-injected
     * `value_computed`, `precondition_evaluated`, etc.).  Off keeps the
     * artefact lean and the domain layer pure. */
    emitTrace?: boolean;
    /** For tests alone: keep the helpers nothing in the app reads.  Only the node
     *  backend leaves any out. */
    wholeHelpers?: boolean;
    /** Top-level (workspace-wide) components declared as bare
     *  `ModelMember`s in any reachable `.ddd` document — pure render
     *  functions visible to every page in every ui.  Today only the
     *  React generator consumes them (emits one
     *  `src/components/<Name>.tsx` per ui that references the
     *  component); other platforms ignore the arg. */
    topLevelComponents?: ComponentIR[];
    /** The system's Frontend Contract (`src/ir/contract/`): the resolved UI
     *  and exposed wire surface a frontend target emits from.  Built once per
     *  system by the orchestrator when the system declares a `ui`; a frontend
     *  target, or a backend embedding a frontend bundle, forwards it to the
     *  frontend generator.  Backends otherwise ignore it. */
    frontendContract?: FrontendContract;
    /** The deployable's resolved STYLE adapter — the backend's one fixed
     *  emission style.  The system orchestrator resolves it via
     *  `resolveStyle` and passes it here; the surface forwards it into its
     *  generator's `EmitCtx`.  Absent for frontends and for a backend with
     *  no adapter menu — the generator then falls back to its hardcoded
     *  default sibling. */
    styleAdapter?: StyleAdapter;
    /** Generate-time source-map recorder (`--sourcemap`, off by default —
     *  see https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/source-map-debug-kickoff.md).  Platforms that
     *  implement the emit bracket record whole-file construct regions
     *  into it as they place each per-aggregate/-operation artifact;
     *  absent means "record nothing" — every platform without a bracket
     *  yet is a no-op here, not an error. */
    sourcemap?: SourceMapRecorder;
    /** `.ddd` source text for every path an `OriginRef` can resolve to,
     *  keyed the same way as `GenerateSystemOptions.sourceTexts`
     *  (`src/system/index.ts`) — forwarded verbatim, no scoping.  Feeds
     *  target-native debug-info dialects a platform may weave into its own
     *  output (e.g. the .NET backend's enhanced C# `#line` directives, M7
     *  phase 6a); platforms without one simply ignore it.  No effect
     *  unless `sourcemap` is also present (same honest-skip convention). */
    sourceTexts?: ReadonlyMap<string, string>;
    /** Translated locale catalogs from the `ddd i18n` translator tree, keyed
     *  by locale tag (`de`, `pt-BR`), supplied by the caller that owns a
     *  filesystem (the CLI's `loadTranslations`; the playground's VFS).  A
     *  frontend platform with a JSON-file translation runtime emits one
     *  `src/locales/<locale>.json` per entry — scoped to its own ui's keys —
     *  and registers each in the generated `src/i18n.ts`.  Every backend
     *  platform, and the two frontends that compile their catalog into
     *  source (Feliz, Flutter), ignore it.  Phoenix emits one gettext `.po` per
     *  entry and negotiates among their tags at runtime. */
    translations?: ReadonlyMap<string, Record<string, string>>;
  }): Map<string, string>;
  /** The operational contract — health endpoints, the healthcheck command,
   *  listen families, log shape, broker and migration-runner facts — that the
   *  compose / k8s emitters read and the lifecycle leg proves
   *  (`src/platform/operations.ts`). */
  readonly operations: PlatformOperations;
  /** Inputs for the deployable's docker-compose service stanza. */
  composeService(args: {
    deployable: DeployableIR;
    sys: SystemIR;
    slug: string;
  }): ComposeServiceShape;

  /** This backend's persistence / style adapter menu +
   *  defaults.  Frontend platforms (`web` / `feliz` / `flutter`) omit both —
   *  they carry no domain code and version via the design-pack axis.
   *
   *  Exposed as a METHOD (not an eager field) on purpose: each surface
   *  is loaded early via `registry.ts`, inside the tolerated
   *  `registry → <surface> → generator → enrich → registry` import
   *  cycle.  Building the menu lazily reads the adapter bindings at
   *  call time — after every module finished initialising — avoiding
   *  init-order TDZ.  See D-ADAPTER-HOME in `docs/decisions.md`. */
  adapters?(): PlatformAdapters;
  /** Default adapter per `persistence:` strategy / `style:`
   *  when the source doesn't pin one.  Present iff `adapters()` is. */
  adapterDefaults?(): PlatformAdapterDefaults;

  /** What the hand-written files of one deployable may not do on this platform, paths
   *  relative to the deployable's folder.  Absent on a platform that does not judge
   *  them. */
  judgeHandWritten?(project: HandWrittenProject): HandWrittenRefusal[];

  /** A single VS Code launch configuration object (the shape that goes
   *  into `.vscode/launch.json`'s `configurations[]`) for one deployable
   *  on this platform, or `undefined` when the platform has no
   *  editor-debug story.  Emitted only under `--sourcemap`
   *  (`src/system/index.ts` collects the defined results across every
   *  deployable and wraps them via `renderVsCodeLaunchJson`); `slug` is
   *  `serviceSlug(deployable.name)`, passed in so the surface doesn't
   *  re-derive it.  Implemented by node (hono), dotnet, and java — the
   *  three backends with a native step-through debugger the emitted
   *  source-map substrate targets (see https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/dap-node-debug.md).
   *  python, elixir, and every frontend platform omit this method
   *  entirely (optional — no method is equivalent to always returning
   *  `undefined`). */
  debugLaunch?(args: {
    deployable: DeployableIR;
    slug: string;
    /** The deployable's hosted contexts — a surface whose artefact name
     *  depends on the declared types (the .NET root namespace) reads them. */
    contexts: EnrichedBoundedContextIR[];
  }): Record<string, unknown> | undefined;
}
