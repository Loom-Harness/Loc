import { claimPathFor } from "../generator/_auth/claim-types.js";
import {
  brokerUrl,
  devPassword,
  kafkaJaasConfig,
  RABBIT_DEFINITIONS_MOUNT,
  renderRabbitDefinitions,
} from "../generator/_channels/auth.js";
import {
  brokerChannelBindings,
  channelTransportStorageNames,
} from "../generator/_channels/bindings.js";
import { withSourceOverrides } from "../generator/_i18n/source-text.js";
import {
  collectorEndpoint,
  OTEL_ENDPOINT_ENV,
  OTEL_SERVICE_NAME_ENV,
  TRACE_COLLECTOR,
} from "../generator/_obs/tracing.js";
import { spellLocals } from "../generator/_symbols/ts-locals.js";
import { SourceMapRecorder } from "../generator/_trace/sourcemap.js";
import { E2E_FIXTURES_TS } from "../generator/react/emit-templates.js";
import { buildFrontendContract, type FrontendContract } from "../ir/contract/frontend-contract.js";
import { enrichLoomModel } from "../ir/enrich/enrichments.js";
import { lowerModel } from "../ir/lower/lower.js";
import { cacheStoragesOf } from "../ir/plan/cache.js";
import { mountedSurfaceView } from "../ir/plan/derived-surface.js";
import { chainKey, migrationChains } from "../ir/plan/migration-chains.js";
import { adapterSettings, portBinding } from "../ir/plan/ports.js";
import type {
  ApiIR,
  DeclaredSystemIR,
  DeployableIR,
  EnrichedBoundedContextIR,
  EnrichedDeclaredSystemIR,
  EnrichedLoomModel,
  EnrichedSubdomainIR,
  EnrichedSystemIR,
  FieldIR,
  Platform,
  StorageIR,
  SystemIR,
  TypeIR,
} from "../ir/types/loom-ir.js";
import { sourceLocaleOf } from "../ir/types/loom-ir.js";
import type { MigrationsIR } from "../ir/types/migrations-ir.js";
import { apiResourceBindings } from "../ir/util/api-resource-binding.js";
import { columnNamingOf, withColumnNaming } from "../ir/util/column-name.js";
import { databasesOf, systemDatabases } from "../ir/util/databases.js";
import {
  bundlesDevKeycloak,
  DEMO_OTHER_TENANT_ID,
  DEMO_OTHER_USER,
  DEMO_TENANT_DATASET,
  DEMO_TENANT_ID,
  demoRoleEmail,
  demoRoleUser,
  demoTenantClaim,
  hasOnlyLiveBackends,
} from "../ir/util/demo-tenant.js";
import { frozenContractOperations } from "../ir/util/derived-operations.js";
import { gatewaysOf } from "../ir/util/gateway.js";
import { catalogueRoleNames } from "../ir/util/role-names.js";
import { deployableView, tenancyViews } from "../ir/util/tenancy-view.js";
import { assertLoomModelVerifies } from "../ir/verify/verify-ir.js";
import type { Model } from "../language/generated/ast.js";
import { descriptorFor, factsFor } from "../platform/metadata.js";
import { platformFor } from "../platform/registry.js";
import { hasAdapters, resolveStyle } from "../platform/resolve-adapters.js";
import { frameworkFacts } from "../platform/target-facts.js";
import { AUTH_BASE_PATH } from "../util/api-base.js";
import { AUDIENCE_CLAIM, DECLARED_AUDIENCE_MAPPER } from "../util/auth-providers.js";
import { type EmissionSink, emissionSink } from "../util/emission-sink.js";
import { type HatchFile, splitHatches } from "../util/hatch.js";
import { inLanguageOf, kebabFile } from "../util/naming.js";
import {
  resourceEnvEndpointVar,
  resourceEnvUrlVar,
  resourceSidecarUrl,
  S3_DEV_SIDECAR,
  s3SidecarEndpoint,
} from "../util/resource-env.js";
import { RETURN_ORIGINS_ENV } from "../util/return-to.js";
import { DEV_SCRAPE_TOKEN, RUNTIME_ENV } from "../util/runtime-wire-names.js";
import { SECURE_TRANSPORT_ENV } from "../util/security-headers.js";
import { serviceSlug } from "../util/service-slug.js";
import { SOURCE_MAP_PATH } from "../util/source-map-path.js";
import { projectPackageName } from "../util/system-namespace.js";
import { UndeclaredNameError } from "../util/undeclared-name.js";
import { ARTIFACT_PATHS, messageCatalogPath, openApiPath } from "./artifact-paths.js";
import { renderAsyncApi } from "./asyncapi.js";
import { renderSystemBriefs } from "./briefs.js";
import { migrationsForDeployable, refuseUnorderedChains } from "./chain-order.js";
import {
  contextForEmission,
  systemForEmission,
  systemForSchema,
  viewForEmission,
} from "./deployable-view.js";
import { type DevIdpTokenSource, type DevIdpUser, renderE2EFile } from "./e2e-render.js";
import { signInFrontDoors } from "./front-doors.js";
import { healthPath, renderGatewayProject } from "./gateway.js";
import { type GiveUpReport, unrenderedIn } from "./give-up-report.js";
import { renderHelmChart } from "./helm.js";
import { renderMessageCatalog, withRuleTranslations } from "./i18n-catalog.js";
import { renderKubernetesManifests } from "./kubernetes.js";
import { renderVsCodeLaunchJson } from "./launch-config.js";
import { renderC4Model } from "./likec4.js";
import {
  renderDeploymentDiagram,
  renderDomainDiagram,
  renderErDiagram,
  renderSequenceDiagram,
  renderWorkflowDiagram,
} from "./mermaid.js";
import {
  chainMigrations,
  type MigrationChain,
  MigrationDriftError,
  unrecordedMigrations,
} from "./migration-chain.js";
import { migrationIntents, pendingMigrations, removedContextHosts } from "./migration-diff.js";
import { buildMigrations, deltaPending, type MigrationWarning } from "./migrations-builder.js";
import { renderSystemOpenApi } from "./openapi.js";
import { renderSystemReadme, SYSTEM_README_PATH } from "./readme.js";
import { renderDataSourcesMd } from "./resources.js";
import { renderSmap } from "./smap.js";
import { memorySnapshotStore } from "./snapshot.js";
import { renderSourceMap } from "./sourcemap.js";
import { renderSourceMapV3 } from "./sourcemap-v3.js";
import { renderTablesMd } from "./tables.js";
import { renderTraceabilityArtifacts } from "./traceability.js";
import { renderUIE2EFile } from "./ui-e2e-render.js";

// ---------------------------------------------------------------------------
// System-mode generation.
//
// A `.ddd` source can declare one or more `system` blocks; each system
// owns a deployment plan: modules grouping bounded contexts, plus
// deployable artefacts that pick a platform and a subset of modules.
//
// The output for a system is a directory tree:
//
//     <outdir>/
//        <deployable-1>/                # full project per deployable
//        <deployable-2>/
//        docker-compose.yml             # wires deployables + a postgres
//
// Each deployable's project is produced by the existing TS or .NET
// pipeline against just its module subset, but everything is colocated
// for a single `docker compose up` workflow.
// ---------------------------------------------------------------------------

export interface SystemEmission {
  /** path → file content, relative to the system output directory. */
  files: Map<string, string>;
  /** The escape-hatch files (`src/util/hatch.ts`), path → owner and stub,
   *  relative to the system output directory.  Disjoint from `files`: a hatch file is the
   *  user's, so a writer creates it only when it is missing and never
   *  overwrites it.  A caller that wants a complete, buildable tree in one
   *  step (the in-memory test harnesses, the playground) writes both. */
  hatches: Map<string, HatchFile>;
  /** Every construct a frontend walker declined to render, lifted out of the
   *  emitted text, and every page that got no file (see `give-up-report.ts`).  The walkers already name a
   *  `loom.*` code in a comment beside each one; this is where that becomes a
   *  reportable diagnostic instead of a note in a file nobody reads. */
  giveUps: GiveUpReport[];
  /** Non-fatal diagnostics raised while deriving the migrations (phase ⑨) —
   *  today only `loom.migration-rename-inferred`, which announces the
   *  drop+add → RENAME inference the builder makes on purpose and used to make
   *  in silence (F-3).  Same lifting story as `giveUps` above: the fact is
   *  known deep inside a pure pass with no console, so it rides out on the
   *  emission and `src/cli/commands/generate.ts` prints it. */
  migrationWarnings: MigrationWarning[];
  /** The migration generations each backend deployable applies (the chains
   *  it hosts), keyed by deployable name: what its migration files render
   *  from.  The skeleton renders its schema from the same generations. */
  deployableMigrations: ReadonlyMap<string, readonly MigrationsIR[]>;
}

export interface GenerateSystemOptions {
  emitTrace?: boolean;
  /** For tests alone, and no CLI flag: a node app keeps every declaration of the
   *  helper modules it ships, read or not, so a script may import one directly. */
  wholeHelpers?: boolean;
  /** Run the IR verifier (`verifyLoomModel`) over the enriched model before any
   *  emission and throw on a violation.  Off by default: a violation is a bug in
   *  lowering/enrichment, never in the `.ddd`, so the check is a self-test of the
   *  compiler (the CLI `--verify-ir` flag), not part of normal generation. */
  verifyIr?: boolean;
  /** When true, additionally emit a Helm chart (`helm/`) and the raw
   *  manifests it renders to (`k8s/`) ALONGSIDE the always-present
   *  `docker-compose.yml`.  Opt-in (the CLI `--k8s` flag); off keeps the
   *  output the inner-loop compose stack only.  See docs/kubernetes.md. */
  emitKubernetes?: boolean;
  /** The committed migration chain (`migrations/` beside the `.ddd`, read
   *  by the caller).  Every backend renders its migration files from the
   *  whole chain, and a model that has changed since the chain's head is
   *  refused with a `MigrationDriftError`.  Omitted when the source has no
   *  chain yet: every chain then gets one initial migration derived
   *  from the model, with nothing to drift from.  See docs/migrations.md. */
  migrationChain?: MigrationChain;
  /** What a model that has moved past `migrationChain`'s head does.
   *  `"refuse"` (the default, and the CLI's behaviour) throws a
   *  `MigrationDriftError`.  `"render-chain"` renders the recorded chain as
   *  it stands, so the migration files lack the unrecorded change: the
   *  playground uses it because it gates its database on the unrecorded
   *  change instead of refusing to generate. */
  unrecordedChanges?: "refuse" | "render-chain";
  /** `--sourcemap` switch — when true, additionally emit
   *  `debug/sourcemap.json` mapping generated file regions back to the
   *  `.ddd` spans (or macro-call sites) that produced them.  Off by
   *  default so byte-identical output is preserved for every existing
   *  fixture/gate.  See https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/source-map-debug-kickoff.md. */
  sourcemap?: boolean;
  /** `.ddd` source text for every path an `OriginRef` can resolve to
   *  (`SourceRef.path` — a Langium `URI.path`), keyed the same way.  Feeds
   *  Source Map v3 sidecar emission (`<file>.ts.map` + a trailing
   *  `sourceMappingURL` directive) for every recorded `.ts`/`.tsx` output —
   *  the node/Hono backend's domain code, plus (M8) the React and Angular
   *  frontends' `.tsx` / `.component.ts` pages — the only files a JS/TS
   *  debugger can step through today.  Also feeds JSR-45 `.java.smap`
   * sidecar emission (`src/system/smap.ts`) for every
   *  recorded `.java` output, sharing this same gate.  `src/system/` stays
   *  browser-safe (no `fs`), so the CLI/playground supply the text; a
   *  mapped file with no entry here is skipped (no sidecar), never guessed.
   *  No effect unless `sourcemap` is also true.  See
   *  https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/source-map-and-debugging.md §8. */
  sourceTexts?: ReadonlyMap<string, string>;
  /** Inline each `.ddd`'s FULL text into every Source Map v3 sidecar as
   *  `sourcesContent`.  OFF by default: one sidecar per generated file, each
   *  carrying a complete copy of its originating source, is quadratic — 112
   *  sidecars totalling 763 KB on the ERP example, against a 201 KB
   *  consolidated `debug/sourcemap.json` that covers MORE files.  A debugger
   *  resolves the absolute path in `sources` off disk, so those copies buy
   *  nothing wherever the `.ddd` is actually there (the CLI).
   *
   *  The browser playground is the caller that DOES need them — its VFS has no
   *  filesystem for a devtools pane to read the `.ddd` from — so it passes
   *  `true`.  No effect unless `sourcemap` and `sourceTexts` are both set. */
  inlineSources?: boolean;
  /** Translated locale catalogs from the `ddd i18n` translator tree, keyed by
   *  locale tag (`de`, `pt-BR`).  Each frontend with a translation runtime
   *  emits one `src/locales/<locale>.json` per entry (scoped to that ui's own
   *  keys) and registers it in the generated `src/i18n.ts`, which is what
   *  makes a translated locale reachable at runtime.
   *
   *  `src/system/` stays browser-safe (no `fs`) — the same arrangement
   *  `sourceTexts` uses — so the CLI reads the tree (`loadTranslations` in
   *  `src/cli/i18n/index.ts`, through the SAME `localesDir` resolution every
   *  `ddd i18n` subcommand uses) and the playground supplies its own.  Absent
   *  / empty is the normal case and emits byte-identically to before. */
  translations?: ReadonlyMap<string, Record<string, string>>;
  /** Source-language text overrides from the translator tree's
   *  `locales/<source>/<ns>.json` files, keyed by runtime key.  An override
   *  replaces the text derived from the model in every emitted default and
   *  source catalog (`sourceText`).  Absent / empty emits the derived text. */
  sourceOverrides?: ReadonlyMap<string, string>;
}

/** Generated files plus every hatch stub, as one new map: the complete tree a
 *  fresh project needs, for callers that build it in one step instead of
 *  writing hatches through `ddd scaffold` (the in-memory harnesses, the
 *  playground). */
export function withHatchStubs(emission: SystemEmission): Map<string, string> {
  const tree = new Map(emission.files);
  for (const [path, hatch] of emission.hatches) tree.set(path, hatch.stub);
  return tree;
}

export function generateSystems(model: Model, options: GenerateSystemOptions = {}): SystemEmission {
  // Lowering produces a faithful AST projection; enrichment populates
  // wireShape, the implicit `findAll` find, and react `moduleNames`
  // inheritance.  See src/ir/enrich/enrichments.ts.
  const loom = enrichLoomModel(lowerModel(model));
  return generateSystemsFromLoom(loom, options);
}

/** Multi-file entry point.  Callers that have already lowered + merged
 *  the per-document `LoomModel`s (the project loader path — one model
 *  per `.ddd` document, then `mergeLoomModels` to fold them) feed the
 *  pre-enriched result here so we don't re-lower.  `generateSystems`
 *  above is the single-document shorthand that still does its own
 *  lower + enrich. */
export function generateSystemsFromLoom(
  authored: EnrichedLoomModel,
  options: GenerateSystemOptions = {},
): SystemEmission {
  return inLanguageOf(authored, () => generateSystemsFromLoomIn(authored, options));
}

function generateSystemsFromLoomIn(
  authored: EnrichedLoomModel,
  options: GenerateSystemOptions = {},
): SystemEmission {
  if (options.verifyIr) assertLoomModelVerifies(authored, "generateSystemsFromLoom");
  // What only frozen backends host is composed from its lowered view
  // everywhere (schema, catalogs, docs), not in the backend's tree alone.
  const loom: EnrichedLoomModel = { ...authored, systems: authored.systems.map(systemForSchema) };
  const out = emissionSink("system/index");
  // One recorder for the whole model — systems share one flat output map
  // (same pattern as traceability below), so a single recorder's paths
  // line up with the final written paths across every system.
  const recorder = options.sourcemap ? SourceMapRecorder.create() : undefined;
  // Every system's phase-⑨ advisories, folded into one list on the emission.
  const migrationWarnings: MigrationWarning[] = [];
  const deployableMigrations = new Map<string, readonly MigrationsIR[]>();
  withSourceOverrides(options.sourceOverrides, () => {
    for (const sys of loom.systems) {
      emitSystem(sys, loom, out, {
        emitTrace: options.emitTrace,
        wholeHelpers: options.wholeHelpers,
        emitKubernetes: options.emitKubernetes,
        migrationChain: options.migrationChain,
        unrecordedChanges: options.unrecordedChanges,
        collectMigrationWarnings: migrationWarnings,
        collectDeployableMigrations: deployableMigrations,
        sourcemap: recorder,
        sourceTexts: options.sourceTexts,
        translations: options.translations,
      });
    }
  });
  // The hatch stubs leave the output map here, before any pass that reads or
  // post-processes generated files (traceability, source maps, the README).
  const hatches = splitHatches(out);
  // Traceability artifacts — model-global (requirements may
  // reference code across systems), so emitted once at the output root
  // rather than per system.  No-op when the source declares no
  // requirement / solution / testCase.
  for (const [path, content] of renderTraceabilityArtifacts(loom)) {
    out.set(path, content);
  }
  if (recorder) out.set(SOURCE_MAP_PATH, renderSourceMap(recorder));
  // Source Map v3 sidecars — additive on top of `debug/sourcemap.json`
  // (proposal §8), scoped to every recorded `.ts`/`.tsx` output: the
  // node/Hono backend's domain code, plus (M8) the React `.tsx` pages and
  // Angular `.component.ts` pages that also ride this loop (Vue's `.vue` and
  // Svelte's `.svelte` files are correctly skipped by the extension filter
  // below — see `sourceTexts`' doc comment).  Skipped entirely without
  // `sourceTexts` — never emitted with a guessed `sourcesContent`.
  if (recorder && options.sourceTexts) {
    for (const [path, regions] of recorder.entries()) {
      if (!(path.endsWith(".ts") || path.endsWith(".tsx"))) continue;
      const content = out.get(path);
      if (content === undefined) continue;
      const rendered = renderSourceMapV3(regions, path, options.sourceTexts, {
        inlineSources: options.inlineSources,
      });
      if (!rendered) continue;
      const mapPath = `${path}.map`;
      out.set(mapPath, rendered);
      // Appending AFTER recording is safe — the recorder already captured
      // every region's line numbers against the file's pre-directive
      // content, and this is the file's own only trailing-line addition.
      const basename = mapPath.split("/").pop()!;
      out.replace(path, `${content}//# sourceMappingURL=${basename}\n`);
    }
  }
  // JSR-45 SMAP sidecars — the Java sibling of the
  // v3 loop above, same `recorder && options.sourceTexts` gate.  Unlike v3,
  // the mapped `.java` file's own content is never touched: a compiled
  // class carries the SourceDebugExtension pointer at Gradle build time
  // (the `injectSmap` task the java backend emits behind `--sourcemap`),
  // not a trailing source directive.  See src/system/smap.ts.
  if (recorder && options.sourceTexts) {
    for (const [path, regions] of recorder.entries()) {
      if (!path.endsWith(".java")) continue;
      if (!out.has(path)) continue;
      const rendered = renderSmap(regions, path, options.sourceTexts);
      if (!rendered) continue;
      out.set(`${path}.smap`, rendered);
    }
  }
  // `docs/README.md` — the orientation page for the generated tree.  LAST of
  // everything, because it is DERIVED from the finished output map: which test
  // projects exist, how each deployable's own project boots, which artifacts
  // this model produced (traceability is emitted above, after `emitSystem`, so
  // an earlier call would under-report it).  Regenerated on every run; the
  // project's root `README.md` is the team's own file.
  for (const sys of loom.systems) {
    out.set(
      SYSTEM_README_PATH,
      renderSystemReadme(sys, {
        slugOf: serviceSlug,
        emitted: out,
        dbImage: POSTGRES_IMAGE,
        ...(bundlesKeycloak(sys) ? { devIdp: keycloakConfig(sys) } : {}),
      }),
    );
  }
  // Give-up surfacing (F-019) runs LAST, over the finished map, so a fragment
  // written by any emitter above — README included — is in scope.
  return {
    files: out,
    hatches,
    giveUps: unrenderedIn(loom, out),
    migrationWarnings,
    deployableMigrations,
  };
}

function emitSystem(
  sys: EnrichedDeclaredSystemIR,
  loom: EnrichedLoomModel,
  out: EmissionSink,
  options: {
    emitTrace?: boolean;
    wholeHelpers?: boolean;
    emitKubernetes?: boolean;
    migrationChain?: MigrationChain;
    unrecordedChanges?: "refuse" | "render-chain";
    /** Sink for the derivation's non-fatal diagnostics, folded into
     *  `SystemEmission.migrationWarnings`. */
    collectMigrationWarnings?: MigrationWarning[];
    /** Sink for each deployable's migration generations, folded into
     *  `SystemEmission.deployableMigrations`. */
    collectDeployableMigrations?: Map<string, readonly MigrationsIR[]>;
    sourcemap?: SourceMapRecorder;
    sourceTexts?: ReadonlyMap<string, string>;
    translations?: ReadonlyMap<string, Record<string, string>>;
  },
): void {
  // Pre-compute a module-name → contexts lookup so a deployable can
  // collect its slice quickly.
  const modulesByName = new Map<string, EnrichedSubdomainIR>();
  for (const m of sys.subdomains) modulesByName.set(m.name, m);

  const migrations = systemMigrations(sys, loom, options);
  // Each deployable's chains must have an apply order before any backend
  // renders them.
  refuseUnorderedChains(sys, migrations);
  // One contract per tenancy view that declares a ui, built when first asked for.
  // A frozen ui's client keeps the operation list its output is locked to.
  const contractFor = (
    view: EnrichedSystemIR,
    frozen: boolean,
    reads?: ReadonlySet<string>,
  ): FrontendContract =>
    buildFrontendContract(
      loom,
      view,
      reads,
      frozen ? (ctx) => frozenContractOperations(view, ctx) : undefined,
    );
  const contracts = new Map<boolean, Map<EnrichedSystemIR, FrontendContract>>([
    [true, new Map()],
    [false, new Map()],
  ]);
  const frontendContractOf = (
    view: EnrichedSystemIR,
    frozen: boolean,
  ): FrontendContract | undefined => {
    if (view.uis.length === 0) return undefined;
    const built = contracts.get(frozen)!;
    const contract = built.get(view) ?? contractFor(view, frozen);
    built.set(view, contract);
    return contract;
  };

  // The reference wire contract of every backend deployable (`openapi.ts`).
  const documents = renderSystemOpenApi(sys);
  for (const [slug, text] of documents) out.set(openApiPath(slug), text);
  // One brief per unit of work, beside the generated-system docs (`briefs.ts`).
  for (const [path, text] of renderSystemBriefs(sys, documents)) out.set(path, text);
  for (const d of sys.deployables) {
    // The project is rendered from the system as `d`'s tenancy sees it.
    const view = viewForEmission(sys, d);
    const dSys = systemForEmission(view, d);
    const hosted = collectContextsFor(d, view.subdomains, view.apis);
    const contexts = descriptorFor(d.platform).isFrontend
      ? hosted
      : mountedSurfaceView(d, dSys, hosted);
    const ownedMigrations = migrationsForDeployable(d, migrations, sys);
    options.collectDeployableMigrations?.set(d.name, ownedMigrations);
    withColumnNaming(columnNamingOf(d), () =>
      emitDeployable(dSys, d, contexts, out, {
        emitTrace: options.emitTrace,
        wholeHelpers: options.wholeHelpers,
        migrations: ownedMigrations,
        topLevelComponents: loom.components,
        // A client resolves the contract's entries by name, so one bound to a ui
        // gets the contract as the contexts it reads see it.
        frontendContract: d.uiName
          ? contractFor(view, isFrozenUi(sys, d), new Set(d.contextNames))
          : frontendContractOf(view, isFrozenUi(sys, d)),
        sourcemap: options.sourcemap,
        sourceTexts: options.sourceTexts,
        translations: options.translations,
        liveTranslations: withRuleTranslations(sys, options.translations),
      }),
    );
  }
  // A gateway's nginx routes to the system's other services, so its project
  // is composed here rather than by a platform emitter.
  for (const gw of gatewaysOf(sys)) {
    out.copyFrom(renderGatewayProject(sys, gw, options.translations), `${serviceSlug(gw.name)}/`);
  }

  out.set("docker-compose.yml", renderDockerCompose(sys));
  // Observability is OPT-IN (M-FT.13 / finding G7): the base compose stays
  // lean — a hello-world `docker compose up` starts the app and its database,
  // nothing else.  The collector pair plus the per-backend OTLP export env
  // live in an overlay file, so ONE command turns the whole bundle on:
  //   docker compose -f docker-compose.yml -f docker-compose.obs.yml up
  // The scrape config it mounts is emitted alongside it.
  if (metricsScrapeTargets(sys).length > 0) {
    out.set("monitoring/prometheus.yml", renderPrometheusConfig(sys));
    out.set(OBS_OVERLAY_FILE, renderObsOverlayCompose(sys));
  }
  out.set("db-init/00-create-databases.sql", renderDbInit(sys));
  // Broker auth provisioning (§7): each wired rabbitmq
  // storage mounts a definitions file (vhost + per-deployable users +
  // scoped permissions) plus the one-line conf that loads it.
  for (const storageName of channelTransportStorageNames(sys)) {
    const s = sys.storages.find((st) => st.name === storageName);
    if (s?.type !== "rabbitmq") continue;
    const slug = serviceSlug(storageName);
    out.set(`broker-init/${slug}.conf`, RABBIT_DEFINITIONS_MOUNT.confContent);
    out.set(`broker-init/${slug}-definitions.json`, renderRabbitDefinitions(sys, storageName));
  }
  // (Node debug wiring) / M26 (.NET + Java): one VS Code
  // launch config per deployable whose platform implements `debugLaunch`,
  // sibling of docker-compose.yml, `--sourcemap`-gated.  Each surface owns
  // its own naming (assembly / main-class FQN); the system layer only
  // collects the results in deployable order.  See
  // https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/dap-node-debug.md and src/system/launch-config.ts.
  if (options.sourcemap) {
    const debugConfigs = sys.deployables
      .map((d) =>
        platformFor(d.platform).debugLaunch?.({
          deployable: d,
          slug: serviceSlug(d.name),
          contexts: collectContextsFor(d, sys.subdomains, sys.apis),
        }),
      )
      .filter((c): c is Record<string, unknown> => c !== undefined);
    if (debugConfigs.length > 0) {
      out.set(".vscode/launch.json", renderVsCodeLaunchJson(debugConfigs));
    }
  }
  // Opt-in production deployment artifacts (D-K8S-*; docs/kubernetes.md).
  // Emitted ALONGSIDE compose, never instead of it: compose stays the
  // inner-loop story, the chart + raw manifests are the cluster story.
  if (options.emitKubernetes) {
    for (const [path, content] of renderHelmChart(sys, options.translations)) {
      out.set(path, content);
    }
    for (const [path, content] of renderKubernetesManifests(sys, options.translations)) {
      out.set(path, content);
    }
  }
  // Bundled dev Keycloak realm import (D-AUTH-OIDC §4.2) — loaded by the
  // compose `keycloak` service's `--import-realm` on first boot.
  if (bundlesKeycloak(sys)) out.set("keycloak/realm.json", renderKeycloakRealm(sys));
  // Source-language message catalog — every user-visible string extracted
  // from the system's UIs, keyed by content hash (D-I18N-KEY): what
  // translators and `ddd i18n` work from.  See `i18n-catalog.ts`.
  out.set(messageCatalogPath(sourceLocaleOf(sys)), renderMessageCatalog(sys));
  // Mermaid views of the IR — a domain class diagram and a per-workflow
  // call flowchart.  The playground previews them inline; GitHub renders
  // them in fences.  See `mermaid.ts`.
  out.set(ARTIFACT_PATHS.domainDiagram, renderDomainDiagram(sys));
  out.set(ARTIFACT_PATHS.workflowsDiagram, renderWorkflowDiagram(sys));
  out.set(ARTIFACT_PATHS.erDiagram, renderErDiagram(sys));
  out.set(ARTIFACT_PATHS.sequenceDiagram, renderSequenceDiagram(sys));
  out.set(ARTIFACT_PATHS.deploymentDiagram, renderDeploymentDiagram(sys));
  // LikeC4 architecture model (https://likec4.dev) — opens in the LikeC4 CLI
  // / VS Code extension.  See `likec4.ts`.  The `.c4.json` sidecar that used
  // to sit beside it existed ONLY so the playground could rebuild the model
  // in-browser (it can't run LikeC4's Langium parser) and render a diagram.
  // That renderer is gone, so the sidecar was pure weight in every generated
  // project — a second serialisation of a model nothing reads.
  out.set(ARTIFACT_PATHS.c4Model, renderC4Model(sys));
  // DataSource routing — derived markdown view of how `dataSource`
  // declarations route domain contexts to physical storage.  Pairs
  // with the resource validators.  See `resources.ts`.
  out.set(ARTIFACT_PATHS.dataSources, renderDataSourcesMd(sys));
  // Whose rows each table holds.  See `tables.ts`.
  out.set(
    ARTIFACT_PATHS.tables,
    renderTablesMd(sys, (d) => migrationsForDeployable(d, migrations, sys)),
  );
  // AsyncAPI view of `channel` declarations (channels.md).
  // Realises the BC-model's "events as channels" placeholder.
  out.set(ARTIFACT_PATHS.asyncApi, renderAsyncApi(sys));

  // E2E test scaffolding — emitted only when the system declares
  // `test e2e` blocks.  Lives at the system root so it can run against
  // the whole compose stack with one `vitest run e2e/`.
  const e2eFile = renderE2EFile(sys, modulesByName, devIdpTokenSource(sys));
  if (e2eFile) {
    out.set(`e2e/${sys.name}.e2e.test.ts`, spellLocals(e2eFile));
    out.set("e2e/package.json", systemE2ePackageJson(sys.name));
    out.set("e2e/tsconfig.json", E2E_TSCONFIG_JSON);
    out.set("e2e/vitest.config.ts", E2E_VITEST_CONFIG_TS);
  }

  // UI e2e specs — one per deployable that mounts a `ui:` and has
  // any `test e2e ui ... against <this-deployable>` blocks.
  // Consults `PlatformSurface.mountsUi` so any new platform that
  // admits a UI mount (react / static / phoenixLiveView / fullstack
  // dotnet) picks these up without an additional code edit here.
  // Dotnet is dual-mode (mountsUi is `true`, but backend-only dotnet
  // deployables have no `uiName`) — gate on `d.uiName` so we don't
  // call the spec renderer for backend-only deployables; it would
  // return null anyway, but the explicit gate makes the intent
  // unambiguous.  Emitted into the deployable's existing `e2e/`
  // directory next to the auto-generated page objects + smoke spec.
  for (const d of sys.deployables) {
    if (!platformFor(d.platform).mountsUi) continue;
    if (!d.uiName) continue;
    // LiveView's spec, and a React ui's on a frozen platform, keep the
    // spelling their output is locked to.
    const facts = frameworkFacts(uiFrameworkOf(sys, d));
    const frozen = facts?.frozen
      ? facts.packFormat === "heex"
      : platformFor(d.platform).facts.frozen;
    const uiSpec = renderUIE2EFile(
      sys,
      modulesByName,
      d,
      !frozen,
      facts?.dashedFiles ? kebabFile : (path) => path,
    );
    if (uiSpec) {
      const slug = serviceSlug(d.name);
      out.set(`${slug}/e2e/${sys.name}.ui.spec.ts`, frozen ? uiSpec : spellLocals(uiSpec));
      // Co-locate the console-capture fixture the spec imports
      // (`./fixtures`).  The React generator already emits this for
      // deployables rendering a React ui; emitting it here covers other UI mounts
      // (e.g. phoenixLiveView) so the import resolves everywhere.
      out.set(`${slug}/e2e/fixtures.ts`, E2E_FIXTURES_TS);
    }
  }
}

// This manifest has to satisfy the tsconfig emitted BESIDE it (below) — and
// the two disagreed: `types: ["node", …]` demanded `@types/node` that nothing
// installed, so `npx tsc --noEmit -p .` inside the emitted `e2e/` failed with
// `TS2688: Cannot find type definition file for 'node'` on every generated
// system.  The suite really does reach for node globals (`process.env` for the
// base URL, `Buffer.from` for the auth claims), so the tsconfig half was the
// honest one; the missing devDependency was the bug.  The sibling frontend
// harness (`_frontend/e2e-harness.ts`) already carried it.
//
// `vitest` is pinned to the SAME major the default node backend package pins
// (`platform/hono/v5/pins.ts`) rather than two majors behind it: a single
// generated tree shipping vitest 2 here and vitest 3 in the backend means the
// runner a developer already has installed is the wrong one for half the tree.
//
// That pin is 3.x, NOT 4.x, and deliberately so — see the long note beside it:
// `npm install vitest@4` dies in arborist's `#loadPeerSet` (npm 10.9.7) and a
// generated project ships no lockfile, so every fresh install resolves the
// graph and hits it.  This project is installed for real by the
// `generated-build` gate below, so a 4.x pin here does not merely look wrong,
// it fails.
function systemE2ePackageJson(systemName: string): string {
  return (
    JSON.stringify(
      {
        name: projectPackageName(systemName),
        version: "0.0.0",
        type: "module",
        private: true,
        scripts: { test: "vitest run" },
        devDependencies: {
          "@types/node": "22.20.5",
          typescript: "6.0.3",
          vitest: "3.2.7",
        },
      },
      null,
      2,
    ) + "\n"
  );
}

// The e2e project's OWN vitest config.  Without it the emitted `e2e/` is not a
// self-contained project: vitest, finding no config in the directory it is run
// from, walks UPWARD looking for one — and an output tree lives exactly where
// there is something above it.  Dropped into a repo that has a vitest config at
// its root, `npx vitest run` inside the generated `e2e/` loaded the ANCESTOR's
// config, took the ancestor's `include` globs, matched none of the suite it was
// pointed at, and exited 1 with `No test files found, exiting with code 1` —
// naming include globs from a project the developer never mentioned.  Green
// compile, empty run, and a message that sends the reader to the wrong file.
//
// `root` is pinned to this file's own directory rather than left to `cwd` so
// the suite also runs when the config is passed by path from elsewhere
// (`vitest run --config out/e2e/vitest.config.ts`), and `include` names the one
// shape `renderE2EFile` emits.
const E2E_VITEST_CONFIG_TS = `// Auto-generated.  Do not edit by hand.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Pinned so vitest never walks up out of this project looking for a config.
    root: fileURLToPath(new URL(".", import.meta.url)),
    include: ["**/*.e2e.test.ts"],
  },
});
`;

const E2E_TSCONFIG_JSON =
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "ES2022",
        moduleResolution: "Bundler",
        strict: true,
        esModuleInterop: true,
        skipLibCheck: true,
        // The emitted suite imports `describe`/`it`/`expect` from "vitest"
        // explicitly (`e2e-render.ts`), so it needs no globals shim — only the
        // node globals it actually reaches for.  Declaring `vitest/globals`
        // here while importing them named was the tsconfig asking for a type
        // package the suite never uses.
        types: ["node"],
      },
      include: ["**/*.ts"],
    },
    null,
    2,
  ) + "\n";

function collectContextsFor(
  d: DeployableIR,
  subdomains: readonly EnrichedSubdomainIR[],
  apis: readonly ApiIR[],
): EnrichedBoundedContextIR[] {
  const want = new Set(d.contextNames);
  const out: EnrichedBoundedContextIR[] = [];
  // An abstract base (aggregate-inheritance.md) is kept in the generation
  // view only when it OWNS a physical table the platform must emit — i.e. a
  // `sharedTable` (TPH) base on the Hono backend, the one backend that
  // implements TPH (v1).  Otherwise it emits nothing of its own (no table /
  // repository / routes) and is stripped here, a single chokepoint:
  //   - `ownTable` (TPC) base, any backend → kept for the base-reader pass
  //     (see keepsForBaseReader); it contributes no table of its own, but is
  //     the read home for `find all <Base>`.
  //   - `sharedTable` (TPH) base on a non-TPH-capable backend → dropped; TPH
  //     is gated as not-implemented there by IR-validate, so it never generates.
  // Concretes always stay; the per-aggregate emit loop skips abstract bases
  // for repo/routes regardless, so a kept TPH base only contributes its table.
  // TPH storage is implemented on Hono (Drizzle shared table), .NET (EF Core
  // `HasDiscriminator`), Phoenix (Ecto shared table with a `kind` discriminator
  // column), Python, and Java (JPA SINGLE_TABLE); all keep
  // the base so it can own the shared table.
  const isTphCapable = factsFor(d.platform)?.sharedTableInheritance ?? false;
  const keepsTable = (a: { isAbstract?: boolean; inheritanceUsing?: string }) =>
    !!a.isAbstract && isTphCapable && (a.inheritanceUsing ?? "sharedTable") === "sharedTable";
  // A TPC (`ownTable`) base is kept in the view on every backend that
  // implements the polymorphic read home — not for a table of its own (the
  // per-aggregate emit loop skips abstract aggregates), but so the base-reader
  // pass can see it and emit `find all <Base>`: Hono delegates to the concrete
  // Drizzle repositories, .NET to the concrete EF repositories (returning the
  // abstract-base union type), Phoenix to the concrete Ecto reads.  Frontend
  // platforms never host a context, so they never reach here.
  const keepsForBaseReader = (a: { isAbstract?: boolean; inheritanceUsing?: string }) =>
    !!a.isAbstract && a.inheritanceUsing === "ownTable";
  const dropped = (a: { isAbstract?: boolean; inheritanceUsing?: string }) =>
    !!a.isAbstract && !keepsTable(a) && !keepsForBaseReader(a);
  for (const mod of subdomains) {
    for (const c of mod.contexts) {
      if (!want.has(c.name)) continue;
      const view = contextForEmission(c, d, apis);
      const kept = view.aggregates.filter((a) => !dropped(a));
      out.push(kept.length === view.aggregates.length ? view : { ...view, aggregates: kept });
    }
  }
  return out;
}

function emitDeployable(
  sys: SystemIR,
  d: DeployableIR,
  contexts: EnrichedBoundedContextIR[],
  out: EmissionSink,
  options: {
    emitTrace?: boolean;
    wholeHelpers?: boolean;
    migrations?: MigrationsIR[];
    topLevelComponents?: import("../ir/types/loom-ir.js").ComponentIR[];
    frontendContract?: FrontendContract;
    sourcemap?: SourceMapRecorder;
    sourceTexts?: ReadonlyMap<string, string>;
    translations?: ReadonlyMap<string, Record<string, string>>;
    /** `translations` with a text for every rule, for a live target. */
    liveTranslations?: ReadonlyMap<string, Record<string, string>>;
  } = {},
): void {
  const emitTrace = !!options.emitTrace;
  // Per-deployable folder uses a lowercase slug (Docker requires
  // lowercase image names; compose derives images from
  // `<project>-<service>`).  The platform's `emitProject` decides
  // any internal-namespace casing (.NET capitalises for csproj,
  // Hono uses lowercase imports, React uses kebab-/camel- as JSX
  // dictates).
  const sub = serviceSlug(d.name);
  // Resolve the EMITTER surface by the fully-qualified `platformRef`
  // (`node@v5`) so a backend version pin selects the right
  // dep-pin set.  Family-level facts (`needsDb`, adapters) stay keyed on
  // `d.platform` — they're version-independent.  (Before multiple node
  // versions existed, family→default coincided with the only version.)
  const platform = platformFor(d.platformRef as Platform);
  // Resolve the backend's style adapter HERE — the system layer is the one
  // allowed to import `resolve-adapters` (generators must not reach into
  // `src/platform/`).  It threads down through `emitProject` into each
  // backend's `EmitCtx`.  Backends only (`hasAdapters`); frontends carry
  // none.  The style is the backend's single fixed emission style (no user
  // knob) — `resolveStyle(_, null)` picks the default.
  const resolvedStyle = hasAdapters(d.platform) ? resolveStyle(d.platform, null) : undefined;
  let files: ReturnType<typeof platform.emitProject>;
  try {
    files = platform.emitProject({
      contexts,
      deployable: d,
      sys,
      migrations: options.migrations,
      emitTrace,
      wholeHelpers: options.wholeHelpers,
      topLevelComponents: options.topLevelComponents,
      frontendContract: options.frontendContract,
      styleAdapter: resolvedStyle,
      // Scoped so paths the platform records land pre-prefixed with `sub`,
      // matching the final written path exactly (see the loop below).
      sourcemap: options.sourcemap?.scope(sub),
      // Passed verbatim (no scoping — it's keyed by `.ddd` source path, not
      // generated output path).
      sourceTexts: options.sourceTexts,
      // Locale catalogs from the translator tree; each frontend scopes them to
      // its own ui's keys.  Absent for every backend platform, which ignore it.
      // A rule without a message of its own reads in each language there, too.
      translations: factsFor(d.platform)?.frozen ? options.translations : options.liveTranslations,
    });
  } catch (err) {
    throw err instanceof UndeclaredNameError ? err.under(sub) : err;
  }
  out.copyFrom(files, `${sub}/`);
}

export { pendingMigrations };

/** The migrations every backend renders for `sys`.  With a committed chain:
 *  every chain, after checking the model has not moved past their heads.
 *  Without one: each chain's initial migration, derived from the model. */
function systemMigrations(
  sys: EnrichedDeclaredSystemIR,
  loom: EnrichedLoomModel,
  options: {
    migrationChain?: MigrationChain;
    unrecordedChanges?: "refuse" | "render-chain";
    collectMigrationWarnings?: MigrationWarning[];
  },
): MigrationsIR[] {
  const chain = options.migrationChain;
  if (!chain) {
    return unrecordedMigrations(
      buildMigrations(sys, memorySnapshotStore(), {
        ...migrationIntents(loom),
        warnings: options.collectMigrationWarnings,
      }),
    );
  }
  // Drift is a fact about the model, not a decision: the check only classifies
  // (a `destructiveRefusals` sink collects what `migrate add` would refuse).
  const drift = pendingMigrations(loom, chain, { destructiveRefusals: [] });
  const drifted = drift.filter(deltaPending).map((d) => `${d.chain} ${d.module}`);
  if (drifted.length > 0 && options.unrecordedChanges !== "render-chain") {
    throw new MigrationDriftError(drifted);
  }
  const owned = new Set(migrationChains(sys).map((c) => chainKey(c.kind, c.name)));
  // A removed context's chain keeps rendering — its create and its closing
  // drop — on the host its newest entry names.
  const removed = removedContextHosts(loom.systems, chain);
  const hostedHere = new Set(sys.deployables.map((d) => d.name));
  return chainMigrations(chain).flatMap((m) => {
    const key = chainKey(m.chain, m.module);
    if (owned.has(key)) return [m];
    const host = removed.get(key);
    return host !== undefined && hostedHere.has(host) ? [{ ...m, host }] : [];
  });
}

/** A docker-compose-safe slug: lowercase, no characters outside the
 * conservative `[a-z0-9_]` set. */
/** The browser origins the system's frontend deployables are served from
 *  (compose host ports) — the CORS allowlist for every backend service. */
function frontendOrigins(sys: DeclaredSystemIR): string[] {
  return sys.deployables
    .filter((f) => platformFor(f.platform).isFrontend)
    .map((f) => `http://localhost:${f.port}`);
}

export { serviceSlug };

// ---------------------------------------------------------------------------
// docker-compose.yml
// ---------------------------------------------------------------------------

/** The Postgres image the compose stack runs.  Named because the generated
 *  README hands the reader a `docker run` of the SAME image for a host-side
 *  run (compose deliberately does not publish the database port), and the two
 *  must not drift. */
export const POSTGRES_IMAGE = "postgres:18-alpine";

/** The Prometheus scrape targets — every BACKEND deployable exposes
 *  `GET /metrics` (M-T7.1); pure static frontends do not.  Each target is
 *  the deployable's compose service name + the port it listens on inside
 *  the compose network. */
function metricsScrapeTargets(
  sys: DeclaredSystemIR,
): Array<{ slug: string; port: number; token: boolean }> {
  const targets: Array<{ slug: string; port: number; token: boolean }> = [];
  for (const d of sys.deployables) {
    const platform = platformFor(d.platform);
    // A frontend, a gateway or a contract-class backend exports no metrics.
    if (
      platform.isFrontend ||
      platform.facts.gathersWebDeployables ||
      platform.facts.servesContractOnly
    )
      continue;
    const slug = serviceSlug(d.name);
    const port = platform.composeService({
      deployable: d,
      sys: deployableView(sys, d),
      slug,
    }).internalPort;
    targets.push({ slug, port, token: answersScrapeToken(d) });
  }
  return targets;
}

/** Whether `d` serves its operations surfaces behind the scrape token: a live
 *  backend does (`SCRAPE_PATHS`); a frozen one leaves them open. */
function answersScrapeToken(d: DeployableIR): boolean {
  const platform = platformFor(d.platform);
  return (
    !platform.isFrontend &&
    !platform.facts.gathersWebDeployables &&
    !platform.facts.servesContractOnly &&
    !platform.facts.frozen
  );
}

/** `monitoring/prometheus.yml` — the collector's scrape config, one job per
 *  backend deployable, hitting its `/metrics` on the compose network.  Wired
 *  into the `prometheus` service by `renderDockerCompose`. */
function renderPrometheusConfig(sys: DeclaredSystemIR): string {
  const lines: string[] = [
    "# Auto-generated.",
    "#",
    "# A job with `authorization` scrapes a backend whose `GET /metrics` answers",
    `# only the scrape token (${RUNTIME_ENV.scrapeToken}, set on that service in`,
    "# docker-compose.yml).  The token here is a development value, like",
    "# the stack's database password: a real deployment replaces it in both",
    "# places.  A job without one scrapes a backend that leaves /metrics open:",
    "# do not publish that port straight to the internet.",
    "global:",
    "  scrape_interval: 15s",
    "",
  ];
  lines.push("scrape_configs:");
  for (const { slug, port, token } of metricsScrapeTargets(sys)) {
    lines.push(`  - job_name: ${slug}`);
    lines.push("    metrics_path: /metrics");
    if (token) {
      lines.push("    authorization:");
      lines.push("      type: Bearer");
      lines.push(`      credentials: ${JSON.stringify(DEV_SCRAPE_TOKEN)}`);
    }
    lines.push("    static_configs:");
    lines.push(`      - targets: [${JSON.stringify(`${slug}:${port}`)}]`);
  }
  return lines.join("\n") + "\n";
}

/** The opt-in observability overlay's filename.  A compose OVERLAY (rather
 *  than a `profiles:` block in the base file) because the bundle is two
 *  things that must switch together: the collector services AND the
 *  per-backend OTLP export env.  Compose can gate a whole service on a
 *  profile but not a single `environment:` key, so a profile would leave
 *  every backend pointed at a collector that a plain `up` never starts. */
const OBS_OVERLAY_FILE = "docker-compose.obs.yml";

/** `docker-compose.obs.yml` — the observability bundle, applied on top of the
 *  base stack with
 *
 *    docker compose -f docker-compose.yml -f docker-compose.obs.yml up
 *
 *  It adds the two collectors (Prometheus scraping every backend's
 *  `GET /metrics` through the mounted `monitoring/prometheus.yml`, UI on
 *  `:9090`; Jaeger all-in-one ingesting OTLP and serving the trace UI on
 *  `:16686`) and merges `OTEL_EXPORTER_OTLP_ENDPOINT`/`OTEL_SERVICE_NAME`
 *  into each backend service — setting the endpoint is what turns span
 *  EXPORT on.  No `depends_on` on either collector: both tolerate their
 *  targets being down and retry. */
function renderObsOverlayCompose(sys: DeclaredSystemIR): string {
  const lines: string[] = [];
  lines.push("# Auto-generated.  Observability overlay (opt-in):");
  lines.push(`#   docker compose -f docker-compose.yml -f ${OBS_OVERLAY_FILE} up`);
  lines.push("#");
  lines.push("# Prometheus UI: http://localhost:9090");
  lines.push(`# Jaeger UI:     http://localhost:${TRACE_COLLECTOR.uiPort}`);
  lines.push("services:");
  // Per-backend OTLP export env, merged onto the base service definition.
  for (const d of sys.deployables) {
    const platform = platformFor(d.platform);
    // A contract-class backend emits no tracing to export.
    if (
      platform.isFrontend ||
      platform.facts.gathersWebDeployables ||
      platform.facts.servesContractOnly
    )
      continue;
    const slug = serviceSlug(d.name);
    lines.push(`  ${slug}:`);
    lines.push("    environment:");
    lines.push(`      ${OTEL_ENDPOINT_ENV}: ${JSON.stringify(collectorEndpoint())}`);
    lines.push(`      ${OTEL_SERVICE_NAME_ENV}: ${JSON.stringify(slug)}`);
  }
  lines.push("  prometheus:");
  lines.push("    image: prom/prometheus:v3.1.0");
  lines.push("    volumes:");
  lines.push("      - ./monitoring/prometheus.yml:/etc/prometheus/prometheus.yml:ro");
  lines.push("    ports:");
  lines.push('      - "9090:9090"');
  lines.push(`  ${TRACE_COLLECTOR.service}:`);
  lines.push(`    image: ${TRACE_COLLECTOR.image}`);
  lines.push("    ports:");
  lines.push(`      - "${TRACE_COLLECTOR.uiPort}:${TRACE_COLLECTOR.uiPort}"`);
  return lines.join("\n") + "\n";
}

function renderDockerCompose(sys: DeclaredSystemIR): string {
  const lines: string[] = [];
  lines.push("# Auto-generated.");
  // The base stack is exactly the app: every deployable, its database, and the
  // infrastructure a declared `storage` needs.  Observability (Prometheus +
  // Jaeger + the OTLP export env) is opt-in through the overlay below, so a
  // hello-world `docker compose up` does not start two collectors it will
  // never be asked about.
  if (metricsScrapeTargets(sys).length > 0) {
    lines.push("#");
    lines.push("# Metrics + traces are opt-in — add the observability overlay:");
    lines.push(`#   docker compose -f docker-compose.yml -f ${OBS_OVERLAY_FILE} up`);
  }
  lines.push("services:");
  lines.push("  db:");
  lines.push(`    image: ${POSTGRES_IMAGE}`);
  lines.push("    environment:");
  lines.push("      POSTGRES_DB: postgres");
  lines.push("      POSTGRES_USER: postgres");
  lines.push("      POSTGRES_PASSWORD: postgres");
  // postgres:18 moved the default PGDATA to /var/lib/postgresql/18/docker
  // (and the declared VOLUME to /var/lib/postgresql). Pin it back to the
  // legacy path so the named `pgdata` mount below keeps holding the data.
  lines.push("      PGDATA: /var/lib/postgresql/data");
  lines.push("    volumes:");
  // postgres:18+ stores data in a major-version subdirectory and wants the
  // volume mounted at /var/lib/postgresql (NOT .../data) — mounting the old
  // /data path makes the 18 image refuse to start ("PostgreSQL data in
  // /var/lib/postgresql/data (unused mount/volume)").  See docker-library/postgres#1259.
  lines.push("      - pgdata:/var/lib/postgresql");
  // Per-deployable databases keep each service's schema isolated.
  // EF Core's EnsureCreated is all-or-nothing per database, so two
  // .NET deployables sharing a DB race: the first to start creates
  // its tables, the second sees existing tables and creates nothing.
  // The init script runs once on first boot of an empty pgdata
  // volume; the `db-bootstrap` one-shot below re-applies the same
  // (idempotent) script on every `up`, so a deployable added in a later
  // generation gets its database on an existing volume too (B-26).
  lines.push("      - ./db-init:/docker-entrypoint-initdb.d:ro");
  lines.push("    healthcheck:");
  lines.push('      test: ["CMD", "pg_isready", "-U", "postgres"]');
  lines.push("      interval: 5s");
  lines.push("      timeout: 5s");
  lines.push("      retries: 10");
  lines.push("");
  if (hasDbBootstrap(sys)) {
    lines.push(...renderDbBootstrapService().map((l) => `  ${l}`));
    lines.push("");
  }
  // Bundled dev IdP (D-AUTH-OIDC §4.2): a Keycloak with a pre-provisioned
  // realm + seeded demo user, so `docker compose up` logs in out of the
  // box.  Production repoints OIDC_ISSUER at a real IdP.
  if (bundlesKeycloak(sys)) {
    lines.push(...renderKeycloakService(sys).map((l) => `  ${l}`));
    lines.push("");
  }
  for (const d of sys.deployables) {
    lines.push(...renderDeployableService(d, sys).map((l) => `  ${l}`));
    lines.push("");
  }
  // Storage sidecar services for the infrastructure kinds that need a
  // running dev container (object stores, queues).  Gated to the new
  // technologies so postgres-only / pre-Phase-2 models render byte-
  // identically; restApi and the relational/cache/search types emit no
  // sidecar here.
  const sidecars = renderStorageSidecars(sys);
  for (const svc of sidecars.services) {
    lines.push(...svc.map((l) => `  ${l}`));
    lines.push("");
  }
  lines.push("volumes:");
  lines.push("  pgdata: {}");
  for (const v of sidecars.volumes) lines.push(`  ${v}: {}`);
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Bundled dev Keycloak (D-AUTH-OIDC §4.2 — the zero-config quick-start).
// Added whenever the system declares an OIDC `auth { … }` block, hosted
// presets (auth0 / entra / …) included — see `bundlesDevKeycloak` for why the
// local stack never depends on the real provider.
// ---------------------------------------------------------------------------

/** Host port the bundled Keycloak is published on.  Starts at 8081 (8080 is
 *  left for backends) but skips any port a deployable already publishes: the
 *  Java backend's default port is also 8081, so a system with auth + a Java
 *  backend would otherwise map both services to host 8081 and `docker compose
 *  up` fails to bind ("port is already allocated").  Scanning the deployable
 *  ports keeps Keycloak on the first free port regardless of backend mix. */
function keycloakHostPort(sys: DeclaredSystemIR): number {
  const used = new Set(sys.deployables.map((d) => d.port));
  let port = 8081;
  while (used.has(port)) port++;
  return port;
}

function bundlesKeycloak(sys: DeclaredSystemIR): boolean {
  return bundlesDevKeycloak(sys);
}

/** The hostname both the browser and the backends reach the bundled Keycloak
 *  by, so they see the SAME issuer URL (the classic Docker
 *  localhost-vs-service-name mismatch).
 *
 *  `keycloak.localhost`: a browser resolves `*.localhost` to loopback by
 *  itself, so sign-in works on any host, and inside the compose network it is
 *  an alias of the keycloak service.  A frozen backend keeps
 *  `host.docker.internal` (some runtimes send `*.localhost` to loopback), which
 *  a Linux browser does not resolve. */
function keycloakHost(sys: DeclaredSystemIR): "keycloak.localhost" | "host.docker.internal" {
  const frozenBackend = sys.deployables.some((d) => {
    const platform = platformFor(d.platform);
    return !platform.isFrontend && platform.facts.frozen;
  });
  return frozenBackend ? "host.docker.internal" : "keycloak.localhost";
}

/** Realm + client identifiers + the issuer URL the bundled Keycloak serves
 *  (see {@link keycloakHost}). */
function keycloakConfig(sys: DeclaredSystemIR): {
  realm: string;
  clientId: string;
  issuer: string;
  hostPort: number;
} {
  const realm = serviceSlug(sys.name) || "loom";
  const hostPort = keycloakHostPort(sys);
  return {
    realm,
    clientId: `${realm}-app`,
    issuer: `http://${keycloakHost(sys)}:${hostPort}/realms/${realm}`,
    hostPort,
  };
}

/** Where the generated e2e suite mints its bearer token when the runner hands
 *  it none: the bundled realm's token endpoint as the HOST sees it, plus the
 *  realm's public client.  `undefined` when no backend requires auth or no
 *  realm is bundled — the suite then emits no minting code at all.
 *
 *  `localhost`, not the issuer's name: the suite runs on the host.  The
 *  token's `iss` is still the `KC_HOSTNAME` URL the backends verify against,
 *  because Keycloak stamps its configured hostname, not the request's. */
function devIdpTokenSource(sys: DeclaredSystemIR): DevIdpTokenSource | undefined {
  if (!bundlesKeycloak(sys)) return undefined;
  if (!sys.deployables.some((d) => d.auth?.required)) return undefined;
  const { realm, clientId, hostPort } = keycloakConfig(sys);
  return {
    tokenUrl: `http://localhost:${hostPort}/realms/${realm}/protocol/openid-connect/token`,
    clientId,
    // The realm's users, so a `test e2e … as { … }` block can sign in as the
    // one whose claims it names.
    ...(hasOnlyLiveBackends(sys) ? { users: devRealmUsers(sys) } : {}),
  };
}

/** The bundled realm's password users and the claims their tokens carry, read
 *  off the realm document itself. */
function devRealmUsers(sys: DeclaredSystemIR): DevIdpUser[] {
  const { users } = JSON.parse(renderKeycloakRealm(sys)) as {
    users: {
      username: string;
      email: string;
      credentials: { value: string }[];
      attributes?: Record<string, string[]>;
    }[];
  };
  return users.map((u) => ({
    username: u.username,
    password: u.credentials[0]!.value,
    claims: { ...u.attributes, email: [u.email] },
  }));
}

function renderKeycloakService(sys: DeclaredSystemIR): string[] {
  const hostPort = keycloakHostPort(sys);
  const host = keycloakHost(sys);
  // As a `*.localhost` name the same address has to work inside the network,
  // where the alias reaches the container itself, so Keycloak listens on the
  // published port.
  const local = host === "keycloak.localhost";
  return [
    ...(local
      ? [
          "# Sign-in goes to http://keycloak.localhost, which most browsers resolve",
          "# themselves; where yours does not, add `127.0.0.1 keycloak.localhost`",
          "# to /etc/hosts.",
        ]
      : []),
    "keycloak:",
    "  image: quay.io/keycloak/keycloak:26.0",
    '  command: ["start-dev", "--import-realm"]',
    "  environment:",
    "    KC_BOOTSTRAP_ADMIN_USERNAME: admin",
    "    KC_BOOTSTRAP_ADMIN_PASSWORD: admin",
    // KC_HOSTNAME pins the issuer/endpoint URLs Keycloak advertises in its
    // discovery doc to the host-reachable address (see keycloakConfig).
    `    KC_HOSTNAME: http://${host}:${hostPort}`,
    ...(local ? [`    KC_HTTP_PORT: "${hostPort}"`] : []),
    '    KC_HOSTNAME_BACKCHANNEL_DYNAMIC: "true"',
    "  ports:",
    `    - "${hostPort}:${local ? hostPort : 8080}"`,
    "  volumes:",
    "    - ./keycloak:/opt/keycloak/data/import:ro",
    ...(local
      ? ["  networks:", "    default:", "      aliases:", `        - ${host}`]
      : ["  extra_hosts:", '    - "host.docker.internal:host-gateway"']),
  ];
}

/** Keycloak realm-import JSON: a public client (wildcard localhost redirect
 *  URIs for dev) + a seeded `demo`/`demo` user with a `user` realm role.
 *  Mounted read-only into the container's import dir; `--import-realm` loads
 *  it on first boot. */
function renderKeycloakRealm(sys: DeclaredSystemIR): string {
  const { realm, clientId } = keycloakConfig(sys);
  // The generated verifiers always VALIDATE the audience (jose `jwtVerify({ audience })`, .NET
  // `ValidateAudience`, ...) — so the dev realm must mint tokens that
  // carry it, or every password-grant/redirect token 401s out of the
  // box (Keycloak's default `aud` is `account`).  An audience protocol
  // mapper on the client injects the declared value into access tokens.
  //
  // An `env(…)` audience has no value at generate time, so the realm cannot
  // mint it verbatim.  It mints the CLIENT'S OWN id instead
  // (`included.client.audience`) — without a mapper Keycloak's access-token
  // `aud` is `account`, which no audience value an operator could set would
  // match, so `OIDC_AUDIENCE=<clientId>` on the bundled stack 401'd every
  // token.  With it, the documented setting just works.
  //
  // A model whose audience is in another claim gets that claim instead of `aud`,
  // and the provider's `token_use`: the realm mints the tokens the verifier
  // expects of the real provider.
  const oidc = sys.auth?.oidc;
  const mapper = (name: string, protocolMapper: string, config: Record<string, string>) => ({
    name,
    protocol: "openid-connect",
    protocolMapper,
    consentRequired: false,
    config: { ...config, "access.token.claim": "true", "id.token.claim": "false" },
  });
  const hardcoded = (name: string, claim: string, value: string) =>
    mapper(name, "oidc-hardcoded-claim-mapper", {
      // Keycloak nests a dotted name unless the dot is escaped.
      "claim.name": claim.replaceAll(".", "\\."),
      "claim.value": value,
      "jsonType.label": "String",
    });
  const audienceMappers = !oidc
    ? []
    : [
        oidc.audienceClaim === AUDIENCE_CLAIM
          ? mapper(
              DECLARED_AUDIENCE_MAPPER,
              "oidc-audience-mapper",
              oidc.audience.kind === "literal"
                ? { "included.custom.audience": oidc.audience.value }
                : { "included.client.audience": clientId },
            )
          : hardcoded(
              DECLARED_AUDIENCE_MAPPER,
              oidc.audienceClaim,
              oidc.audience.kind === "literal" ? oidc.audience.value : clientId,
            ),
        ...(oidc.tokenUse ? [hardcoded("token-use", "token_use", oidc.tokenUse)] : []),
      ];
  // ONE PROTOCOL MAPPER PER DECLARED CLAIM, with a seeded value on the demo
  // user — so the dev IdP can actually exercise the authorization model the
  // same `.ddd` declares.
  //
  // It could not.  The realm had one demo user, no attributes and no mappers,
  // so a system declaring `user { role, permissions: string[], tenantId, … }`
  // authenticated fine and then denied everything: `/auth/me` answered
  // `{"role":null,"permissions":[],"tenantId":null}`, the tenant filter matched
  // no rows, and every `permissions.contains(…)` gate 403'd — on the stack the
  // tool itself emits, with no diagnostic (F-022).  "Docker compose up →
  // everything running" was true of the containers and false of the product.
  //
  // Two claims are Keycloak's to mint and are skipped: `id` reads `sub`, and
  // `email` comes from the built-in `email` client scope.  Everything else
  // needs a user-attribute mapper projecting the seeded attribute onto the
  // claim path the BACKENDS read — which is why the path comes from the shared
  // `claimPathFor` rather than a second copy of the rule here; the realm and
  // the verifiers must name the same claim or this fix would only move the
  // silence (see `auth-claim-path-parity.test.ts`).
  const IDP_PROVIDED = new Set(["id", "email"]);
  // A field the author gave an EXPLICIT `claims:` mapping is IdP-provided BY
  // DEFINITION — the mapping exists to say "the IdP already mints this, here is
  // where it puts it".  Emitting a user-attribute mapper for it does not add the
  // claim, it OVERWRITES the real one with a seeded value.
  //
  // `auth-oidc-e2e.ddd` is the case that proved it:
  //
  //     claims: { roles: "realm_access.roles", email: "email" }
  //
  // `realm_access.roles` is Keycloak's own realm-role claim, and the demo user's
  // roles (`user`, `agent`) are what the gated finds split on.  A mapper on that
  // path replaced them — the four native `*-oidc-e2e` legs failed with
  // `expected [ 'demo-roles' ] to include 'agent'`, i.e. my synthetic seed
  // standing where the IdP's real roles belong.
  //
  // The dotted-path test is the same rule's safety net: a nested path addresses
  // a structure the IdP owns, whether or not it was reached through `claims:`.
  //
  // THE EXCLUSION IS THE DOTTED PATH, NOT THE MAPPING'S EXISTENCE.  Keeping a
  // blanket `explicitlyMapped` exclusion beside it looked like the same rule
  // stated twice; it is not, and the difference is a whole class of dead claim.
  // `realm_access.roles` is IdP-owned because of its SHAPE — a nested path into
  // a structure Keycloak mints — and the dotted test already refuses it.  A
  // FLAT declared path is the opposite case: `claims: { role: "role" }` names a
  // top-level claim Keycloak does not mint at all, so excluding it emits
  // neither a mapper nor an attribute and `currentUser.role` decodes to null.
  // That is what put showcase's `role == "admin"` operations behind a
  // permanent 403 and `conformance-full` red for four nights.
  const claimFields = (sys.user?.fields ?? []).filter(
    (f) =>
      !IDP_PROVIDED.has(f.name) && !claimPathFor(f.name, sys.auth ?? { claims: [] }).includes("."),
  );
  // Under a role catalogue the verified-e-mail claim is Keycloak's own
  // property, not a seeded attribute: an invite binds only a verified e-mail,
  // and a registered person has no attribute to read.
  const verifiedProperty = (name: string): boolean =>
    name === "emailVerified" && catalogueRoleNames(sys).length > 0;
  const claimMappers = claimFields.map((f) => {
    const multivalued = f.type.kind === "array";
    return {
      name: `claim-${f.name}`,
      protocol: "openid-connect",
      protocolMapper: verifiedProperty(f.name)
        ? "oidc-usermodel-property-mapper"
        : "oidc-usermodel-attribute-mapper",
      consentRequired: false,
      config: {
        "user.attribute": f.name,
        "claim.name": claimPathFor(f.name, sys.auth ?? { claims: [] }),
        // Keycloak types the claim from this label; an array claim additionally
        // needs `multivalued`, or the list arrives as a single joined string and
        // `permissions.contains(...)` never matches.
        "jsonType.label": keycloakJsonType(f.type),
        ...(multivalued ? { multivalued: "true" } : {}),
        "access.token.claim": "true",
        "id.token.claim": "false",
      },
    };
  });
  // Seeded demo values — IDENTITY claims only.
  //
  // A tenant id that is the same on every boot is what makes tenant-scoped
  // reads return rows, which is the half of F-022 that made multi-tenancy
  // undemonstrable.  Every non-authority claim gets a stable, obviously
  // synthetic value.
  //
  // AUTHORITY claims (`role`, and any permission ARRAY) are deliberately NOT
  // seeded with the widest value the realm knows.  My first version of this
  // fix did exactly that, reasoning that "a demo user who is denied everything
  // demonstrates nothing" — and it made the shipped dev principal a superuser.
  // The cross-backend runtime-authorization gate caught it: showcase's
  // `registerProject` guards on
  // `currentUser.permissions.contains(permissions.manageProjects)`, the demo
  // user now HELD manageProjects, and node/.NET/python answered 204 where the
  // whole point of the gate is 403 (`e2e.test.ts`, "a guarded workflow denies
  // with 403").  A seed that grants every permission cannot demonstrate denial
  // — and denial is the property an authorization model exists to provide.
  //
  // So the demo user's authority stays exactly what its realm roles give it
  // (`user`, `agent`).  `role` is seeded to `user`, matching a role it really
  // holds rather than inventing `admin`.  To exercise an allow-path, grant the
  // permission in the admin console or seed a second user — both of which are
  // the operator's call, not a default the generator makes for them.
  const tenancyClaims = new Set(tenancyViews(sys).map((v) => demoTenantClaim(v)));
  const AUTHORITY_CLAIMS = new Set(["role", "permissions"]);
  const demoAttributes: Record<string, string[]> = {};
  for (const f of claimFields) {
    if (verifiedProperty(f.name)) continue;
    if (f.type.kind === "array" && AUTHORITY_CLAIMS.has(f.name)) continue;
    // The scalar `role` is seeded `admin` — and that is NOT the superuser seed
    // the comment above rejects.  The two live on different claims: the denial
    // gate showcase exists to demonstrate reads `currentUser.permissions`, the
    // realm-roles ARRAY, which stays `[user, agent]` and is never seeded here.
    // `currentUser.role` is a scalar attribute claim nothing else consults, so
    // seeding it `admin` opens the role-gated ALLOW paths (`promote`, `rename`)
    // while leaving every permission-gated DENY path exactly as denied as
    // before.  Demoting it to `user` closed the allow paths and bought no
    // denial in exchange — it made two cross-backend runtime tests unsatisfiable
    // rather than stricter.
    //
    // The TENANCY claim is a uuid, not `demo-<field>` (#26): every registry's
    // self-scope matches `<registry>.id = <claim>` only for a uuid claim, so a
    // `demo-tenant-id` tenant could never see its own registry row.  It is the
    // same `DEMO_TENANT_ID` enrichment seeds a first-boot registry row with
    // (`src/ir/enrich/demo-tenant.ts`), so the demo user starts with a tenant.
    demoAttributes[f.name] =
      f.name === "role"
        ? ["admin"]
        : tenancyClaims.has(f.name)
          ? [DEMO_TENANT_ID]
          : [demoClaimValue(f, sys)];
  }

  // A SECOND seeded user, `demo-admin`, holding EVERY declared permission.
  //
  // `demo` stays exactly as unprivileged as the comment above argues — its
  // permission denial is a contract the cross-backend runtime-authorization
  // gate pins.  But under `enforcement: denyByDefault` (the language default)
  // every client-reachable member carries a `requires` gate, which in practice
  // is a permission check, so a realm whose only user holds no permission is a
  // stack where nothing can be done at all (claims eval D8).  `demo-admin` is
  // the allow-path principal: it carries the `<subdomain>.<name>` runtime
  // string of every `permissions { }` entry, through whichever channel the
  // backends read `permissions` from — the flat user-attribute claim, or the
  // realm roles when `permissions` maps onto `realm_access.roles`.
  const permissionStrings = [
    ...new Set(sys.subdomains.flatMap((s) => s.permissions.map((p) => p.runtimeString))),
  ].sort();
  const permissionsField = (sys.user?.fields ?? []).find(
    (f) => f.name === "permissions" && f.type.kind === "array",
  );
  const permissionsPath = permissionsField
    ? claimPathFor(permissionsField.name, sys.auth ?? { claims: [] })
    : undefined;
  const grantsViaAttribute =
    !!permissionsField && claimFields.includes(permissionsField) && permissionStrings.length > 0;
  const grantsViaRealmRoles =
    permissionsPath === "realm_access.roles" && permissionStrings.length > 0;
  const adminAttributes: Record<string, string[]> = {
    ...demoAttributes,
    ...(grantsViaAttribute ? { permissions: permissionStrings } : {}),
  };
  const seedsAdmin = grantsViaAttribute || grantsViaRealmRoles;

  // One verified user per catalogue role (`demo-role-<role>`), so every role-gated
  // operation is callable out of the box: its token carries `role: <role>`,
  // and under a tenancy membership its e-mail matches the invite the demo
  // tenant seeds (`ir/enrich/demo-tenant.ts`), which binds on first sign-in.
  const roleUsers = catalogueRoleNames(sys).map((r) => ({
    username: demoRoleUser(r),
    enabled: true,
    email: demoRoleEmail(r),
    firstName: "Demo",
    lastName: r,
    emailVerified: true,
    credentials: [{ type: "password", value: demoRoleUser(r), temporary: false }],
    realmRoles: ["user", "offline_access"],
    ...(Object.keys(demoAttributes).length > 0
      ? {
          attributes: {
            ...demoAttributes,
            ...("role" in demoAttributes ? { role: [r] } : {}),
          },
        }
      : {}),
  }));

  // A registered person has no attributes, and the verifier refuses a token
  // without a required claim (401), so the realm's default group carries them:
  // a user-attribute mapper reads a group's attribute when the user has none.
  // Its `role` is outside every catalogue, so it grants nothing; arrays of
  // authority are not in `demoAttributes` at all.
  const registered =
    roleUsers.length > 0 && Object.keys(demoAttributes).length > 0
      ? {
          groups: [
            {
              name: "registered",
              attributes: {
                ...demoAttributes,
                ...("role" in demoAttributes ? { role: ["none"] } : {}),
              },
            },
          ],
          defaultGroups: ["/registered"],
        }
      : {};

  // The second demo tenant's user is in it in every tenancy, as `demo` is in the first.
  const secondTenantClaims = hasOnlyLiveBackends(sys)
    ? [...tenancyClaims].filter((c): c is string => !!c)
    : [];
  const clientMappers = [...audienceMappers, ...claimMappers];
  const doc = {
    realm,
    enabled: true,
    // A model with a role catalogue lets a new person register: the roles it
    // names are what an invite hands them.
    ...(roleUsers.length > 0 ? { registrationAllowed: true } : {}),
    ...registered,
    sslRequired: "none",
    // A refresh token redeems once, so a stolen copy is refused after the next
    // renewal.  Only the node handshake answers two tabs that renew at once.
    ...(hasOnlyLiveBackends(sys) ? { revokeRefreshToken: true, refreshTokenMaxReuse: 0 } : {}),
    // `offline_access` is declared and granted because the generated handshake
    // ASKS FOR IT, unconditionally, on every backend (`auth-emit.ts`: "add it
    // (idempotently)" — the scope that makes the IdP mint a refresh token so
    // `/refresh` can rotate).  Keycloak normally carries `offline_access` on the
    // realm's default-role composite, which a hand-written realm import does
    // not set up — so the seeded user had only `[user, agent]`, and the very
    // first login the tool's own compose stack can perform died at token
    // exchange with `CODE_TO_TOKEN_ERROR … "Offline tokens not allowed for the
    // user or client"`, surfacing to the browser as
    // `{"error":"token_exchange_failed"}` (F-024).  The two halves are emitted
    // by the same tool and must not disagree; `keycloak-realm-grants-handshake-scopes`
    // pins that they don't.
    roles: {
      realm: [
        { name: "user" },
        { name: "agent" },
        { name: "admin" },
        { name: "offline_access" },
        ...(grantsViaRealmRoles ? permissionStrings.map((name) => ({ name })) : []),
      ],
    },
    // Keycloak 24+ runs every realm under the declarative user profile, whose
    // default `unmanagedAttributePolicy` is unset — so an attribute the profile
    // does not declare is DROPPED: an operator granting `permissions` (or any
    // claim attribute) to a user through the admin console / API saw it
    // silently discarded, and the token never carried it.  ENABLED keeps such
    // attributes and lets the per-claim mappers above project them.  The four
    // built-in attributes are restated because this config REPLACES the
    // default profile rather than merging into it.
    components: {
      "org.keycloak.userprofile.UserProfileProvider": [
        {
          providerId: "declarative-user-profile",
          subComponents: {},
          config: { "kc.user.profile.config": [JSON.stringify(KEYCLOAK_USER_PROFILE)] },
        },
      ],
    },
    clients: [
      {
        clientId,
        enabled: true,
        publicClient: true,
        standardFlowEnabled: true,
        // Dev realm: allow the password grant so tokens can be scripted
        // (tests / curl) without driving the browser redirect flow.
        directAccessGrantsEnabled: true,
        redirectUris: ["http://localhost:*", "http://127.0.0.1:*"],
        webOrigins: ["*"],
        ...(clientMappers.length > 0 ? { protocolMappers: clientMappers } : {}),
      },
    ],
    users: [
      {
        username: "demo",
        enabled: true,
        email: "demo@example.com",
        firstName: "Demo",
        lastName: "User",
        emailVerified: true,
        credentials: [{ type: "password", value: "demo", temporary: false }],
        realmRoles: ["user", "agent", "offline_access"],
        // Backs the per-claim mappers above.  Absent when the system declares
        // no claims beyond `id`/`email`, so those realms stay byte-identical.
        ...(Object.keys(demoAttributes).length > 0 ? { attributes: demoAttributes } : {}),
      },
      ...(seedsAdmin
        ? [
            {
              username: "demo-admin",
              enabled: true,
              email: "demo-admin@example.com",
              firstName: "Demo",
              lastName: "Admin",
              emailVerified: true,
              credentials: [{ type: "password", value: "demo-admin", temporary: false }],
              realmRoles: [
                "user",
                "agent",
                "offline_access",
                ...(grantsViaRealmRoles ? permissionStrings : []),
              ],
              ...(Object.keys(adminAttributes).length > 0 ? { attributes: adminAttributes } : {}),
            },
          ]
        : []),
      ...roleUsers,
      // The second demo tenant's user (`src/ir/util/demo-tenant.ts`), holding
      // no permission.
      ...(secondTenantClaims.length > 0
        ? [
            {
              username: DEMO_OTHER_USER,
              enabled: true,
              email: `${DEMO_OTHER_USER}@example.com`,
              firstName: "Demo",
              lastName: "Other",
              emailVerified: true,
              credentials: [{ type: "password", value: DEMO_OTHER_USER, temporary: false }],
              realmRoles: ["user", "offline_access"],
              attributes: {
                ...demoAttributes,
                ...Object.fromEntries(secondTenantClaims.map((c) => [c, [DEMO_OTHER_TENANT_ID]])),
              },
            },
          ]
        : []),
    ],
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** The storage-backed resources `d` wires whose storage compose runs as a
 *  fixed-address sidecar (`resourceSidecarUrl`): each joined to its env var,
 *  URL and sidecar service.  A rabbitmq storage that ALSO carries a channel
 *  transport boots without the `guest` account (broker auth, channels.md §7),
 *  so no guest URL is injected for it — that pairing is not a dev default. */
function sidecarResourceBindings(
  d: DeployableIR,
  sys: DeclaredSystemIR,
): { envVar: string; url: string; slug: string }[] {
  const transportStorages = channelTransportStorageNames(sys);
  const out: { envVar: string; url: string; slug: string }[] = [];
  for (const name of d.dataSourceNames) {
    const resource = sys.dataSources.find((r) => r.name === name);
    if (!resource?.storageName) continue;
    const isCache = cacheStoragesOf(sys, { dataSourceNames: [resource.name] }).length > 0;
    if (resource.kind !== "mailer" && resource.kind !== "queue" && !isCache) continue;
    const storage = sys.storages.find((s) => s.name === resource.storageName);
    if (!storage) continue;
    // A cache on a redis storage that also carries a channel transport dials
    // the transport's password-locked valkey with its credential.
    const sharedValkey = isCache && storage.type === "redis" && transportStorages.has(storage.name);
    if (transportStorages.has(storage.name) && !sharedValkey) continue;
    const url = sharedValkey
      ? `redis://:${devPassword(storage.name)}@${serviceSlug(storage.name)}:6379`
      : resourceSidecarUrl(storage.type, storage.name);
    if (!url) continue;
    out.push({ envVar: resourceEnvUrlVar(resource.name), url, slug: serviceSlug(storage.name) });
  }
  return out;
}

/** The object-store resources `d` wires on an `s3` storage that compose runs
 *  as its MinIO sidecar (no `endpoint` declared): each joined to its endpoint
 *  env var, the sidecar URL and the sidecar service. */
function s3SidecarBindings(
  d: DeployableIR,
  sys: DeclaredSystemIR,
): { envVar: string; url: string; slug: string }[] {
  const out: { envVar: string; url: string; slug: string }[] = [];
  for (const name of d.dataSourceNames) {
    const resource = sys.dataSources.find((r) => r.name === name);
    if (resource?.kind !== "objectStore" || !resource.storageName) continue;
    const storage = sys.storages.find((s) => s.name === resource.storageName);
    if (storage?.type !== "s3" || s3DeclaredEndpoint(storage)) continue;
    out.push({
      envVar: resourceEnvEndpointVar(resource.name),
      url: s3SidecarEndpoint(storage.name),
      slug: serviceSlug(storage.name),
    });
  }
  return out;
}

/** The `endpoint` an `s3` storage declares in its config, if any — then it
 *  is not the dev sidecar's to serve. */
function s3DeclaredEndpoint(storage: StorageIR): string | undefined {
  const entry = storage.config?.find((c) => c.key === "endpoint");
  return entry?.value.kind === "string" ? entry.value.value : undefined;
}

/** The bucket an `s3` storage's sidecar creates before it reports healthy. */
function s3Bucket(storage: StorageIR): string | undefined {
  const entry = storage.config?.find((c) => c.key === "bucket");
  return entry?.value.kind === "string" ? entry.value.value : undefined;
}

/** Dev-compose sidecar services derived from `sys.storages`.  One per
 *  object-store / queue storage, named by its slug; returns the service
 *  blocks (each a string[] of lines) and any named volumes they need. */
function renderStorageSidecars(sys: DeclaredSystemIR): { services: string[][]; volumes: string[] } {
  const services: string[][] = [];
  const volumes: string[] = [];
  // Broker transports (channels.md; M-T4.4): a redis-type storage
  // that backs a channelSource some deployable actually wires gets a Valkey
  // sidecar — valkey/valkey (BSD-3, redis-wire-compatible) rather than the
  // relicensed redis: images (design §6a).
  const transportStorages = channelTransportStorageNames(sys);
  // A redis storage a wired `kind: cache` resource reads through gets the
  // same Valkey image, without a password: it holds only cache entries.
  const wired = new Set(sys.deployables.flatMap((d) => d.dataSourceNames));
  const cacheStorages = new Set(
    sys.dataSources
      .filter(
        (r) => wired.has(r.name) && cacheStoragesOf(sys, { dataSourceNames: [r.name] }).length > 0,
      )
      .map((r) => r.storageName),
  );
  for (const s of sys.storages) {
    const slug = serviceSlug(s.name);
    if (s.type === "redis" && !transportStorages.has(s.name) && cacheStorages.has(s.name)) {
      services.push([
        `${slug}:`,
        `  image: valkey/valkey:8-alpine`,
        `  healthcheck:`,
        `    test: ["CMD", "valkey-cli", "ping"]`,
        `    interval: 5s`,
        `    timeout: 5s`,
        `    retries: 10`,
      ]);
      continue;
    }
    if (s.type === "redis" && transportStorages.has(s.name)) {
      // Broker auth (design §7): `requirepass` locks the
      // sidecar to the single v1 credential the wired deployables carry in
      // their `redis://:<pass>@…` URL (ACL-per-service deferred).
      const pass = devPassword(s.name);
      services.push([
        `${slug}:`,
        `  image: valkey/valkey:8-alpine`,
        `  command: ["valkey-server", "--requirepass", ${JSON.stringify(pass)}]`,
        `  healthcheck:`,
        `    test: ["CMD", "valkey-cli", "-a", ${JSON.stringify(pass)}, "ping"]`,
        `    interval: 5s`,
        `    timeout: 5s`,
        `    retries: 10`,
      ]);
    } else if (s.type === "rabbitmq" && transportStorages.has(s.name)) {
      // Official rabbitmq image (MPL 2.0 — design §6a); the management
      // variant so operators (and the e2e DLQ probe) get rabbitmqadmin.
      // Broker auth (§7): the mounted `load_definitions` file provisions
      // the `loom` vhost + one user per deployable with permissions scoped
      // to its compiler-known exchanges/queues — and loading definitions
      // also suppresses the image's default open `guest` account.
      services.push([
        `${slug}:`,
        `  image: rabbitmq:4-management-alpine`,
        `  volumes:`,
        `    - ./broker-init/${slug}.conf:${RABBIT_DEFINITIONS_MOUNT.confPath}:ro`,
        `    - ./broker-init/${slug}-definitions.json:${RABBIT_DEFINITIONS_MOUNT.definitionsPath}:ro`,
        `  healthcheck:`,
        `    test: ["CMD", "rabbitmq-diagnostics", "-q", "ping"]`,
        `    interval: 5s`,
        `    timeout: 10s`,
        `    retries: 15`,
      ]);
    } else if (s.type === "kafka" && transportStorages.has(s.name)) {
      // Official apache/kafka image (Apache 2.0, single-node KRaft — design
      // §6a: never bitnami, whose free tags are frozen/legacy).  The env
      // block is the minimal combined broker+controller config with the
      // in-network advertised listener (the default config advertises
      // localhost, unreachable from sibling containers).
      //
      // Broker auth (design §7): the CLIENT listener the
      // deployables connect to runs SASL/PLAIN (one `user_<name>` per wired
      // deployable in the JAAS line, matching the `kafka://user:pass@…`
      // URLs); inter-broker + healthcheck stay on the loopback-reachable
      // PLAINTEXT listener, the controller on its own.  Topic ACLs are
      // deferred (no authorizer — authenticated principals share the
      // broker), same rationale as redis's single credential.
      services.push([
        `${slug}:`,
        `  image: apache/kafka:4.1.0`,
        `  environment:`,
        `    KAFKA_NODE_ID: 1`,
        `    KAFKA_PROCESS_ROLES: broker,controller`,
        `    KAFKA_LISTENERS: CLIENT://:9092,PLAINTEXT://:9094,CONTROLLER://:9093`,
        `    KAFKA_ADVERTISED_LISTENERS: CLIENT://${slug}:9092,PLAINTEXT://${slug}:9094`,
        `    KAFKA_CONTROLLER_LISTENER_NAMES: CONTROLLER`,
        `    KAFKA_CONTROLLER_QUORUM_VOTERS: 1@${slug}:9093`,
        `    KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: "CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT,CLIENT:SASL_PLAINTEXT"`,
        `    KAFKA_INTER_BROKER_LISTENER_NAME: PLAINTEXT`,
        `    KAFKA_LISTENER_NAME_CLIENT_SASL_ENABLED_MECHANISMS: PLAIN`,
        `    KAFKA_LISTENER_NAME_CLIENT_PLAIN_SASL_JAAS_CONFIG: ${JSON.stringify(kafkaJaasConfig(sys, s.name))}`,
        `    KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1`,
        `    KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 1`,
        `    KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 1`,
        `    KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: 0`,
        // Auto-created topics get 3 partitions so a deployable's replicas
        // actually share the group (1 partition would idle all but one) —
        // per-key ordering rides the partition key, not the count.
        `    KAFKA_NUM_PARTITIONS: 3`,
        `  healthcheck:`,
        `    test: ["CMD", "/opt/kafka/bin/kafka-broker-api-versions.sh", "--bootstrap-server", "localhost:9094"]`,
        `    interval: 5s`,
        `    timeout: 10s`,
        `    retries: 15`,
      ]);
    } else if (s.type === "s3") {
      if (s3DeclaredEndpoint(s)) continue;
      const volume = `${slug}-data`;
      const bucket = s3Bucket(s);
      volumes.push(volume);
      services.push([
        `${slug}:`,
        // Chainguard's build, NOT minio/minio or quay.io/minio/minio: MinIO
        // stopped publishing public images, both of those answer an anonymous
        // pull with 401/denied, and a failed pull aborts the whole
        // `docker compose up` — taking the OTHER services' pulls down with it
        // ("postgres … Interrupted"). The entrypoint is `minio`, so the
        // `server …` command below is unchanged.
        `  image: cgr.dev/chainguard/minio:latest`,
        // MinIO creates no bucket on its own: the server starts in the
        // background, the image's own \`mc\` creates the storage's bucket,
        // and the healthcheck answers only once that bucket exists.
        `  entrypoint: ["sh", "-c"]`,
        `  command:`,
        `    - >-`,
        `      minio server /data --console-address :9001 &`,
        `      until mc alias set local http://localhost:${S3_DEV_SIDECAR.port} ${S3_DEV_SIDECAR.accessKey} ${S3_DEV_SIDECAR.secretKey} >/dev/null 2>&1; do sleep 1; done;`,
        ...(bucket ? [`      mc mb --ignore-existing local/${bucket};`] : []),
        `      wait`,
        `  environment:`,
        `    MINIO_ROOT_USER: ${S3_DEV_SIDECAR.accessKey}`,
        `    MINIO_ROOT_PASSWORD: ${S3_DEV_SIDECAR.secretKey}`,
        `  volumes:`,
        `    - ${volume}:/data`,
        `  healthcheck:`,
        `    test: ["CMD-SHELL", ${JSON.stringify(bucket ? `mc ls local/${bucket} >/dev/null 2>&1` : "mc ready local >/dev/null 2>&1")}]`,
        `    interval: 2s`,
        `    timeout: 5s`,
        `    retries: 30`,
      ]);
    } else if (s.type === "rabbitmq") {
      services.push([
        `${slug}:`,
        `  image: rabbitmq:3-management`,
        `  environment:`,
        `    RABBITMQ_DEFAULT_USER: guest`,
        `    RABBITMQ_DEFAULT_PASS: guest`,
      ]);
    } else if (s.type === "smtp") {
      // Dev SMTP catch-all: Mailpit exposes a real SMTP endpoint on :1025
      // and a queryable web/HTTP inbox on :8025 (no credentials needed).
      // `ses`/`sendgrid` are cloud SaaS — env-configured, no sidecar.
      services.push([
        `${slug}:`,
        `  image: axllent/mailpit:latest`,
        `  environment:`,
        `    MP_SMTP_AUTH_ACCEPT_ANY: 1`,
        `    MP_SMTP_AUTH_ALLOW_INSECURE: 1`,
      ]);
    }
  }
  return { services, volumes };
}

/** The databases the compose stack provisions — every database of every
 *  backend deployable (`systemDatabases`). */
function dbInitDatabases(sys: DeclaredSystemIR): string[] {
  return systemDatabases(sys);
}

/** `db-init/00-create-databases.sql` — IDEMPOTENT by construction (B-26).
 *
 *  Postgres runs `docker-entrypoint-initdb.d` only when the data volume is
 *  EMPTY, so a plain `CREATE DATABASE` list created exactly the databases of
 *  the deployables that existed at the first `up`.  A deployable added in a
 *  later generation then crash-looped on `database "<slug>" does not exist`
 *  with nothing in the generate output to say why.  Each statement is now a
 *  `SELECT 'CREATE DATABASE …' WHERE NOT EXISTS (…) \gexec`, so the same file
 *  is safe to run on every `up` — which the compose `db-bootstrap` one-shot
 *  does ({@link renderDbBootstrapService}) — and still runs unchanged on a
 *  fresh volume (the entrypoint feeds it to `psql`, which executes `\gexec`). */
function renderDbInit(sys: DeclaredSystemIR): string {
  const lines: string[] = [
    "-- Auto-generated.",
    "-- Idempotent: runs on a fresh volume (docker-entrypoint-initdb.d) AND on",
    "-- every `docker compose up` (the db-bootstrap service), so a deployable",
    "-- added in a later generation still gets its database.",
  ];
  // The name is quoted: a deployable may be named after a word Postgres
  // reserves (`user`, `order`), which it refuses bare.
  for (const slug of dbInitDatabases(sys)) {
    lines.push(
      `SELECT 'CREATE DATABASE "${slug}"' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${slug}')\\gexec`,
    );
  }
  // A backend with a separate runtime role (`RUNTIME_DB_ROLE` in its compose
  // env) gets that role: it logs in, may connect to its database, and owns
  // nothing.  Its table privileges are granted by the migrator after each
  // migrate, so a table a later generation adds is covered too.
  for (const d of sys.deployables) {
    const dbs = databasesOf(sys, d);
    if (dbs.length === 0 || !d.platform) continue;
    const role = platformFor(d.platform)
      .composeService({
        deployable: d,
        sys: deployableView(sys, d),
        slug: serviceSlug(d.name),
      })
      .env.find(([k]) => k === "RUNTIME_DB_ROLE")?.[1];
    if (role === undefined) continue;
    lines.push(
      `SELECT 'CREATE ROLE "${role}" LOGIN PASSWORD ''${role}''' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}')\\gexec`,
      ...dbs.map((db) => `SELECT 'GRANT CONNECT ON DATABASE "${db.name}" TO "${role}"'\\gexec`),
    );
  }
  return lines.join("\n") + "\n";
}

/** Compose service name of the database bootstrap one-shot. Hyphenated, so it
 *  can never collide with a deployable's (underscored) service slug. */
const DB_BOOTSTRAP_SERVICE = "db-bootstrap";

/** True when the stack has any database to provision. */
function hasDbBootstrap(sys: DeclaredSystemIR): boolean {
  return dbInitDatabases(sys).length > 0;
}

/** The `db-bootstrap` one-shot (B-26): re-applies the idempotent
 *  `db-init/00-create-databases.sql` on EVERY `up`, so an existing volume
 *  gains the database of a deployable added since it was created.  Every
 *  database-backed service waits on it with `service_completed_successfully`.
 *
 *  It connects over TCP (`-h db`) and waits for `pg_isready` there first:
 *  during the image's first-boot init the server listens on the unix socket
 *  only, which the `db` healthcheck can already see — so waiting on TCP is
 *  what orders this after the initdb run instead of racing it. */
function renderDbBootstrapService(): string[] {
  return [
    `${DB_BOOTSTRAP_SERVICE}:`,
    `  image: ${POSTGRES_IMAGE}`,
    "  depends_on:",
    "    db:",
    "      condition: service_healthy",
    "  environment:",
    "    PGHOST: db",
    "    PGUSER: postgres",
    "    PGPASSWORD: postgres",
    "  volumes:",
    "    - ./db-init:/db-init:ro",
    "  entrypoint:",
    "    - sh",
    "    - -c",
    "    - until pg_isready -q; do sleep 1; done; psql -v ON_ERROR_STOP=1 -d postgres -f /db-init/00-create-databases.sql",
    '  restart: "no"',
  ];
}

type DependsOnCondition = "service_started" | "service_healthy" | "service_completed_successfully";

/** Rank of a `depends_on` condition: waiting for health or completion is
 *  stricter than waiting for start. */
function dependsOnStrictness(c: DependsOnCondition): number {
  return c === "service_started" ? 0 : 1;
}

function renderDeployableService(d: DeployableIR, sys: DeclaredSystemIR): string[] {
  const slug = serviceSlug(d.name);
  const platform = platformFor(d.platform);
  const shape = platform.composeService({ deployable: d, sys: deployableView(sys, d), slug });
  // Point an `auth: required` backend at the bundled dev Keycloak
  // (D-AUTH-OIDC §4.2).  These env vars satisfy the OIDC verifier's
  // `env(...)`-bound issuer/client; production overrides them.
  const oidc = !!(d.auth?.required && bundlesKeycloak(sys));
  // Broker bindings (channels.md; M-T4.4): the deployable's wired
  // redis-bound channelSources — each injects its `CHANNEL_<NAME>_URL`
  // env below and orders startup after the Valkey sidecar's healthcheck.
  const brokerBindings = brokerChannelBindings(d, sys);
  const brokerServices = [...new Set(brokerBindings.map((b) => serviceSlug(b.storageName)))];
  // In-system typed api bindings (M-T4.8): each wired `resource { kind: api,
  // use: <Api> }` resolves to the sibling deployable that serves it.  The
  // address is DERIVED — service slug + that platform's container port — so
  // no `baseUrl` is authored and a deployable rename can't silently rot it.
  const apiBindings = apiResourceBindings(d, sys).map((b) => {
    const targetSlug = serviceSlug(b.server.name);
    const targetPort = platformFor(b.server.platform).composeService({
      deployable: b.server,
      sys: deployableView(sys, b.server),
      slug: targetSlug,
    }).internalPort;
    return {
      envVar: resourceEnvUrlVar(b.resource.name),
      url: `http://${targetSlug}:${targetPort}`,
      slug: targetSlug,
    };
  });
  const apiServices = [...new Set(apiBindings.map((b) => b.slug))];
  // Sidecar-backed resources (H-27): a wired `resource { kind: mailer|queue,
  // use: <storage> }` dials the STORAGE's compose service — the resource name
  // is no host.  The URL comes from the same helper the emitted clients bake
  // as their fallback, injected here so the stack never leans on it.
  const sidecarBindings = sidecarResourceBindings(d, sys);
  const sidecarServices = [...new Set(sidecarBindings.map((b) => b.slug))];
  const s3Bindings = s3SidecarBindings(d, sys);
  const s3Services = [...new Set(s3Bindings.map((b) => b.slug))];
  const lines: string[] = [];
  lines.push(`${slug}:`);
  lines.push(`  build: ./${slug}`);
  // Restart policy (eval item #24): `depends_on: … service_healthy` only
  // orders the FIRST `up`; a backend whose boot migration exhausts its
  // DB-connect retry (`BOOT_DB_RETRY`), or that crashes later, must come back
  // on its own instead of leaving the stack half-dead.  `unless-stopped`, not
  // `always`, so a deliberate `docker compose stop` stays stopped.
  lines.push(`  restart: unless-stopped`);
  // One map keyed by compose service: every dependency source adds through
  // `addDependency`, so a service reached by two routes (an api it calls
  // AND a sidecar it shares, say) still renders ONE `depends_on` key —
  // duplicate YAML keys are invalid.  When two sources disagree on the
  // condition the stricter wins: `service_healthy` and
  // `service_completed_successfully` beat `service_started`.
  const dependsOn = new Map<string, DependsOnCondition>();
  const addDependency = (service: string, condition: DependsOnCondition): void => {
    const prior = dependsOn.get(service);
    if (!prior || dependsOnStrictness(condition) > dependsOnStrictness(prior)) {
      dependsOn.set(service, condition);
    }
  };
  if (shape.dependsOnDb) {
    addDependency("db", "service_healthy");
    // The service's own database may be new on this volume.
    if (hasDbBootstrap(sys)) addDependency(DB_BOOTSTRAP_SERVICE, "service_completed_successfully");
  }
  if (oidc) addDependency("keycloak", "service_started");
  for (const svc of brokerServices) addDependency(svc, "service_healthy");
  // Wait for the called service's own healthcheck: a caller that boots
  // first would otherwise fail its first remote call with ECONNREFUSED.
  for (const svc of apiServices) addDependency(svc, "service_healthy");
  // Mailpit / the guest rabbitmq sidecar carry no healthcheck; ordering
  // after start is all compose can offer (the clients connect lazily).
  for (const svc of sidecarServices) addDependency(svc, "service_started");
  // The MinIO sidecar reports healthy only once its bucket exists.
  for (const svc of s3Services) addDependency(svc, "service_healthy");
  for (const name of shape.awaits ?? []) addDependency(serviceSlug(name), "service_healthy");
  if (dependsOn.size > 0) {
    lines.push(`  depends_on:`);
    for (const [service, condition] of dependsOn) {
      lines.push(`    ${service}:`);
      lines.push(`      condition: ${condition}`);
    }
  }
  if (oidc && keycloakHost(sys) === "host.docker.internal") {
    // The backend reaches Keycloak (JWKS / token exchange) via the same
    // host-reachable address the browser uses for redirects.
    lines.push(`  extra_hosts:`);
    lines.push(`    - "host.docker.internal:host-gateway"`);
  }
  const environmentAt = lines.length;
  lines.push(`  environment:`);
  for (const [k, v] of shape.env) lines.push(`    ${k}: ${JSON.stringify(v)}`);
  // Deliberately NO `TEST_RESET` here (finding H-30).  The dev-only
  // state reset (`src/util/test-reset.ts`) truncates every table, and this
  // stack publishes the api on 0.0.0.0 — enabling it from the default compose
  // file made one unauthenticated curl erase a dev database.  A harness that
  // wants it opts in in its OWN environment/override, with a token.
  for (const b of brokerBindings) {
    // Credentialed URL (§7): the deployable's own broker
    // identity rides the URL — the one seam every driver already consumes,
    // and the value the k8s chart classifies as a secret.
    lines.push(
      `    ${b.envVar}: ${JSON.stringify(brokerUrl(b, d.name, serviceSlug(b.storageName)))}`,
    );
  }
  // Derived in-system api addresses (M-T4.8).  Same seam the emitted client
  // reads (`resourceEnvUrlVar`), so compose and the generated code cannot
  // disagree about the variable name.
  for (const b of apiBindings) {
    lines.push(`    ${b.envVar}: ${JSON.stringify(b.url)}`);
  }
  for (const b of sidecarBindings) {
    lines.push(`    ${b.envVar}: ${JSON.stringify(b.url)}`);
  }
  for (const b of s3Bindings) {
    lines.push(`    ${b.envVar}: ${JSON.stringify(b.url)}`);
  }
  // Adapter settings (target-language.md §10) pass through from the host's
  // environment: a value is the deployment's, never the model's.  A required
  // one left unset stops the service at boot, naming it.
  if (!platform.isFrontend) {
    for (const b of portBinding(sys, d)) {
      if (b.adapters.length !== 1) continue;
      for (const st of adapterSettings(b.adapters[0]!)) {
        lines.push(`    ${st.env}: \${${st.env}${st.optional ? ":-" : ""}}`);
      }
    }
    if (portBinding(sys, d).length > 0) {
      const allow = RUNTIME_ENV.outsideFetchAllow;
      lines.push(`    ${allow}: \${${allow}:-}`);
    }
  }
  if (s3Bindings.length > 0) {
    // The sidecar's dev credentials, under the names every S3 SDK reads.
    lines.push(`    AWS_ACCESS_KEY_ID: ${JSON.stringify(S3_DEV_SIDECAR.accessKey)}`);
    lines.push(`    AWS_SECRET_ACCESS_KEY: ${JSON.stringify(S3_DEV_SIDECAR.secretKey)}`);
    lines.push(`    AWS_REGION: ${JSON.stringify(S3_DEV_SIDECAR.region)}`);
  }
  // CORS allowlist for a backend that a separate-origin frontend may call:
  // pin it to the frontend origins the topology declares (the generator knows
  // their host ports), so the backend restricts cross-origin access to exactly
  // those instead of a wildcard.  Frontend-only deployables serve no API, so
  // they get no allowlist; a system with no frontend leaves it unset (the
  // backend then applies its own auth-aware fallback).
  // A contract-class backend reads neither variable: it sends no
  // security headers, sets no cookies and answers no cross-origin preflight.
  if (
    !platform.isFrontend &&
    !platform.facts.gathersWebDeployables &&
    !platform.facts.servesContractOnly
  ) {
    // This stack serves plain http on localhost, so the backend neither sends
    // Strict-Transport-Security nor marks its OIDC cookies Secure.  Every other
    // deployment (the k8s chart, a bare `docker run`) keeps the TLS default.
    lines.push(`    ${SECURE_TRANSPORT_ENV}: "false"`);
    const origins = frontendOrigins(sys);
    if (origins.length > 0) {
      lines.push(`    CORS_ORIGIN: ${JSON.stringify(origins.join(","))}`);
    }
  }
  // The operations surfaces' token: the same development value the mounted
  // Prometheus config sends (`renderPrometheusConfig`).
  if (answersScrapeToken(d)) {
    lines.push(`    ${RUNTIME_ENV.scrapeToken}: ${JSON.stringify(DEV_SCRAPE_TOKEN)}`);
  }
  // NOTE: the OpenTelemetry export env (`OTEL_EXPORTER_OTLP_ENDPOINT` /
  // `OTEL_SERVICE_NAME`) is NOT set here — it lives in the observability
  // overlay next to the collector it points at (`renderObsOverlayCompose`).
  // The emitted tracing init treats an unset endpoint as "create spans so
  // trace_id rides the logs, never export", so the lean stack stays quiet
  // instead of retrying against a collector nobody started.
  // Same-origin proxy target for a vite-served frontend.  Its bundle fetches
  // `/api` relative, and `vite preview` proxies that to the backend — but
  // inside the compose network the backend is its SERVICE name (not the
  // host's `localhost`), so point the preview proxy at `http://<svc>:<port>`.
  // (Local `vite dev` falls back to the baked localhost target in vite.config.)
  if (shape.injectsApiProxyTarget && d.targetName) {
    const target = sys.deployables.find((t) => t.name === d.targetName);
    if (target) {
      const targetSlug = serviceSlug(target.name);
      const targetPort = platformFor(target.platform).composeService({
        deployable: target,
        sys: deployableView(sys, target),
        slug: targetSlug,
      }).internalPort;
      lines.push(
        `    VITE_API_PROXY_TARGET: ${JSON.stringify(`http://${targetSlug}:${targetPort}`)}`,
      );
    }
  }
  if (oidc) {
    const kc = keycloakConfig(sys);
    lines.push(`    OIDC_ISSUER: ${JSON.stringify(kc.issuer)}`);
    lines.push(`    OIDC_CLIENT_ID: ${JSON.stringify(kc.clientId)}`);
    // An audience read from the environment is required at boot.  The realm
    // mints the client id into `aud` for exactly this case (the audience
    // mapper in `renderKeycloakRealm`); every backend reads `OIDC_AUDIENCE`
    // ahead of the declared variable, so this one name covers any env name.
    if (sys.auth?.oidc.audience?.kind === "env") {
      lines.push(`    OIDC_AUDIENCE: ${JSON.stringify(kc.clientId)}`);
    }
    lines.push(
      `    OIDC_REDIRECT_URI: ${JSON.stringify(`http://localhost:${d.port}${AUTH_BASE_PATH}/callback`)}`,
    );
    // Where the browser lands AFTER a successful token exchange.
    //
    // The callback runs on the API origin, and the generated handshake's
    // fallback is `process.env.OIDC_POST_LOGIN_REDIRECT ?? "/"` — so with
    // nothing set, logging in redirected the user to the API root, which
    // answers `{"status":404,"detail":"no route for GET /"}`.  The user signs
    // in successfully and lands on a 404 (F-024).
    //
    // The frontend's host origin is known right here: it is the deployable
    // that `targets:` this backend.  Only set when exactly one does — with two
    // frontends on one API there is no single "the app", and picking one
    // silently would be a worse answer than the operator picking it; the
    // comment names the choice so the compose file stays self-explaining.
    const uiHosts = sys.deployables.filter(
      (t) => t.targetName === d.name && platformFor(t.platform).mountsUi,
    );
    // Where a sign-in may return to (src/util/return-to.ts): the frontends
    // that started it.  Each sign-in link sends the page it left, so the user
    // lands back there; POST_LOGIN is only the fallback.
    const returnTo = signInFrontDoors(sys, d).map((f) => `http://localhost:${f.port}`);
    if (returnTo.length > 0) {
      lines.push(`    ${RETURN_ORIGINS_ENV}: ${JSON.stringify(returnTo.join(","))}`);
    }
    if (uiHosts.length === 1) {
      lines.push(
        `    OIDC_POST_LOGIN_REDIRECT: ${JSON.stringify(`http://localhost:${uiHosts[0]!.port}/`)}`,
      );
    } else if (uiHosts.length > 1) {
      lines.push(
        `    # OIDC_POST_LOGIN_REDIRECT: ${uiHosts.map((u) => `http://localhost:${u.port}/`).join(" | ")}`,
      );
      lines.push(
        `    #   ^ ${uiHosts.length} frontends target this api; pick one, or login lands on the api root.`,
      );
    }
    // The demo tenant's registry row (#26) ships in its own seed dataset,
    // which — like every non-`default` dataset — runs only when SEED_DATA
    // names it.  This dev compose opts the registry's host in, so the realm's
    // demo user logs in to a tenant that exists; a production deploy that
    // does not set it never inserts one.
    const hostsDemoTenant = sys.subdomains.some((m) =>
      m.contexts.some(
        (c) =>
          d.contextNames.includes(c.name) && c.seeds.some((s) => s.dataset === DEMO_TENANT_DATASET),
      ),
    );
    if (hostsDemoTenant)
      lines.push(`    ${RUNTIME_ENV.seed}: ${JSON.stringify(DEMO_TENANT_DATASET)}`);
  }
  // A service with no environment (a gateway) carries no empty key.
  if (lines.length === environmentAt + 1) lines.splice(environmentAt, 1);
  lines.push(`  ports:`);
  lines.push(`    - "${d.port}:${shape.internalPort}"`);
  // The healthcheck command runs *inside* the container, so it
  // targets `internalPort` (where the service listens), not `d.port`
  // (the external host mapping).  The two often differ — e.g. when a
  // second .NET deployable picks an alternate host port to avoid
  // colliding with the first.  Without this comment a reader scanning
  // `8081:8080` then `localhost:8080` does a double-take.
  const ops = platform.operations;
  lines.push(`  healthcheck:`);
  lines.push(
    `    test: [${ops
      .healthcheck(shape.internalPort, healthPath(sys, d, ops.health.compose))
      .map((c) => JSON.stringify(c))
      .join(", ")}]`,
  );
  lines.push(`    interval: 5s`);
  lines.push(`    timeout: 3s`);
  lines.push(`    retries: 10`);
  // A backend that warms the issuer's JWKS synchronously BEFORE it serves
  // `/health` (so tokens verify from the first request — no cold-cache 401
  // window) blocks boot on the IdP's own boot/realm-import, so its healthcheck
  // gets the start grace its `oidcStartGraceSeconds` fact names under compose
  // `--wait`; the fetch degrades gracefully if the budget runs out.
  const startGrace = factsFor(d.platform)?.oidcStartGraceSeconds;
  if (oidc && startGrace !== undefined) {
    lines.push(`    start_period: ${startGrace}s`);
  }
  return lines;
}

/** Keycloak's `jsonType.label` for a declared claim's Loom type.  Keycloak
 *  types the claim value from this; getting it wrong makes a numeric claim
 *  arrive as a string (and an int comparison in a gate silently false). */
const ZERO_GUID = "00000000-0000-0000-0000-000000000000";

/** The seeded demo value of a non-authority claim, shaped like its declared
 *  type.  An `X id` / `guid` claim is a UUID, all zeros, since a `demo-agent-id` string fails every backend's
 *  id parse (and the .NET/java UUID-backed id types outright); a numeric claim
 *  is `0` and a `bool` claim `false`, because Keycloak types the claim from the
 *  mapper's `jsonType.label` and a non-numeric seed is dropped from the token.
 *  Every TYPED claim must decode on all five backends: the .NET / java
 *  verifiers decode typed claims (D16) and reject a token whose REQUIRED typed
 *  claim does not decode, so a `demo-since` datetime would 401 the demo user.
 *  Hence a fixed ISO-8601 instant for `datetime`, `"0"` for `decimal`/`money`,
 *  an enum's first member, and a list claim seeded with ONE valid element of
 *  its element type (it rides a `multivalued` mapper).  Only a `string` (or
 *  an unmodelled shape) keeps the obviously-synthetic `demo-<kebab-name>`. */
function demoClaimValue(f: FieldIR, sys: DeclaredSystemIR): string {
  const synthetic = `demo-${f.name.replace(/([A-Z])/g, (c: string) => `-${c.toLowerCase()}`)}`;
  const seed = (t: TypeIR): string => {
    switch (t.kind) {
      case "optional":
        return seed(t.inner);
      case "array":
        return seed(t.element);
      case "id":
        return ZERO_GUID;
      case "enum":
        return enumFirstMember(sys, t) ?? synthetic;
      case "primitive":
        switch (t.name) {
          case "guid":
            return ZERO_GUID;
          case "int":
          case "long":
          case "decimal":
          case "money":
            return "0";
          case "bool":
            return "false";
          case "datetime":
            return DEMO_CLAIM_INSTANT;
          case "date":
            return DEMO_CLAIM_INSTANT.slice(0, 10);
          default:
            return synthetic;
        }
      default:
        return synthetic;
    }
  };
  return seed(f.type);
}

/** The fixed instant a `datetime` claim is seeded with — ISO-8601 UTC, which
 *  every backend's verifier decodes. */
const DEMO_CLAIM_INSTANT = "2026-01-01T00:00:00Z";

/** The first declared member of an enum a claim names: of the context it says, or of
 *  the root, which every context holds. */
function enumFirstMember(
  sys: DeclaredSystemIR,
  { name, context }: Extract<TypeIR, { kind: "enum" }>,
): string | undefined {
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      if (context !== undefined && ctx.name !== context) continue;
      const e = ctx.enums.find((x) => x.name === name);
      if (e) return e.values[0];
    }
  }
  return undefined;
}

/** The realm's declarative user profile (Keycloak 24+): Keycloak's own default
 *  profile — the four built-in attributes, restated because a realm-import
 *  `kc.user.profile.config` REPLACES the default — plus
 *  `unmanagedAttributePolicy: ENABLED`, so claim attributes the profile does
 *  not declare survive an admin-console / admin-API edit instead of being
 *  dropped. */
const KEYCLOAK_USER_PROFILE = {
  attributes: [
    {
      name: "username",
      displayName: "${username}",
      validations: {
        length: { min: 3, max: 255 },
        "username-prohibited-characters": {},
        "up-username-not-idn-homograph": {},
      },
      permissions: { view: ["admin", "user"], edit: ["admin", "user"] },
      multivalued: false,
    },
    {
      name: "email",
      displayName: "${email}",
      validations: { email: {}, length: { max: 255 } },
      required: { roles: ["user"] },
      permissions: { view: ["admin", "user"], edit: ["admin", "user"] },
      multivalued: false,
    },
    {
      name: "firstName",
      displayName: "${firstName}",
      validations: { length: { max: 255 }, "person-name-prohibited-characters": {} },
      required: { roles: ["user"] },
      permissions: { view: ["admin", "user"], edit: ["admin", "user"] },
      multivalued: false,
    },
    {
      name: "lastName",
      displayName: "${lastName}",
      validations: { length: { max: 255 }, "person-name-prohibited-characters": {} },
      required: { roles: ["user"] },
      permissions: { view: ["admin", "user"], edit: ["admin", "user"] },
      multivalued: false,
    },
  ],
  groups: [
    {
      name: "user-metadata",
      displayHeader: "User metadata",
      displayDescription: "Attributes, which refer to user metadata",
    },
  ],
  unmanagedAttributePolicy: "ENABLED",
} as const;

function keycloakJsonType(t: TypeIR): string {
  const bare = t.kind === "optional" ? t.inner : t;
  const inner = bare.kind === "array" ? bare.element : bare;
  if (inner.kind === "primitive") {
    if (inner.name === "int") return "int";
    if (inner.name === "long") return "long";
    if (inner.name === "bool") return "boolean";
  }
  return "String";
}

/** The framework `d`'s ui is written for. */
function uiFrameworkOf(sys: Pick<EnrichedSystemIR, "uis">, d: DeployableIR): string | undefined {
  return sys.uis.find((u) => u.name === d.uiName)?.framework ?? d.uiFramework;
}

/** Whether a frozen generator renders `d`: its platform or its ui's framework
 *  is frozen. */
function isFrozenUi(sys: Pick<EnrichedSystemIR, "uis">, d: DeployableIR): boolean {
  return (
    platformFor(d.platform).facts.frozen || frameworkFacts(uiFrameworkOf(sys, d))?.frozen === true
  );
}
