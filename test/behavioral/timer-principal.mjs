// A timer's listener (timer-principal.ddd), on the generated node code against
// PGlite.  A tick has no request; the listener reads a caller-filtered
// aggregate, so it needs the system principal to run at all.
//
//   node timer-principal.mjs        (from test/behavioral, after `npm ci`)

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { createInProcessDispatcher } from ${J(join(deplDir, "host/workflows.ts"))};
import { startTimerScheduler } from ${J(join(deplDir, "host/scheduler.ts"))};

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  let stop;
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    stop = await startTimerScheduler(db, createInProcessDispatcher(db));
    let tallies = [];
    for (const end = Date.now() + 15000; tallies.length === 0 && Date.now() < end; ) {
      await new Promise((r) => setTimeout(r, 100));
      tallies = (await pglite.query("select seen from chores.tallies")).rows;
    }
    checks.push({ name: "a tick's listener reads as the system principal and writes", ok: tallies[0]?.seen === 0, detail: tallies });
  } finally {
    await stop?.();
    await pglite.close();
  }
  return checks;
}
`;
}

export async function runTimerPrincipalChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-timer-principal-"));
  const workDir = join(HERE, ".work", "timer-principal");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "timer-principal.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runTimerPrincipalChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} timer checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
