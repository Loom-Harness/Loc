/// <reference lib="webworker" />
import { SOURCE_MAP_PATH } from "../../../src/util/source-map-path.js";
import { EmptyFileSystem, URI } from "langium";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Model } from "../../../src/language/generated/ast.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { allContexts } from "../../../src/ir/types/loom-ir.js";
import type { EnrichedLoomModel, LoomModel } from "../../../src/ir/types/loom-ir.js";
// The api's operation set as IR DATA — the single derivation all five backend
// route builders render from (`src/ir/util/api-surface.ts`).  Reading it here
// is what lets the playground's API view describe the generated backend's HTTP
// surface without parsing generated source or booting anything, and keeps the
// view correct for a .NET / Java / Phoenix / Python deployable too.
import { routedContextOperations } from "../../../src/ir/plan/repo-polymorphic.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
// `system/index` (multi-backend system generation) is NOT imported statically:
// it pulls the generation registry → every backend generator (.NET / Java /
// Phoenix / Python).  The "system" mode loads it via a dynamic `import()` so
// those generators land in a SEPARATE chunk, out of the main worker bundle.
// `web-bundle-boundary.test.ts` pins this.
import { captureSnapshots } from "../../../src/system/loomsnap.js";
// The evolution-diff core (migration + wire-contract delta) lives in its own
// pure, headless-testable module — the worker just serialises it over
// postMessage.  It pulls the schema-migration deriver / SQL renderer / wire-
// spec differ (all browser-safe siblings of `system/index`, so the bundle-
// boundary test stays green).
import { migrationPlan, recordMigration, runEvolution } from "./evolution.js";
// The committed migration chain — pure format + rules, no generator, so a
// static import keeps the bundle boundary.
import { signInPlan } from "../../../src/api/sign-in.js";
import type { SignInPlan } from "../../../src/util/sign-in-plan.js";
import { diagMessage } from "../../../src/diagnostics/messages.js";
import {
  type MigrationChain,
  MigrationChainError,
  MigrationDriftError,
  parseChain,
} from "../../../src/system/migration-chain.js";
import { pendingMigrations } from "../../../src/system/migration-diff.js";
import { readChainFiles } from "./chain-files.js";
// The playground's legacy single-context build targets the default Hono
// backend and supplies that package's pins to the shared emitter.
import { fnv1a32 } from "../util/hash.js";
import { MemoryVfs } from "../vfs/memory-vfs.js";
import { currentProject, type LoadedProject } from "./loaded-project.js";
import { retainOnlyDocuments } from "./project-loader.js";
import { seedBuiltinPacks } from "./template-bundled.js";
import { setWorkerVfs } from "./worker-vfs.js";
import type {
  ApiOperationView,
  ApiSurfaceView,
  BuildDiagnostic,
  BuildRpcRequest,
  BuildRpcResponse,
  ChannelView,
  GenerateResult,
  LoomSourceMap,
  SnapshotResult,
  VirtualFile,
} from "./protocol.js";

/** The one artifact the always-on recorder adds to the emission.  Stripped
 *  back out unless the caller passed `sourcemap: true` — see
 *  `systemOptions`. */
const SOURCEMAP_ARTIFACT = SOURCE_MAP_PATH;

declare const self: DedicatedWorkerGlobalScope;

// Worker-local VFS: seeded with the bundled built-in design packs at
// startup so the generator's `loadPack` calls hit the in-memory store
// rather than a no-longer-existent fs/glob seam.  Phase 2 will extend
// the build worker's RPC with `vfs.write/delete/list` so user-supplied
// packs and workspace files can stream in from the main thread.
const workerVfs = new MemoryVfs();
seedBuiltinPacks(workerVfs);
setWorkerVfs(workerVfs);

const DOC_URI = URI.parse("inmemory:///main.ddd");
/** The services of the inline-text path, made at its first call: a workspace
 *  generate reads `currentProject`, which has its own. */
let inlineServices: ReturnType<typeof createDddServices> | undefined;

async function parse(
  text: string,
): Promise<{ model?: Model; diagnostics: BuildDiagnostic[]; sourceTexts: Map<string, string> }> {
  inlineServices ??= createDddServices(EmptyFileSystem);
  const { shared } = inlineServices;
  const documents = shared.workspace.LangiumDocuments;
  const existing = documents.all.find((d) => d.uri.toString() === DOC_URI.toString());
  if (existing) documents.deleteDocument(existing.uri);
  const doc = documents.createDocument(DOC_URI, text);
  retainOnlyDocuments(shared, [doc]);
  await shared.workspace.DocumentBuilder.build([doc], { validation: true });
  const diagnostics = collectDiagnostics([doc]);
  // Keyed the same way the CLI keys it (`doc.uri.path`) — this is what
  // `GenerateSystemOptions.sourceTexts` matches an `OriginRef`'s
  // `SourceRef.path` against to render Source Map v3 `sourcesContent`.
  // Cheap to always compute; only consumed when a caller opts into
  // `sourcemap: true`.
  const sourceTexts = new Map([[doc.uri.path, text]]);
  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  if (errorCount > 0) return { diagnostics, sourceTexts };
  return { model: doc.parseResult?.value as Model, diagnostics, sourceTexts };
}

/** Project-loader path — used when generate is called with an
 *  `entryPath` instead of inline text.  Walks transitive `import`s
 *  through the worker's VFS and returns the loaded project, lowered as
 *  one model; `currentProject` keeps it for the next request that reads
 *  the same files. */
async function parseProject(
  entryPath: string,
): Promise<{
  project?: LoadedProject;
  diagnostics: BuildDiagnostic[];
  sourceTexts: Map<string, string>;
}> {
  try {
    const project = await currentProject(entryPath, workerVfs);
    const { all } = project;
    const diagnostics = collectDiagnostics(all);
    // Every reachable document, keyed by `doc.uri.path` — the multi-file
    // sibling of `parse()`'s single-entry map (mirrors the CLI's
    // `parseProject` in `src/cli/main.ts`).
    const sourceTexts = new Map<string, string>();
    for (const doc of all) sourceTexts.set(doc.uri.path, doc.textDocument.getText());
    if (diagnostics.some((d) => d.severity === "error")) {
      return { diagnostics, sourceTexts };
    }
    // Compose the whole import graph as one project (top-level subdomains
    // fold into the lone system) — see implicit-system-composition.md.
    project.lowered();
    return { project, diagnostics, sourceTexts };
  } catch (err) {
    return {
      diagnostics: [
        {
          severity: "error",
          message: err instanceof Error ? err.message : String(err),
          source: "loom-project",
        },
      ],
      sourceTexts: new Map(),
    };
  }
}

function collectDiagnostics(docs: readonly { uri: { toString(): string }; diagnostics?: { severity?: number; message: string | { value: string }; range?: { start: { line: number; character: number } }; source?: string; code?: string | number }[] }[]): BuildDiagnostic[] {
  const out: BuildDiagnostic[] = [];
  for (const doc of docs) {
    for (const d of doc.diagnostics ?? []) {
      out.push({
        severity: d.severity === 1 ? "error" : "warning",
        message: typeof d.message === "string" ? d.message : d.message.value,
        line: d.range ? d.range.start.line + 1 : undefined,
        column: d.range ? d.range.start.character + 1 : undefined,
        source: typeof d.source === "string" ? d.source : "loom",
        // The `loom.*` code rides along so mobile's Problems rows (fed from
        // generate, not an LSP) get the same chip / docs link as desktop.
        code: typeof d.code === "string" ? d.code : undefined,
      });
    }
  }
  return out;
}

function filesFromMap(map: Map<string, string>): VirtualFile[] {
  const out: VirtualFile[] = [];
  for (const [path, content] of map) {
    out.push({
      path,
      content,
      size: content.length,
      // FNV-1a, the playground's existing non-cryptographic hash: the diff
      // only has to answer "did these bytes change", for ~100 files on every
      // keystroke-driven regenerate — which rules out `crypto.subtle` (async,
      // so the whole response would have to await it).
      hash: fnv1a32(content),
    });
  }
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

async function handleGenerateFromText(
  text: string,
  sourcemap?: boolean,
): Promise<GenerateResult> {
  const parsed = await parse(text);
  if (!parsed.model) return { ok: false, diagnostics: parsed.diagnostics };
  return generateFromAst({
    model: parsed.model,
    diagnostics: parsed.diagnostics,
    sourcemap,
    sourceTexts: parsed.sourceTexts,
  });
}

async function handleGenerateFromPath(
  entryPath: string,
  sourcemap?: boolean,
): Promise<GenerateResult> {
  const parsed = await parseProject(entryPath);
  if (!parsed.project) return { ok: false, diagnostics: parsed.diagnostics };
  // The chain beside the entry, read the way `ddd generate system` reads
  // `migrations/`: rendered whole.  A model that moved past its head still
  // generates — the recorded chain is rendered and the unrecorded change is a
  // warning, because the playground gates its database on it instead.  No
  // chain files ⇒ each chain's initial migration, derived from the model.
  const chainFiles = readChainFiles(workerVfs, entryPath);
  let migrationChain: MigrationChain | undefined;
  if (chainFiles) {
    try {
      migrationChain = parseChain(chainFiles);
    } catch (err) {
      if (!(err instanceof MigrationChainError)) throw err;
      return { ok: false, diagnostics: [...parsed.diagnostics, migrationRefusal(err)] };
    }
  }
  return generateFromProject({
    project: parsed.project,
    diagnostics: parsed.diagnostics,
    sourcemap,
    sourceTexts: parsed.sourceTexts,
    migrationChain,
  });
}

/** A migration chain that does not read, as the error the Problems pane
 *  shows. */
function migrationRefusal(err: MigrationChainError): BuildDiagnostic {
  return {
    severity: "error",
    code: "loom.migration-chain-invalid",
    message: diagMessage("loom.migration-chain-invalid", { detail: err.message }),
    source: "loom-migrations",
  };
}

/** The model's schema changes the chain does not record, as a warning: the
 *  generate renders the recorded chain, and Boot leaves the database as it is
 *  until the change is recorded.  `null` when the chain records the model. */
function unrecordedWarning(loom: EnrichedLoomModel, chain: MigrationChain): BuildDiagnostic | null {
  // Whether a drop is allowed was settled when it was recorded; this only
  // asks whether anything is left to record (as `generate system` does).
  const drifted = pendingMigrations(loom, chain, { allowDestructive: true })
    .filter((d) => d.steps.length > 0)
    .map((d) => `${d.chain} ${d.module}`);
  if (drifted.length === 0) return null;
  return {
    severity: "warning",
    message: `${new MigrationDriftError(drifted).message} In the playground: Record migration… beside Boot (or the Migrations tab). Until then the generated migrations stop at the recorded chain and Boot leaves the database as it is.`,
    source: "loom-migrations",
  };
}

/** Single-document generation path.  Keeps the legacy single-file
 *  shape — `generateSystems(model)` does its own lower+enrich
 *  internally, matching pre-multi-file behaviour exactly.
 *
 *  `sourcemap`/`sourceTexts` are opt-in (both undefined by default) —
 *  threading them into `generateSystems`'s `GenerateSystemOptions` is a
 *  no-op unless a caller explicitly requests `sourcemap: true`, so the
 *  default "generated code" view / download output is unaffected. */
async function generateFromAst(input: {
  model: Model;
  diagnostics: BuildDiagnostic[];
  sourcemap?: boolean;
  sourceTexts?: Map<string, string>;
}): Promise<GenerateResult> {
  let loom: EnrichedLoomModel;
  try {
    loom = enrichLoomModel(lowerModel(input.model));
  } catch (err) {
    return loweringError(input.diagnostics, err);
  }
  const irDiags = irBuildDiagnostics(validateLoomModel(loom));
  if (hasError(irDiags)) return { ok: false, diagnostics: [...input.diagnostics, ...irDiags] };

  if (loom.systems.length > 0) {
    // Code-split: keep the backend generators out of the main bundle (see the
    // import-header note + the dynamic-import seam for future server-side gen).
    const { generateSystems, withHatchStubs } = await import("../../../src/system/index.js");
    return wrapGenerate("system", input.diagnostics, irDiags, () =>
      systemEmission(
        withHatchStubs(generateSystems(input.model, systemOptions(input))),
        loom,
        input.sourcemap === true,
      ),
    );
  }
  return emptyResult(input.diagnostics, irDiags);
}

/** `GenerateSystemOptions` for a worker generate.
 *
 *  `sourcemap` is now unconditionally ON: the correspondence view
 *  (M-T8.20 slice 3) needs the construct→file map on EVERY generate, not
 *  only on the `--sourcemap` pass that feeds the boot bundle.  Recording
 *  it costs one extra `Map` of regions and — crucially — adds exactly ONE
 *  file to the emission (`debug/sourcemap.json`), which `systemEmission`
 *  strips back out unless the caller asked for it.
 *
 *  `sourceTexts` stays gated on the caller's flag, and that gate is what
 *  makes the strip sufficient: without it `src/system/index.ts` skips the
 *  Source Map v3 / JSR-45 sidecar loops entirely, so no `.ts.map` is
 *  emitted and no `.ts` gains a trailing `sourceMappingURL` directive.
 *  Every other emitted byte is identical with the recorder on or off. */
function systemOptions(input: {
  sourcemap?: boolean;
  sourceTexts?: Map<string, string>;
  migrationChain?: MigrationChain;
}): {
  sourcemap: true;
  sourceTexts?: ReadonlyMap<string, string>;
  inlineSources: true;
  migrationChain?: MigrationChain;
  unrecordedChanges: "render-chain";
} {
  return {
    sourcemap: true,
    ...(input.migrationChain ? { migrationChain: input.migrationChain } : {}),
    unrecordedChanges: "render-chain",
    sourceTexts: input.sourcemap ? input.sourceTexts : undefined,
    // The playground has no filesystem behind `sources`, so the sidecars must
    // carry the `.ddd` text itself or devtools has nothing to show.  The CLI
    // leaves this off (see GenerateSystemOptions.inlineSources).
    inlineSources: true,
  };
}

/** Split a system emission into the files the caller sees, the parsed
 *  sourcemap it always gets back, and the API surface the API view renders. */
function systemEmission(
  files: Map<string, string>,
  loom: EnrichedLoomModel,
  keepArtifact: boolean,
): EmissionParts {
  const raw = files.get(SOURCEMAP_ARTIFACT);
  if (!keepArtifact) files.delete(SOURCEMAP_ARTIFACT);
  let sourcemap: LoomSourceMap | undefined;
  if (raw !== undefined) {
    try {
      sourcemap = JSON.parse(raw) as LoomSourceMap;
    } catch {
      // A map we can't parse is a map we don't ship — the generate itself
      // is unaffected, and the correspondence view degrades to "no
      // correspondence recorded" rather than throwing on hover.
      sourcemap = undefined;
    }
  }
  const callers = loom.systems[0] && signInPlan(loom.systems[0]);
  return { files, sourcemap, api: deriveApiSurface(loom), ...(callers ? { callers } : {}) };
}

/** Platform-neutral operation + channel inventory for the API view.
 *  Reads the written routes, so it describes what a generated backend serves
 *  whichever platform emitted it. */
function deriveApiSurface(loom: EnrichedLoomModel): ApiSurfaceView {
  const operations: ApiOperationView[] = [];
  const channels: ChannelView[] = [];
  const routes = loom.systems.flatMap((s) => s.apis.flatMap((a) => a.routes));
  for (const ctx of allContexts(loom)) {
    for (const op of routedContextOperations(routes, ctx)) {
      operations.push({
        context: ctx.name,
        aggregate: op.aggregate,
        method: op.method.toUpperCase(),
        path: op.path,
        id: op.id,
        kind: op.kind,
      });
    }
    for (const ch of ctx.channels ?? []) {
      channels.push({
        context: ctx.name,
        name: ch.name,
        carries: [...ch.carries],
        delivery: ch.delivery,
        retention: ch.retention,
        ...(ch.key ? { key: ch.key } : {}),
      });
    }
  }
  return { operations, channels };
}

/** Multi-file generation path.  The project is already loaded by
 *  `parseProject`; we only need its enriched model + the system-mode
 *  generator. */
async function generateFromProject(input: {
  project: LoadedProject;
  diagnostics: BuildDiagnostic[];
  sourcemap?: boolean;
  sourceTexts?: Map<string, string>;
  migrationChain?: MigrationChain;
}): Promise<GenerateResult> {
  let loom: EnrichedLoomModel;
  try {
    loom = input.project.enriched();
  } catch (err) {
    return loweringError(input.diagnostics, err);
  }
  const irDiags = irBuildDiagnostics(input.project.irDiagnostics());
  if (hasError(irDiags)) return { ok: false, diagnostics: [...input.diagnostics, ...irDiags] };
  const unrecorded = input.migrationChain ? unrecordedWarning(loom, input.migrationChain) : null;
  if (unrecorded) irDiags.push(unrecorded);

  if (loom.systems.length > 0) {
    const { generateSystemsFromLoom, withHatchStubs } = await import(
      "../../../src/system/index.js"
    );
    return wrapGenerate("system", input.diagnostics, irDiags, () =>
      systemEmission(
        withHatchStubs(generateSystemsFromLoom(loom, systemOptions(input))),
        loom,
        input.sourcemap === true,
      ),
    );
  }
  // Multi-file project with only loose contexts (no `system` block)
  // isn't a thing the CLI's `generate system` supports either — it's
  // exclusively a single-file legacy mode.  Fall through to the
  // empty result so the user gets the same diagnostic they'd see in
  // the CLI.
  return emptyResult(input.diagnostics, irDiags);
}

function loweringError(prior: BuildDiagnostic[], err: unknown): GenerateResult {
  return {
    ok: false,
    diagnostics: [
      ...prior,
      {
        severity: "error",
        message: `Lowering failed: ${err instanceof Error ? err.message : String(err)}`,
        source: "loom-ir",
      },
    ],
  };
}

function irBuildDiagnostics(found: ReturnType<typeof validateLoomModel>): BuildDiagnostic[] {
  return found.map((d) => ({
    severity: d.severity === "error" ? ("error" as const) : ("warning" as const),
    message: d.message,
    source: typeof d.source === "string" ? d.source : "loom-ir",
    code: typeof d.code === "string" ? d.code : undefined,
  }));
}

function hasError(diags: BuildDiagnostic[]): boolean {
  return diags.some((d) => d.severity === "error");
}

/** What one generate produced: the file map plus the two derived views the
 *  playground reads back beside it (never as files — see
 *  `GenerateOk.sourcemap`). */
interface EmissionParts {
  files: Map<string, string>;
  sourcemap?: LoomSourceMap;
  api?: ApiSurfaceView;
  callers?: SignInPlan;
}

function wrapGenerate(
  mode: "system",
  parseDiags: BuildDiagnostic[],
  irDiags: BuildDiagnostic[],
  emit: () => EmissionParts,
): GenerateResult {
  try {
    const parts = emit();
    return {
      ok: true,
      mode,
      files: filesFromMap(parts.files),
      diagnostics: [...parseDiags, ...irDiags],
      ...(parts.sourcemap ? { sourcemap: parts.sourcemap } : {}),
      ...(parts.api ? { api: parts.api } : {}),
      ...(parts.callers ? { callers: parts.callers } : {}),
    };
  } catch (err) {
    if (err instanceof MigrationChainError) {
      return { ok: false, diagnostics: [...parseDiags, ...irDiags, migrationRefusal(err)] };
    }
    return {
      ok: false,
      diagnostics: [
        ...parseDiags,
        ...irDiags,
        {
          severity: "error",
          message: `generateSystems failed: ${err instanceof Error ? err.message : String(err)}`,
          source: "loom-gen",
        },
      ],
    };
  }
}

function emptyResult(parseDiags: BuildDiagnostic[], irDiags: BuildDiagnostic[]): GenerateResult {
  return {
    ok: true,
    mode: "none",
    files: [],
    diagnostics: [
      ...parseDiags,
      ...irDiags,
      {
        severity: "warning",
        message:
          "Source declares no deployable — nothing to generate.  Add a `system` with a " +
          "backend `deployable { platform: …, contexts: […], resources: […] }`.",
        source: "loom-gen",
      },
    ],
  };
}

/** Provenance-snapshot capture — the playground's equivalent of the CLI
 *  `ddd snapshot` prebuild step.  Returns the immutable timestamped+GUID
 *  snapshot files; empty `files` when no written `provenanced` field. */
async function handleSnapshotFromText(text: string): Promise<SnapshotResult> {
  const parsed = await parse(text);
  if (!parsed.model) return { ok: false, diagnostics: parsed.diagnostics };
  return snapshotFromLoom(lowerModel(parsed.model), parsed.diagnostics);
}

async function handleSnapshotFromPath(entryPath: string): Promise<SnapshotResult> {
  const parsed = await parseProject(entryPath);
  if (!parsed.project) return { ok: false, diagnostics: parsed.diagnostics };
  return snapshotFromLoom(parsed.project.lowered(), parsed.diagnostics);
}

function snapshotFromLoom(
  rawLoom: LoomModel,
  parseDiags: BuildDiagnostic[],
): SnapshotResult {
  let loom: LoomModel;
  try {
    loom = enrichLoomModel(rawLoom);
  } catch (err) {
    return {
      ok: false,
      diagnostics: [
        ...parseDiags,
        {
          severity: "error",
          message: `Lowering failed: ${err instanceof Error ? err.message : String(err)}`,
          source: "loom-ir",
        },
      ],
    };
  }
  return {
    ok: true,
    files: filesFromMap(captureSnapshots(loom)),
    diagnostics: parseDiags,
  };
}


/** Disambiguate `generate` / `snapshot` callers' two input forms.
 *  Exactly one of `text` or `entryPath` must be set.  Returning the
 *  shape lets the worker dispatch to the multi-file project loader
 *  (entryPath) or the legacy single-doc parse (text) without an
 *  intermediate "read entry to a string and forget the path" step,
 *  which would have prevented import-walking. */
function classifySource(
  params: { text?: string; entryPath?: string },
): { kind: "text"; text: string } | { kind: "path"; entryPath: string } {
  const hasText = typeof params.text === "string";
  const hasPath = typeof params.entryPath === "string";
  if (hasText && hasPath) {
    throw new Error("build.generate: pass either `text` or `entryPath`, not both.");
  }
  if (hasText) return { kind: "text", text: params.text! };
  if (hasPath) return { kind: "path", entryPath: params.entryPath! };
  throw new Error("build.generate: missing `text` or `entryPath`.");
}

self.onmessage = async (ev: MessageEvent<BuildRpcRequest>) => {
  const req = ev.data;
  const response: BuildRpcResponse = { id: req.id };
  try {
    switch (req.method) {
      case "generate": {
        const src = classifySource(req.params);
        response.result =
          src.kind === "text"
            ? await handleGenerateFromText(src.text, req.params.sourcemap)
            : await handleGenerateFromPath(src.entryPath, req.params.sourcemap);
        break;
      }
      case "snapshot": {
        const src = classifySource(req.params);
        response.result =
          src.kind === "text"
            ? await handleSnapshotFromText(src.text)
            : await handleSnapshotFromPath(src.entryPath);
        break;
      }
      case "evolution": {
        response.result = await runEvolution(req.params);
        break;
      }
      case "migrate.record": {
        response.result = await recordMigration(req.params);
        break;
      }
      case "migrate.plan": {
        response.result = await migrationPlan(req.params);
        break;
      }
      case "vfs.write": {
        // Hydrate batches the listener fan-out into a single
        // notification, which is the right shape for a multi-file
        // workspace push (e.g. dropping a custom pack folder in
        // Phase 4).  Single-file writes go through the same path —
        // hydrate's notification batch is a no-op when there's only
        // one path.  Entries are tagged (`VfsEntry`) — mixed file
        // and directory entries land in the same call so an empty
        // folder created on the main thread surfaces in the
        // worker's VFS on respawn.
        workerVfs.hydrate(req.params.entries);
        response.result = {
          ok: true,
          paths: req.params.entries.map((e) => e.path).sort(),
        };
        break;
      }
      case "vfs.delete": {
        const removed: string[] = [];
        for (const path of req.params.paths) {
          if (workerVfs.exists(path)) {
            workerVfs.delete(path);
            removed.push(path);
          }
        }
        removed.sort();
        response.result = { ok: true, paths: removed };
        break;
      }
      default:
        response.error = {
          message: `Unknown method: ${(req as { method: string }).method}`,
        };
    }
  } catch (err) {
    response.error = {
      message: err instanceof Error ? err.message : String(err),
    };
  }
  self.postMessage(response);
};
