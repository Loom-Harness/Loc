import { withLiveRuleTexts } from "../../../generator/_i18n/rule-text.js";
import { judgeHandWritten } from "../../../generator/typescript/hand-written.js";
import { NODE_FILES } from "../../../generator/typescript/layout.js";
import { deployableSecuresRows } from "../../../ir/plan/row-security.js";
import { databaseEnvs, databaseOf, databasesOf } from "../../../ir/util/databases.js";
// ---------------------------------------------------------------------------
// The shared Hono backend surface.  `makeHonoPlatform(pins)` builds the
// `PlatformSurface` over the TypeScript/Hono emitter in this directory;
// the registered package version (`../v5/`) owns the dep pins and calls
// it.  This directory holds no registered version of its own.
// ---------------------------------------------------------------------------

import type {
  PlatformAdapterDefaults,
  PlatformAdapters,
} from "../../../generator/_adapters/index.js";
import { RUNTIME_ENV } from "../../../util/runtime-wire-names.js";
import { serviceSlug } from "../../../util/service-slug.js";
import { TARGET_CAPABILITIES } from "../../../util/target-capabilities.js";
import {
  BACKEND_HEALTH,
  BROKER_BASELINE,
  BROKER_BASELINE_GAPS,
  MIGRATIONS_BASELINE,
  RESOURCES_BASELINE,
  SECURITY_BASELINE,
  wgetHealthcheck,
} from "../../operations.js";
import { backendEnvContract } from "../../operations-env.js";
import {
  type ComposeServiceShape,
  type PlatformSurface,
  STATIC_BUNDLE_FRAMEWORKS,
} from "../../surface.js";
import { TARGET_FACTS } from "../../target-facts.js";
import { drizzlePersistenceAdapterFor } from "./adapters/drizzle-persistence.js";
import { layeredStyleAdapter } from "./adapters/layered-style.js";
import { mikroOrmPersistenceAdapter } from "./adapters/mikroorm-persistence.js";
import { type BackendPins, generateTypeScriptForContexts } from "./emit.js";
import { renderNodeShell } from "./skeleton-shell/index.js";

/** Build the Hono `PlatformSurface` for a given dep-pin set.  The
 *  surface shape is identical across Hono package versions — only the
 *  `BACKEND_PINS` fed to the shared emitter differ — so each registered
 *  version passes its own `pins.ts` rather than copying the surface. */
export function makeHonoPlatform(pins: BackendPins): PlatformSurface {
  const drizzlePersistenceAdapter = drizzlePersistenceAdapterFor(pins);
  const surface: PlatformSurface = {
    name: "node",
    defaultPort: 3000,
    needsDb: true,
    mountsUi: false,
    isFrontend: false,
    // Static-asset host (static middleware): serves any static-bundle
    // framework.  D-PHOENIX-SURFACE.
    hostableFrameworks: STATIC_BUNDLE_FRAMEWORKS,
    capabilities: TARGET_CAPABILITIES.node,
    facts: TARGET_FACTS.node,
    skeletonShell: (input) => renderNodeShell(input, pins),
    judgeHandWritten,
    emitProject({
      contexts,
      deployable,
      sys,
      migrations,
      emitTrace,
      wholeHelpers,
      styleAdapter,
      sourcemap,
    }): Map<string, string> {
      // The package supplies its own pins to the shared emitter —
      // edge points package → shared, never the reverse.  The deployable's
      // resolved style adapter is forwarded straight through into the
      // generator's EmitCtx.
      return withLiveRuleTexts(true, () =>
        generateTypeScriptForContexts(
          contexts,
          pins,
          { deployable, sys, migrations, styleAdapter },
          { emitTrace, wholeHelpers, sourcemap },
        ),
      );
    },
    operations: {
      health: BACKEND_HEALTH,
      healthcheck: wgetHealthcheck,
      healthcheckBinaries: ["wget"],
      env: (args) =>
        backendEnvContract(
          args,
          surface.composeService({ ...args, slug: serviceSlug(args.deployable.name) }),
          // Unset, `/metrics` and `/openapi.json` refuse every request.
          [
            "NODE_ENV",
            RUNTIME_ENV.scrapeToken,
            // The drizzle adapter's pool; MikroORM keeps its own.
            ...(args.deployable.persistence === "mikroorm"
              ? []
              : [RUNTIME_ENV.dbPoolMax, RUNTIME_ENV.dbPoolTimeoutMs]),
            RUNTIME_ENV.maxBodyBytes,
            RUNTIME_ENV.maxUploadBytes,
            RUNTIME_ENV.outboxMaxAttempts,
            RUNTIME_ENV.deadLetterRetentionDays,
          ],
        ),
      listen: "dual-stack",
      log: { format: "loom-json", levelEnv: "LOG_LEVEL" },
      broker: BROKER_BASELINE,
      migrations: MIGRATIONS_BASELINE,
      security: SECURITY_BASELINE,
      resources: RESOURCES_BASELINE,
      gaps: BROKER_BASELINE_GAPS,
    },
    composeService({ slug, deployable, sys }): ComposeServiceShape {
      const database = databaseOf(sys, deployable)?.name ?? slug;
      // Two roles per database: the owner runs the migrations, the runtime
      // role owns nothing, so a REVOKE on an append-only table binds.  The
      // MikroORM adapter takes both too, and gets one here: it checks at the
      // start that its login is bound only under row-level security.
      const twoRoles =
        deployable.persistence !== "mikroorm" ||
        deployableSecuresRows(deployable.contextNames, sys);
      const runtimeRole = `${database}_runtime`;
      const dbEnv: Array<[string, string]> = twoRoles
        ? [
            ["DATABASE_URL", `postgres://${runtimeRole}:${runtimeRole}@db:5432/${database}`],
            ["MIGRATOR_DATABASE_URL", `postgres://postgres:postgres@db:5432/${database}`],
            ["RUNTIME_DB_ROLE", runtimeRole],
            // Each further database the deployable keeps state in, with the
            // same two roles.
            ...databasesOf(sys, deployable)
              .slice(1)
              .flatMap((extra): Array<[string, string]> => {
                const env = databaseEnvs(extra);
                return [
                  [env.url, `postgres://${runtimeRole}:${runtimeRole}@db:5432/${extra.name}`],
                  [env.migratorUrl, `postgres://postgres:postgres@db:5432/${extra.name}`],
                ];
              }),
          ]
        : [["DATABASE_URL", `postgres://postgres:postgres@db:5432/${database}`]];
      return {
        env: [
          ...dbEnv,
          // Runtime log-level knob (default info; overridable here / in k8s).
          ["LOG_LEVEL", "info"],
        ],
        dependsOnDb: true,
        // Compose healthcheck → /ready (DB-aware).  Sets the service
        // `healthy` only once the app can reach its DB, so dependent
        // services / smoke tests don't race the schema bootstrap.
        // /health stays for cheap liveness probing (k8s livenessProbe).
        internalPort: 3000,
      };
    },
    // hono (Node backend) — `drizzle` + `mikroorm` persistence + `layered` style.
    // Built lazily (see PlatformSurface jsdoc).
    adapters(): PlatformAdapters {
      const menu: PlatformAdapters = {
        persistence: {
          drizzle: drizzlePersistenceAdapter,
          mikroorm: mikroOrmPersistenceAdapter,
        },
        styles: {
          layered: layeredStyleAdapter,
        },
      };
      return menu;
    },
    adapterDefaults(): PlatformAdapterDefaults {
      return {
        persistence: { state: "drizzle", eventLog: "drizzle" },
        style: "layered",
      };
    },
    // (Node debug wiring) — moved verbatim from the old
    // `NodeLaunchTarget`-based `renderVsCodeLaunchJson` (src/system/
    // launch-config.ts) when the seam generalized to per-backend
    // `debugLaunch` (M26).  BYTE-IDENTICAL with the pre-M26 shape:
    // `test/system/sourcemap.test.ts`'s byte-identical gate covers node
    // output. Plain Node against the deployable's own `index.ts` with
    // `--enable-source-maps` — no `--experimental-strip-types`: the docker
    // image this project ships (`node:24-alpine`) has type-stripping
    // unflagged by default, so the config targets that runtime. A LOCAL
    // host Node older than 23.6 needs the flag added by hand; a host Node
    // older than 22.6 doesn't support stripping at all. Requires the
    // sibling `addTsExtensionsForNodeDebug` import rewrite
    // (src/generator/typescript/debug-imports.ts, applied in
    // src/platform/hono/shared/emit.ts) — both are gated on the same flag, so
    // they always ship together.
    debugLaunch({ deployable, slug }): Record<string, unknown> {
      return {
        type: "node",
        request: "launch",
        name: `Debug ${deployable.name} (node --enable-source-maps)`,
        program: `\${workspaceFolder}/${slug}/${NODE_FILES.hostIndex}`,
        cwd: `\${workspaceFolder}/${slug}`,
        runtimeArgs: ["--enable-source-maps"],
        outFiles: [`\${workspaceFolder}/${slug}/**/*.ts`],
        resolveSourceMapLocations: [`\${workspaceFolder}/${slug}/**`, "!**/node_modules/**"],
        skipFiles: ["<node_internals>/**"],
        console: "integratedTerminal",
      };
    },
  };
  return surface;
}
