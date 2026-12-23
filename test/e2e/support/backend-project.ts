import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { type BackendPlatform, backendSystemFor } from "../../_helpers/backend-system.js";
import { sh } from "./parallel.js";

/**
 * Generate ONE backend project from a repo-relative `.ddd` fixture through
 * `ddd generate system`, the CLI's only generation path, and return the
 * emitted project dir.
 *
 * A bare-context fixture gets a `platform` deployable over its root contexts;
 * one that declares its system (an `examples/` source) has its single
 * `platform: node|dotnet` clause re-targeted at `platform` — the same source
 * is compile-gated on both backends.  The specialised source is written into
 * `outDir`, so no `migrations/` chain beside the fixture is read.  The fixture
 * must not `import` others.
 */
export function generateBackendProject(
  repoRoot: string,
  fixture: string,
  platform: BackendPlatform,
  outDir: string,
): string {
  const { command, project } = prepare(repoRoot, fixture, platform, outDir);
  execSync(command, { stdio: "inherit", cwd: repoRoot });
  return project;
}

/** {@link generateBackendProject} without blocking the event loop, for a
 *  harness that compiles several projects at once. */
export async function generateBackendProjectAsync(
  repoRoot: string,
  fixture: string,
  platform: BackendPlatform,
  outDir: string,
): Promise<string> {
  const { command, project } = prepare(repoRoot, fixture, platform, outDir);
  await sh(command, { cwd: repoRoot });
  return project;
}

/** Write the specialised source, and say how to generate it and where the
 *  project lands. */
function prepare(
  repoRoot: string,
  fixture: string,
  platform: BackendPlatform,
  outDir: string,
): { command: string; project: string } {
  const { source, deployable } = backendSystemFor(
    fs.readFileSync(path.join(repoRoot, fixture), "utf8"),
    platform,
  );
  const srcDir = path.join(outDir, "src");
  fs.mkdirSync(srcDir, { recursive: true });
  const entry = path.join(srcDir, `${path.basename(fixture, ".ddd")}.${platform}.ddd`);
  fs.writeFileSync(entry, source);
  const genDir = path.join(outDir, "gen");
  const cli = path.join(repoRoot, "bin", "cli.js");
  return {
    command: `node ${cli} scaffold ${entry} -o ${genDir} && node ${cli} generate system ${entry} -o ${genDir}`,
    project: path.join(genDir, deployable),
  };
}
