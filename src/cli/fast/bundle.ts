// Bundles a planned run from the emission in memory: nothing generated is
// written to disk but the bundle itself, which goes beside the installed
// packages so its bare imports resolve there.

import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { TestRunPlan } from "../../api/run-tests.js";
import { integrationShim, isIntegrationSuite } from "./suite-shims.js";

/** What the bundler uses of esbuild, which is installed with the run's
 *  packages and is not a dependency of the toolchain. */
interface Esbuild {
  build(options: Record<string, unknown>): Promise<unknown>;
}
interface ResolveArgs {
  path: string;
  importer: string;
  kind: string;
}
interface PluginBuild {
  onResolve(
    f: { filter: RegExp; namespace?: string },
    cb: (a: ResolveArgs) => Record<string, unknown> | undefined,
  ): void;
  onLoad(
    f: { filter: RegExp; namespace?: string },
    cb: (a: { path: string }) => Record<string, unknown>,
  ): void;
}

const esbuildOf = (modulesDir: string): Esbuild =>
  createRequire(path.join(modulesDir, "package.json"))("esbuild") as Esbuild;

const COMMON = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  outExtension: { ".js": ".mjs" },
  logLevel: "silent",
} as const;

/** `vitest` as the emitted suites import it: the names the runner provides. */
const VITEST_SHIM =
  "export const { describe, it, test, expect, beforeAll } = globalThis.__loomSuite;";

/** Bundle the runner process's own code; returns the script to fork. */
export async function bundleRunner(modulesDir: string, outDir: string): Promise<string> {
  // `runner.js` beside this module in a build, `runner.ts` under a test runner.
  const self = fileURLToPath(import.meta.url);
  const entry = path.join(path.dirname(self), `runner${path.extname(self)}`);
  await esbuildOf(modulesDir).build({
    ...COMMON,
    entryPoints: { runner: entry },
    outdir: outDir,
  });
  return path.join(outDir, "runner.mjs");
}

export interface RunBundle {
  units: string[];
  /** The context integration suites, by the root of their project. */
  integration: { root: string; suites: string[] }[];
  app?: string;
  suites: string[];
}

/** Bundle the plan's suites and app into `outDir`; returns their file URLs. */
export async function bundleRun(
  plan: TestRunPlan,
  modulesDir: string,
  outDir: string,
): Promise<RunBundle> {
  const { files } = plan;
  const entries = new Map<string, string>();
  const rel = (file: string): string => JSON.stringify(`./${file}`);
  const projectSuites = (kind: string, of: TestRunPlan["units"]) =>
    of.map(({ root, suites }, n) => {
      // The project's vitest config loads this before every suite.
      const setup = `${root}/platform/lib/decimal-setup.ts`;
      const setupLine = files.has(setup) ? `import ${rel(setup)};\n` : "";
      const ids = suites.map((suite, i) => {
        const id = `${kind}${n}_${i}`;
        entries.set(id, `${setupLine}import ${rel(suite)};\n`);
        return id;
      });
      return { root, ids };
    });
  const units = projectSuites("unit", plan.units);
  const integration = projectSuites("integration", plan.integration);
  const suites: string[] = [];
  if (plan.api) {
    const { root } = plan.api;
    entries.set(
      "app",
      `export { bootApp } from ${rel(`${root}/host/boot.ts`)};\n` +
        `export * as schema from ${rel(`${root}/host/schema.ts`)};\n` +
        `export { drizzle } from "drizzle-orm/pglite";\n`,
    );
    for (const suite of plan.api.suites) {
      const id = `suite${suites.length}`;
      suites.push(id);
      entries.set(id, `import ${rel(suite)};\n`);
    }
  }
  if (entries.size > 0) {
    await esbuildOf(modulesDir).build({
      ...COMMON,
      // One copy of a module shared by the app and a suite, as one project has.
      splitting: true,
      entryPoints: Object.fromEntries([...entries.keys()].map((id) => [id, `entry:${id}`])),
      outdir: outDir,
      plugins: [{ name: "loom-emission", setup: (b: PluginBuild) => serve(b, files, entries) }],
    });
  }
  const url = (id: string): string => pathToFileURL(path.join(outDir, `${id}.mjs`)).href;
  return {
    units: units.flatMap((u) => u.ids.map(url)),
    integration: integration.map(({ root, ids }) => ({ root, suites: ids.map(url) })),
    suites: suites.map(url),
    ...(plan.api ? { app: url("app") } : {}),
  };
}

function serve(
  build: PluginBuild,
  files: ReadonlyMap<string, string>,
  entries: ReadonlyMap<string, string>,
): void {
  build.onResolve({ filter: /^entry:/ }, (a) => ({ path: a.path.slice(6), namespace: "entry" }));
  build.onLoad({ filter: /.*/, namespace: "entry" }, (a) => ({
    contents: entries.get(a.path)!,
    loader: "ts",
  }));
  build.onResolve({ filter: /^vitest$/ }, () => ({ path: "vitest", namespace: "shim" }));
  build.onLoad({ filter: /.*/, namespace: "shim" }, (a) => ({
    contents: a.path === "vitest" ? VITEST_SHIM : integrationShim(a.path)!,
  }));
  build.onResolve({ filter: /./ }, (a) =>
    isIntegrationSuite(a.importer) && integrationShim(a.path) !== undefined
      ? { path: a.path, namespace: "shim" }
      : undefined,
  );
  build.onResolve({ filter: /^\.\.?(\/|$)/ }, (a) => {
    const from = entries.has(a.importer) ? "." : path.posix.dirname(a.importer);
    const base = path.posix.join(from, a.path);
    const found = [
      base,
      base.replace(/\.js$/, ".ts"),
      `${base}.ts`,
      path.posix.join(base, "index.ts"),
    ].find((c) => files.has(c));
    if (found !== undefined) return { path: found, namespace: "emission" };
    return { errors: [{ text: `${a.importer} imports ${a.path}, which is not generated` }] };
  });
  // A package.  Said here because a module served from memory has no directory
  // for esbuild to look one up from.
  build.onResolve({ filter: /^[^.]/ }, (a) => ({ path: a.path, external: true }));
  build.onLoad({ filter: /.*/, namespace: "emission" }, (a) => ({
    contents: files.get(a.path)!,
    loader: a.path.endsWith(".json") ? "json" : "ts",
  }));
}
