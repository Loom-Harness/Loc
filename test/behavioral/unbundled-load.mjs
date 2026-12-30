// Loads a generated node project the way `npm run dev` does: every file its own
// module, in the order `host/index.ts` imports them.  The tier otherwise runs a
// bundle, which hoists a module's constants above their readers and so starts an
// app whose import cycles a real module graph refuses ("Cannot access 'x' before
// initialization").
//
// `host/index.ts` stops at its missing DATABASE_URL once every module it reaches
// has run, so reaching that error is the pass.

import { build } from "esbuild";
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const REACHED = "DATABASE_URL is required";

/** In the child: the emitted imports name no extension. */
const LOADER = `
import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, next) {
    if (!/^\\.\\.?\\//.test(specifier)) return next(specifier, context);
    let first;
    for (const s of [specifier + ".js", specifier + "/index.js", specifier]) {
      try {
        return next(s, context);
      } catch (e) {
        first ??= e;
      }
    }
    throw first;
  },
});
try {
  await import(process.argv[1]);
  console.log("LOADED");
} catch (e) {
  console.log(String(e?.message).startsWith(${JSON.stringify(REACHED)}) ? "LOADED" : (e?.stack ?? String(e)));
}
process.exit(0);
`;

const sources = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sources(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });

/** Whether the project in `deplDir` hosts several contexts: only their modules
 *  import each other in a cycle. */
export const hostsSeveralContexts = (deplDir) =>
  readdirSync(deplDir).filter(
    (d) => d !== "host" && d !== "kernel" && existsSync(join(deplDir, d, "ids.ts")),
  ).length > 1;

/** Why the project in `deplDir` does not start, or undefined when it does.  Its
 *  modules are written to `outDir`, which must see this tier's packages. */
export async function unbundledLoadError(deplDir, outDir) {
  await build({
    entryPoints: sources(deplDir),
    outdir: outDir,
    outbase: deplDir,
    bundle: false,
    platform: "node",
    format: "esm",
    target: "node22",
    outExtension: { ".js": ".js" },
    logLevel: "warning",
  });
  const { DATABASE_URL: _, ...env } = process.env;
  const child = spawn(
    process.execPath,
    ["--experimental-default-type=module", "--input-type=module", "-e", LOADER, pathToFileURL(join(outDir, "host/index.js")).href],
    { env, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 },
  );
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const code = await new Promise((done, failed) => child.on("error", failed).on("close", done));
  if (/^LOADED$/m.test(out)) return undefined;
  return out.trim() || err.trim() || `the process ended with ${code} and said nothing`;
}
