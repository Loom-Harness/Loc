// A seed row its create gate refuses for what the database holds
// (`seed-refused.ddd`): the start fails and says which row, it never skips one.
//
//   default   both rows are there: the gate asks the database, as the system principal
//   twice     its second row is refused, so the seeding throws, naming the dataset, the
//             row and the gate.  Its first row is not there either, so the next start,
//             once the reason is gone, seeds the dataset once
//
//   node seed-refused.mjs              drizzle, on PGlite
//   node seed-refused.mjs --postgres   both adapters, on the Postgres at DATABASE_URL,
//                                      whose schemas are dropped first
//
// `run.mjs` runs the first after the corpus, `run-mikroorm.mjs` the second.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resetDatabase } from "./cases.mjs";
import { OPENED } from "./save-after-delete.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

const entrySource = (dir, database) => {
  const { imports, open } = OPENED[database](dir);
  return `
${imports}
import { runSeeds } from ${J(join(dir, "host/seed.ts"))};

export async function run() {
  const checks = [];
  ${open}
  try {
    const db = replicas[0];
    const rows = async (sql) =>
      "getConnection" in db ? db.getConnection().execute(sql) : (await db.execute(sql)).rows;
    const names = async () => (await rows('SELECT name FROM desk.slots')).map((r) => r.name).sort().join();
    const applied = async () => (await rows('SELECT dataset FROM "d".__seed')).map((r) => r.dataset).sort().join();
    const told = () => runSeeds(db).then(() => "seeded", (e) => e.message);

    delete process.env.SEED_DATA;
    const first = [await told(), await names(), await applied()];
    checks.push({ name: "default: admitted as the system principal", ok: first.join("|") === "seeded|one,two|Desk/default", detail: first });

    process.env.SEED_DATA = "twice";
    const second = [await told(), await told(), await names(), await applied()];
    checks.push({
      name: "twice: the refused row stops the start and is named",
      ok: second.slice(0, 2).every((e) => e.startsWith("seed Desk/twice, row 2 (Slot): Forbidden: ")) && second[2] === "one,two" && second[3] === "Desk/default",
      detail: second,
    });

    await rows("DELETE FROM desk.slots WHERE name = 'one'");
    const third = [await told(), await told(), await names(), await applied()];
    checks.push({
      name: "twice: seeded once when the reason is gone",
      ok: third.join("|") === "seeded|seeded|one,three,two|Desk/default,Desk/twice",
      detail: third,
    });
    return checks;
  } finally {
    delete process.env.SEED_DATA;
    await close();
  }
}
`;
};

async function check(database) {
  const mikro = database === "mikroorm";
  const work = join(HERE, ".work", "seed-refused");
  mkdirSync(work, { recursive: true });
  const genDir = mkdtempSync(join(tmpdir(), "loom-seed-refused-"));
  try {
    const src = join(genDir, "system.ddd");
    const model = readFileSync(join(HERE, "seed-refused.ddd"), "utf8");
    writeFileSync(src, model.replace("__PLATFORM__", mikro ? "node { persistence: mikroorm }" : "node"));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const dir = join(genDir, "d");
    // The harness installs drizzle and PGlite; MikroORM is the generated project's.
    if (mikro) execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "pipe" });
    if (database !== "pglite") await resetDatabase(process.env.DATABASE_URL);
    const at = mikro ? dir : work;
    const entry = join(at, "seeds-entry.mts");
    const bundle = join(at, `seeds-${database}-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(dir, database));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    // The migration runner reads `migrations/` from the working directory.
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      return (await run()).map((c) => ({ ...c, name: `${database}: ${c.name}` }));
    } finally {
      process.chdir(cwd);
    }
  } catch (err) {
    return [{ name: `${database}: harness`, ok: false, detail: err instanceof Error ? err.stack : String(err) }];
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** The checks on drizzle over PGlite. */
export const runSeedRefusedChecks = () => check("pglite");

/** The checks on both adapters, over the Postgres at `databaseUrl`. */
export async function runSeedRefusedChecksOnPostgres({ databaseUrl }) {
  process.env.DATABASE_URL = databaseUrl;
  return [...(await check("drizzle")), ...(await check("mikroorm"))];
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = process.argv.includes("--postgres")
    ? await runSeedRefusedChecksOnPostgres({ databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app" })
    : await runSeedRefusedChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail)}`}`);
  process.exit(checks.length > 0 && checks.every((c) => c.ok) ? 0 : 1);
}
