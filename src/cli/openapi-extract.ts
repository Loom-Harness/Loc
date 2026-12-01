import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// ---------------------------------------------------------------------------
// Read the OpenAPI document a generated node backend serves, in-process.
//
// The node backend's `createApp({})` constructs with no database, no env, no
// OIDC discovery and no broker, and answers `/openapi.json` from the route
// definitions alone.  So the document is read by importing the generated
// `http/index.ts` and calling the app, never by booting it.
//
// The generated project imports its own npm dependencies, which the toolchain
// does not carry.  They are installed once per distinct `package.json` into a
// cache (`$LOOM_CACHE_DIR`, else `$XDG_CACHE_HOME/loom`, else `~/.cache/loom`)
// and linked into a temporary copy of the project; the copy is what runs, so
// the output directory is never touched.
//
// The probe runs with an empty environment (PATH and HOME only), so a
// developer's `OIDC_*` or `DATABASE_URL` cannot change the document.
// ---------------------------------------------------------------------------

const PROBE = `import { writeFileSync } from "node:fs";
const { createApp } = await import("./http/index.ts");
const res = await createApp({} as never).request("/openapi.json");
if (res.status !== 200) throw new Error("/openapi.json answered " + res.status);
writeFileSync(process.argv[2], await res.text());
`;

/**
 * The node backends in a generated tree: each directory prefix (`api/`,
 * `Shop/api/`) that holds both `http/index.ts` and `package.json`.
 */
export function inProcessOpenApiProjects(files: ReadonlyMap<string, string>): string[] {
  return [...files.keys()]
    .filter((p) => p.endsWith("http/index.ts"))
    .map((p) => p.slice(0, -"http/index.ts".length))
    .filter((prefix) => files.has(`${prefix}package.json`))
    .sort();
}

/** Where the document of the node backend at `prefix` is written: the system's `contracts/`. */
export function openApiArtifactPath(prefix: string): string {
  const parts = prefix.split("/").filter((s) => s !== "");
  const deployable = parts.pop() ?? "api";
  return [...parts, "contracts", `${deployable}.openapi.json`].join("/");
}

function cacheRoot(): string {
  if (process.env.LOOM_CACHE_DIR) return path.join(process.env.LOOM_CACHE_DIR, "openapi");
  const base = process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache");
  return path.join(base, "loom", "openapi");
}

/** The cached `node_modules` for this exact `package.json`, installed on first use. */
function dependencies(packageJson: string): string {
  const key = createHash("sha256").update(packageJson).digest("hex").slice(0, 16);
  const dir = path.join(cacheRoot(), key);
  const modules = path.join(dir, "node_modules");
  const done = path.join(dir, ".installed");
  if (fs.existsSync(done)) return modules;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), packageJson);
  const r = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], {
    cwd: dir,
    encoding: "utf8",
    timeout: 600_000,
  });
  if (r.status !== 0) {
    throw new Error(
      `installing the node backend's dependencies failed (needed to read its OpenAPI document):\n${r.stderr || r.stdout || r.error?.message || ""}`.trimEnd(),
    );
  }
  fs.writeFileSync(done, "");
  return modules;
}

/**
 * The document the node backend at `prefix` serves, as stable pretty-printed
 * JSON.  `files` is the generated tree plus the backend's hatch files (the
 * user's extern implementations, or their stubs): the copy that runs is
 * written from it, so nothing on disk is read or touched.
 */
export function extractServedOpenApi(files: ReadonlyMap<string, string>, prefix: string): string {
  const packageJson = files.get(`${prefix}package.json`);
  if (packageJson === undefined) throw new Error(`no package.json under ${prefix}`);
  const modules = dependencies(packageJson);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "loom-openapi-"));
  try {
    for (const [p, content] of files) {
      if (!p.startsWith(prefix)) continue;
      const target = path.join(work, p.slice(prefix.length));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
    fs.symlinkSync(modules, path.join(work, "node_modules"), "dir");
    fs.writeFileSync(path.join(work, "probe.mts"), PROBE);
    const out = path.join(work, "openapi.out.json");
    const r = spawnSync(
      process.execPath,
      [path.join(modules, "tsx", "dist", "cli.mjs"), "probe.mts", out],
      {
        cwd: work,
        encoding: "utf8",
        timeout: 120_000,
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? os.homedir() },
      },
    );
    if (r.status !== 0 || !fs.existsSync(out)) {
      throw new Error(
        `reading the OpenAPI document of ${prefix || "the node backend"} failed:\n${r.stderr || r.error?.message || ""}`.trimEnd(),
      );
    }
    return `${JSON.stringify(JSON.parse(fs.readFileSync(out, "utf8")), null, 2)}\n`;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
