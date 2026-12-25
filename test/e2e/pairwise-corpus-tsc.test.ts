import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describeCompileLeg } from "../pairwise/compile-leg.js";
import { installGeneratedProject } from "./support/npm-install.js";
import { PARALLELISM, shResult } from "./support/parallel.js";

// ---------------------------------------------------------------------------
// M-T9.29 — the COMPILE oracle, node leg (Hono, strict `tsc`).
//
// The generation sweep next door proves the pipeline ANSWERS on every crossing.
// It is blind to the answer being uncompilable target code, which is the entire
// recorded bug class: #2412 (`mask unless` × `audited`) GENERATED perfectly and
// then failed .NET CS0128 / Python F821.  Only a real compiler sees that.
//
// Case set: the ALL-PAIRS cover, not the cross product — every recorded
// instance of the class is a two-factor interaction, so a cover containing all
// pairs finds them at ~1/8 the cost.  Shard one case per CI cell with
// LOOM_PAIRWISE_COMPILE_CASE=<case-id>.
//
// The case loop, the verdict handling and both directions of the waiver ratchet
// live in `test/pairwise/compile-leg.ts`, shared with the dotnet / java /
// python / elixir legs; this file supplies only node's toolchain recipe.
// ---------------------------------------------------------------------------

/**
 * `npm install` once per DISTINCT emitted package.json, then link.
 *
 * The cover's cases differ in domain shape, not in dependency set — two cases
 * on the same persistence adapter emit a byte-identical package.json.  Paying a
 * fresh install for each would make this leg cost an hour for no additional
 * coverage; the hash key keeps it honest (a case whose deps genuinely differ
 * gets its own install).
 */
const installs = new Map<string, string>();

function nodeModulesFor(pkgJson: string): string {
  const key = crypto.createHash("sha256").update(pkgJson).digest("hex").slice(0, 16);
  const cached = installs.get(key);
  if (cached) return cached;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `loom-pw-deps-${key}-`));
  fs.writeFileSync(path.join(dir, "package.json"), pkgJson);
  installGeneratedProject(dir, { timeout: 300_000 });
  installs.set(key, dir);
  return dir;
}

describeCompileLeg({
  platform: "node",
  label: "node",
  enabled: process.env.LOOM_PAIRWISE === "1" && process.env.LOOM_TS_BUILD === "1",
  projectDir: (root) => path.join(root, "d"),
  parallel: PARALLELISM,
  async compile(proj) {
    const pkgPath = path.join(proj, "package.json");
    const deps = nodeModulesFor(fs.readFileSync(pkgPath, "utf8"));
    const link = path.join(proj, "node_modules");
    if (!fs.existsSync(link)) fs.symlinkSync(path.join(deps, "node_modules"), link, "dir");
    const { status, timedOut, output } = await shResult("npx tsc --noEmit", {
      cwd: proj,
      timeout: 300_000,
    });
    if (status === 0) return undefined;
    return timedOut ? `${output}\ntsc timed out` : output || `tsc exited ${status}`;
  },
  timeoutMs: 900_000,
});
