// Which parked deliveries a tenant is handed, on the generated code of
// `park-stamp.ddd`: a delivery with no tenant parks under a closed tenant only
// when its whole reaction works there, and otherwise keeps no tenant.
//
//   node park-stamp.mjs      (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";

// A delivery that waits for its next try would outlast the checks: at the default of 12
// tries it parks after half an hour, at 5 after 15 seconds.
process.env.OUTBOX_MAX_ATTEMPTS ??= "5";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const ACME = "00000000-0000-4000-8000-0000000000a1";
const CLOSED = "00000000-0000-4000-8000-0000000000c3";

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { bearer } from ${JSON.stringify(join(REPO, "test/support/bearer.mjs"))};
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
import { runSeeds } from ${J(join(deplDir, "host/seed.ts"))};
import { discardParked, listParked, retryParked } from ${J(join(deplDir, "platform/parked.store.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  let stop = async () => {};
  try {
    ${applyMigrationsStmt(deplDir)}
    const db = drizzle(pglite, { schema });
    await runSeeds(db);
    const booted = await bootApp(db);
    stop = booted.stop;
    const q = async (sql) => (await pglite.query(sql)).rows;
    const claims = { id: "ann", tenantId: "${ACME}", permissions: ["core.operate"] };
    const call = async (path, body) => {
      const r = await booted.app.fetch(new Request("http://x/api" + path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: bearer(claims) },
        body: JSON.stringify(body ?? {}),
      }));
      const text = await r.text();
      if (r.status >= 300) throw new Error("POST " + path + " → " + r.status + " " + text);
      return text ? JSON.parse(text) : null;
    };
    await pglite.query("update directory.orgs set is_deleted = true where id = '${CLOSED}'");
    const { id } = await call("/walls", { label: "w" });
    for (const to of ["ghost", "", "${CLOSED}"]) await call("/walls/" + id + "/post", { to, home: "${ACME}" });
    await call("/walls/" + id + "/hail", { hub: "${ACME}", next: "${CLOSED}" });
    for (let i = 0; i < 1500; i++) {
      const [{ n }] = await q("select count(*)::int as n from d.__outbox where dispatched_at is null and dead_at is null");
      if (n === 0) break;
      await sleep(20);
    }
    const dead = await q("select tenant_id as tenant, attempts, destination, payload->>'to' as \\"to\\" from d.__outbox where dead_at is not null");
    const parked = (to, listener) => dead.filter((r) => r.to === to && r.destination.includes("/" + listener + "."));
    const untenanted = (rows) => rows.length === 1 && rows[0].tenant === null;
    for (const [label, to] of [["a tenant with no registry row", "ghost"], ["the empty string", ""]])
      check(label + " takes no letter", untenanted(parked(to, "deliver")) && untenanted(parked(to, "spread")), dead);
    check("a reaction that works elsewhere too keeps its letter without a tenant", untenanted(parked("${CLOSED}", "spread")), dead);
    const nested = dead.filter((r) => r.destination.includes("/nest."));
    check("a refusal from a block inside the block leaves the letter without a tenant", untenanted(nested), dead);
    const one = parked("${CLOSED}", "deliver");
    check("a closed tenant takes the letter that is its alone", one.length === 1 && one[0].tenant === "${CLOSED}", dead);

    check("a closed tenant is not tried again, one with no registry row is", one[0]?.attempts === 1 && parked("ghost", "deliver")[0]?.attempts > 1, dead);

    // The operator job (\`dead-letters.js\`) reaches the ones no tenant sees.
    const listed = await listParked(db);
    check(
      "the operator lists exactly the letters with no tenant, and no payload",
      listed.length === dead.length - 1 && listed.every((r) => !("payload" in r) && r.reason),
      listed,
    );
    check("the reason names the tenant that was refused", listed.some((r) => r.reason.includes('(tenant "ghost")')), listed);
    const [{ owned }] = await q("select id::text as owned from d.__outbox where dead_at is not null and tenant_id is not null");
    check("a tenant's own dead letter is not the operator's to retry or discard", (await retryParked(db, owned)) === undefined && (await discardParked(db, owned)) === undefined, owned);
    const [first, second] = listed;
    check("discard removes the one named", (await discardParked(db, first.id))?.id === first.id && (await listParked(db)).length === listed.length - 1, first);
    check("retry puts the one named back for the relay", (await retryParked(db, second.id))?.id === second.id && (await listParked(db)).every((r) => r.id !== second.id), second);
  } finally {
    await stop();
    await pglite.close();
  }
  return checks;
}
`;
}
export async function runParkStampChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-park-stamp-"));
  const workDir = join(HERE, ".work", "park-stamp");
  mkdirSync(workDir, { recursive: true });
  try {
    const out = join(genDir, "out");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", join(HERE, "park-stamp.ddd"), "-o", out], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(join(out, "d")));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runParkStampChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} park-stamp checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
