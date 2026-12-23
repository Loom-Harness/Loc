// The npm packages a fast run needs, installed once per dependency set.
//
// The generated app names its own dependencies, so the fast run installs those
// exact versions instead of keeping a second list that could drift.  Added are
// the three packages the host itself uses: PGlite, esbuild, and vitest's
// `expect` at the version the generated project tests with.
//
// They live in the user's cache directory, keyed by the set, so a run writes
// nothing into the project.  Install scripts do not run.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const HOST_PACKAGES = { "@electric-sql/pglite": "0.4.5", esbuild: "0.24.2" } as const;

/** Where the installed sets live: `LOOM_CACHE_DIR`, else the XDG cache. */
export function fastCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LOOM_CACHE_DIR) return path.resolve(env.LOOM_CACHE_DIR, "fast-tests");
  return path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "loom", "fast-tests");
}

/** The dependency set of the projects at `roots`, sorted by name. */
export function dependencySet(
  files: ReadonlyMap<string, string>,
  roots: readonly string[],
): Record<string, string> {
  const set = new Map<string, string>(Object.entries(HOST_PACKAGES));
  for (const root of roots) {
    const manifest = JSON.parse(files.get(`${root}/package.json`) ?? "{}") as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
      set.set(name, version);
    }
    const vitest = manifest.devDependencies?.vitest;
    if (vitest !== undefined) set.set("@vitest/expect", vitest);
  }
  return Object.fromEntries([...set].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The directory holding `deps` installed, installing them if it is new. */
export async function ensureModules(
  deps: Record<string, string>,
  cacheDir: string,
  onProgress: (line: string) => void,
): Promise<string> {
  const key = createHash("sha256").update(JSON.stringify(deps)).digest("hex").slice(0, 16);
  const dir = path.join(cacheDir, key);
  if (fs.existsSync(dir)) return dir;
  onProgress(`installing the generated backend's npm dependencies into ${dir} (once)`);
  fs.mkdirSync(cacheDir, { recursive: true });
  // Installed beside the final place and renamed, so a set is either absent or
  // whole, also when two processes install the same one.
  const staging = fs.mkdtempSync(path.join(cacheDir, `${key}.`));
  try {
    fs.writeFileSync(
      path.join(staging, "package.json"),
      JSON.stringify({ name: "loom-fast-tests", private: true, dependencies: deps }, null, 2),
    );
    await npmInstall(staging);
    try {
      fs.renameSync(staging, dir);
    } catch (err) {
      if (!fs.existsSync(dir)) throw err;
    }
    return dir;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function npmInstall(cwd: string): Promise<void> {
  const args = ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"];
  return new Promise((resolve, reject) => {
    // stdout may carry a protocol (MCP) or a JSON report, so npm's is dropped.
    const child = spawn("npm", args, {
      cwd,
      stdio: ["ignore", "ignore", "pipe"],
      shell: process.platform === "win32",
    });
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    child.once("error", (err) => reject(new Error(`npm install could not start: ${err.message}`)));
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`npm install failed (exit ${code}):\n${stderr.trim()}`));
    });
  });
}
