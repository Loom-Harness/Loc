import type { FrontendContract } from "../../ir/contract/frontend-contract.js";
import type { DeployableIR, EnrichedBoundedContextIR, SystemIR } from "../../ir/types/loom-ir.js";
import type { MigrationsIR } from "../../ir/types/migrations-ir.js";
import type { StyleAdapter } from "../_adapters/index.js";
import type { LoadedPack } from "../_packs/loader.js";
import { loadPack, resolvePackDir } from "../_packs/loader-fs.js";
import { requireDesign } from "../_packs/require-design.js";
import type { SourceMapRecorder } from "../_trace/sourcemap.js";
import { generateVanillaElixirProject } from "./vanilla/index.js";

// ---------------------------------------------------------------------------
// Phoenix LiveView generator orchestrator.
//
// `generateElixirProject` is the single entry point called by the platform's
// `emitProject`.  `platform: elixir` generates Phoenix LiveView on plain
// Ecto/Phoenix, delegating straight to the `vanilla/` emit subtree.
//
// File layout (vanilla/):
//   lib/<app>/<ctx>/<agg>.ex                  — Ecto schema modules
//   lib/<app>/<ctx>/workflows/<wf>.ex          — workflow modules
//   lib/<app>/<ctx>.ex                         — context module
//   lib/<app>/repo.ex                          — Ecto.Repo
//   lib/<app>/application.ex                   — supervision tree
//   lib/<app>_web.ex                           — __using__ macro
//   lib/<app>_web/endpoint.ex                  — Phoenix.Endpoint
//   lib/<app>_web/router.ex                    — router
//   lib/<app>_web/components/layouts.ex        — layout components
//   config/config.exs, dev.exs, prod.exs, runtime.exs
//   priv/repo/migrations/<ts>_create_<table>.exs
//   priv/repo/seeds.exs
//   rel/env.sh.eex, rel/overlays/bin/server
//   mix.exs, .formatter.exs, Dockerfile, .dockerignore
// ---------------------------------------------------------------------------

export interface GenerateElixirArgs {
  contexts: EnrichedBoundedContextIR[];
  deployable: DeployableIR;
  sys: SystemIR;
  /** Forwarded to an embedded frontend bundle. */
  frontendContract?: FrontendContract;
  /** The migrations this deployable carries — its own chains
   *  (`src/ir/plan/migration-chains.ts`).  Empty or absent → the emitter is
   *  a no-op. */
  migrations?: MigrationsIR[];
  /** Compile-time --trace switch.  When true, the controllers emit a
   *  `wire_in` Logger.debug line at each CRUD action entry so the parsed
   *  `params` key set surfaces on the structured stream — mirroring Hono
   *  and .NET wire_in's intent. */
  emitTrace?: boolean;
  /** The deployable's resolved STYLE adapter (D-REALIZATION-AXES
   *  `application:` → the `layered` controller → context → repository
   *  surface).  The system orchestrator resolves it from
   *  `deployable.application` via `resolveStyle` and threads it in.
   *  Absent → falls back to the
   *  `layeredStyleAdapter`. */
  styleAdapter?: StyleAdapter;
  /** Generate-time source-map recorder (`--sourcemap`).  Threaded straight
   *  through to the vanilla orchestrator, which records whole-file
   *  construct regions as it places each per-aggregate/-workflow/-page
   *  artifact.  Absent → every recorder call is a no-op (see
   *  `SourceMapRecorder.file`). */
  sourcemap?: SourceMapRecorder;
  /** Translated catalogs from the translator tree (`ddd i18n`), keyed by locale
   *  tag.  Each is emitted as a gettext `.po` and its tag joins the runtime
   *  locale negotiation. */
  translations?: ReadonlyMap<string, Record<string, string>>;
}

/** The args the vanilla orchestrator receives — `GenerateElixirArgs` plus the
 *  loaded HEEx design pack.  The pack owns every design-vocabulary surface of
 *  the emitted project (core_components.ex, layouts, sidebar markup, theme
 *  tokens, and the assets pipeline: app.css / app.js / tailwind.config.js /
 *  assets/package.json); the generator prepares the VMs and renders through
 *  `pack.render(...)` — the same walker-prepares/pack-owns split the JSX-family
 *  frontends use. */
export type GenerateVanillaElixirArgs = GenerateElixirArgs & { pack: LoadedPack };

export function generateElixirProject(args: GenerateElixirArgs): Map<string, string> {
  // Resolve the deployable's `design:` to its HEEx pack — same two-line seam
  // as the JSX-family generators (react/index.ts etc.).  Lowering qualifies
  // the declared field (`coreComponents@v3`).
  const pack = loadPack(
    resolvePackDir(
      requireDesign({ deployable: args.deployable.name, design: args.deployable.design }),
      args.deployable.designBaseDir,
    ),
  );
  return generateVanillaElixirProject({ ...args, pack });
}
