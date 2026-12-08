// ---------------------------------------------------------------------------
// RuntimeEngine — the swappable seam between "the generator produced
// files" and "a running preview answering requests".
//
// Today `NpmInstallBundleEngine` (real npm tarballs in-browser →
// esbuild-wasm VFS bundle → LoomRuntimeClient PGlite + Hono blob-
// import → sandbox preview bridge) is the one implementation.  This
// interface names the seam so that:
//
//   - A future FOSS-runtime engine (nodepod / WebContainer / …) is a
//     second implementation behind the SAME interface — adopted only
//     if it wins at e2e parity, never a rewrite.
//   - Tab-suspension recovery goes through `snapshot()` / `restore()`
//     rather than the lossy `respawn` path.
//
// `generate` (Langium → IR → files) stays OUTSIDE the engine: it is
// the Loom compiler and is engine-independent.  An engine consumes
// the generated `VirtualFile[]` plus a `DependencySet`.
// ---------------------------------------------------------------------------

import type { NavigationOutcome } from "../preview/auth-navigation.js";
import type { VirtualFile } from "../build/protocol.js";
import type { PreviewFramework } from "../build/deployables.js";
import type { BundleResult } from "../bundle/protocol.js";
import type { BrokerInspectResult } from "../../../src/emulation/broker-protocol.js";
import type { ResourceService } from "../runtime/infra-client.js";
import type {
  BootPlan,
  BootResult,
  DispatchResult,
  QueryResult,
  SerializedRequest,
  WipeResult,
} from "../runtime/protocol.js";
import type { DependencySet, RegistryResolver } from "./dependencies.js";
import type { LogLine } from "../util/log-line.js";

/** Static description of what an engine can do.  Lets the UI and the
 *  dependency layer adapt (e.g. relax the package allow-policy when
 *  `npmInstall` is true) without branching on engine id. */
export interface EngineCapabilities {
  /** Stable identifier, e.g. `"npm-install-bundle"` / `"nodepod"`. */
  readonly id: string;
  /** True for a real in-VM Node (npm scripts, dev server) rather
   *  than the bundle-and-run simulation. */
  readonly realNode: boolean;
  /** True when the engine performs a real `npm install` (vs. CDN
   *  module resolution). */
  readonly npmInstall: boolean;
  readonly database: "pglite" | "none";
  /** How much of the custom-package long tail the engine handles:
   *  `"common"` = a CDN-resolver subset; `"full"` = real install. */
  readonly customPackages: "none" | "common" | "full";
}

export interface PrepareInput {
  /** Files emitted by the Loom generator (engine-independent). */
  files: VirtualFile[];
  /** Packages the prepared build may import (P6 populates this;
   *  P0/P1 pass an empty set). */
  dependencies: DependencySet;
  /** Backend (Hono) entry paths, one per Node deployable, the default
   *  dispatch target first.  Non-empty — callers analyse the generated tree
   *  and only invoke `prepare` once a bundlable backend exists; the "nothing
   *  to bundle" wording stays in the caller because it needs the
   *  unsupported-deployable list. */
  backendEntries: string[];
  /** The frontend deployables, one bundle each. */
  frontendEntries?: { slug: string; entry: string; framework: PreviewFramework }[];
  /** Opt-in: bundle the Hono backend with an inline Source Map v3 that
   *  chains back to `.ddd` (via the `.ts.map` sidecars `files` carries
   *  when its generate step ran with `sourcemap: true`), so the
   *  browser's DevTools can breakpoint the running backend in `.ddd`.
   *  Off by default — undefined/false keeps the bundle byte-identical
   *  to today's output.  Backend-only (frontend `.ddd`→ debugging is
   *  out of scope; see `docs/debugging.md`). */
  sourcemap?: boolean;
}

/** One Node deployable's bundle. */
export interface BackendBundle {
  /** The deployable's slug — its generated folder (`""` in single-context
   *  mode, where the backend sits at the root). */
  slug: string;
  entry: string;
  bundle: BundleResult;
  /** False when the deployable's project has no database layer (no
   *  `host/schema.ts`): it boots on no storage.  Unset means it has one. */
  database?: false;
}

/** One frontend deployable's bundle. */
export interface FrontendBundle {
  /** The deployable's slug — its generated folder. */
  slug: string;
  entry: string;
  bundle: BundleResult;
}

/** What `prepare` yields — one bundle per Node deployable (the default
 *  dispatch target first) plus one per frontend, as the pipeline state stores
 *  them and the preview consumes them.  `frontends` is empty when a backend
 *  failed: the frontends are bundled only once every backend has. */
export interface PreparedBuild {
  backends: BackendBundle[];
  frontends: FrontendBundle[];
}

/** Minimal surface the preview's SW bridge needs.  `Preview.tsx`
 *  depends on this, not the whole engine, so the bridge is engine-
 *  agnostic. */
export interface RuntimeDispatcher {
  dispatch(req: SerializedRequest, target?: string): Promise<DispatchResult>;
  /** Follow a navigation the preview made into the backend (`/api/auth/login`
   *  and the redirects after it; see `preview/auth-navigation.ts`).
   *  `choosePersona` shows the identity provider's login page in the preview.
   *  Absent on a dispatcher without a session. */
  navigate?(
    path: string,
    ui: { choosePersona(issuer: string, personas: readonly string[]): Promise<string | null> },
  ): Promise<NavigationOutcome>;
  /** Answer an HTTP request the preview iframe sent to a fake cloud endpoint
   *  (a presigned S3 URL) from the infra worker.  Absent on an engine with no
   *  resource fakes. */
  serveInfraHttp?(req: {
    service: "s3";
    method: string;
    url: string;
    headers: Record<string, string>;
    body: Uint8Array;
  }): Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }>;
}

/** Opaque, structured-clone-serialisable engine state for the
 *  tab-suspension fix (P4).  Written atomically to IndexedDB on
 *  `freeze`/`pagehide`, replayed on resume instead of cold-booting. */
export interface EngineSnapshot {
  readonly engineId: string;
  readonly version: number;
  readonly blob: unknown;
}

export interface RuntimeEngineOptions {
  /** Fired when the engine had to discard unrecoverable state
   *  (e.g. the browser killed a backgrounded worker holding the
   *  PGlite DB).  The app flips the pipeline back to "needs Boot".
   *  Mirrors today's `LoomRuntimeClient.onRespawn`. */
  onLost?: () => void;
  /** Optional private-package resolver.  Engines without
   *  private-package support ignore it and reject `custom-private`
   *  specs with a clear diagnostic. */
  registryResolver?: RegistryResolver;
  /** Fired with `console.*` / stack lines captured in the backend
   *  runtime while serving a boot / dispatch — drives the "Backend"
   *  log stream in the Output panel.  Engines without a hosted backend
   *  ignore it. */
  onLog?: (lines: LogLine[]) => void;
}

export interface RuntimeEngine extends RuntimeDispatcher {
  readonly capabilities: EngineCapabilities;

  /** Bundle/install the generated project + its dependencies.
   *  Pure w.r.t. the engine's running state. */
  prepare(input: PrepareInput): Promise<PreparedBuild>;

  /** Bring the system up: open every storage of `plan`, migrate each (the
   *  recorded chain for its modules, rendered by the build worker), then
   *  start every backend on the storage it binds.  Each storage's `dataDir`
   *  follows the PGlite convention (`:memory:` / `opfs-ahp://…`).
   *  `opts.fresh` is the explicit reset: it drops each persistent DB's
   *  stored data before migrating. */
  boot(plan: BootPlan, opts?: { fresh?: boolean }): Promise<BootResult>;

  /** Serve one backend HTTP request — on `target` (a deployable slug), or
   *  on the plan's first backend. */
  dispatch(req: SerializedRequest, target?: string): Promise<DispatchResult>;

  /** Run one SQL statement against a booted storage (Database console) —
   *  `storage` (a `StorageBootPlan.key`), or the first one.  Engines without
   *  a DB reject with a clear message. */
  query(sql: string, storage?: string): Promise<QueryResult>;

  /** Drop user data and re-apply the schema — of `storage`, or of every
   *  storage. */
  wipe(storage?: string): Promise<WipeResult>;

  /** The emulated message broker's state and journal (topics, queues,
   *  consumer groups, dead-letter queues; what is emulated).  Null before a
   *  boot; absent on an engine without one. */
  inspectBroker?(): Promise<BrokerInspectResult | null>;
  /** Call an infra-worker service from the main thread (the fake identity
   *  provider's `mint`, the Infrastructure panel's reads and edits).  Rejects
   *  before a boot; absent on an engine without the infra worker. */
  infraService?<T = unknown>(service: ResourceService, op: string, params?: unknown): Promise<T>;

  /** Stop one booted deployable while the infrastructure and the other
   *  deployables run on (`docker compose stop <svc>`), and start it again on
   *  the same storage and broker.  Absent on an engine that cannot. */
  stopDeployable?(slug: string): Promise<{ ok: true } | { ok: false; message: string }>;
  startDeployable?(slug: string): Promise<{ ok: true } | { ok: false; message: string }>;

  /** Clear any booted state without tearing the engine down — used
   *  when the edited source changes (new example).  Mirrors
   *  `LoomRuntimeClient.reset`. */
  reset(): Promise<{ ok: true }>;

  /** Discard and recreate the runtime after the browser killed a
   *  backgrounded worker.  Fires `onLost`.  P4 supersedes the
   *  state loss here with snapshot/restore; the operation itself
   *  (a real-Node engine has an equivalent) stays. */
  respawn(): void;

  /** Release whatever the bundler is holding, if this engine has one.
   *
   *  Optional: not every engine bundles in-browser.  The npm engine's
   *  bundler worker caches an esbuild context per build key, each keeping the
   *  entire installed npm VFS alive for fast rebuilds — memory that is well
   *  spent on desktop and actively harmful on a phone just before boot, where
   *  PGlite's real startup needs the headroom and iOS kills the tab rather
   *  than paging. */
  releaseBundler?(): void;

  /** Capture restorable state for tab-suspension persistence.
   *  P1 stub returns null (nothing to restore yet). */
  snapshot(): Promise<EngineSnapshot | null>;

  /** Rehydrate from a prior `snapshot`.  Resolves false when the
   *  snapshot is incompatible so the caller falls back to a cold
   *  boot.  P1 stub returns false. */
  restore(snap: EngineSnapshot): Promise<boolean>;

  /** Tear down workers/handles.  The engine is unusable afterwards. */
  dispose(): void;
}

export type RuntimeEngineFactory = (
  opts?: RuntimeEngineOptions,
) => RuntimeEngine;

/** Frontend assets the preview renders.  Not part of the engine
 *  interface — `Preview.tsx` pulls these off a `PreparedBuild.frontends` bundle
 *  and feeds them to `makePreviewHtml`. */
export interface PreviewMaterial {
  js: string;
  css?: string;
  versions?: Record<string, string>;
  /** C2: when the bundle externalised a prebuilt design-pack vendor,
   *  the iframe importmap (bare spec → origin-absolute url) and the
   *  optional vendor.css url.  Absent → self-contained bundle. */
  vendorImportmap?: Record<string, string>;
  vendorCssUrl?: string;
}
