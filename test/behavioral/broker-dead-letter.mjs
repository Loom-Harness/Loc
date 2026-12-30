// A listener fed by a durable broker channel, on the generated code of
// `broker-dead-letter.ddd` with the in-memory transport standing in for the
// broker: while it fails it is retried and parks as a dead letter the app
// lists; once its cause is gone, `retry` applies it once.
//
//   node broker-dead-letter.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { startMockIssuer } from "./oidc-mock.mjs";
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

function appSource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
import { createInProcessTransport } from ${J(join(deplDir, "host/channels.ts"))};

export const authorization = () => bearer({ id: "ann" });

export async function migrate(pglite) {
  ${applyMigrationsStmt(deplDir)}
}

export function boot(pglite) {
  const broker = createInProcessTransport();
  return bootApp(drizzle(pglite, { schema }), { channelTransport: () => broker });
}
`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(mod) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  let stop;
  try {
    await mod.migrate(pglite);
    const booted = await mod.boot(pglite);
    stop = booted.stop;
    const call = async (method, path, body) => {
      const r = await booted.app.fetch(
        new Request("http://x" + path, {
          method,
          headers: { "content-type": "application/json", authorization: mod.authorization() },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
      const t = await r.text();
      if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${t}`);
      return t ? JSON.parse(t) : null;
    };
    const until = async (probe, ms) => {
      const end = Date.now() + ms;
      let value = await probe();
      while (!value && Date.now() < end) {
        await sleep(200);
        value = await probe();
      }
      return value;
    };
    const gate = await call("POST", "/api/gates", {});
    const order = await call("POST", "/api/orders", { gate: gate.id });
    await call("POST", `/api/orders/${order.id}/place`);
    const parked = await until(async () => {
      const list = await call("GET", "/api/dead_letters/orders");
      return list.total > 0 ? list : undefined;
    }, 60_000);
    check(
      "a listener of a broker event that its own rule refuses parks as a dead letter",
      parked?.total === 1 && parked.items[0].attempts === 1 && parked.items[0].type === "Orders.OrderPlaced",
      { parked: parked?.items },
    );
    check("it has applied nothing", (await call("GET", "/api/entries")).total === 0, {});
    await call("POST", `/api/gates/${gate.id}/flip`);
    if (parked) await call("POST", `/api/dead_letters/orders/${parked.items[0].id}/retry`);
    await until(async () => (await call("GET", "/api/entries")).total > 0, 15_000);
    await sleep(1500);
    const entries = await call("GET", "/api/entries");
    check("retried once its cause is gone, it applies exactly once", entries.total === 1, { entries });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    if (stop) await stop().catch(() => undefined);
    await pglite.close().catch(() => undefined);
  }
  return checks;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runBrokerDeadLetterChecks() {
  await startMockIssuer();
  const genDir = mkdtempSync(join(tmpdir(), "loom-broker-dead-letter-"));
  const workDir = join(HERE, ".work", "broker-dead-letter");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "broker-dead-letter.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "app.mts");
    writeFileSync(entry, appSource(join(genDir, "d")));
    process.env.LOG_LEVEL ??= "silent";
    const bundle = join(workDir, `app-${Date.now()}.mjs`);
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    return await run(await import(pathToFileURL(bundle).href));
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runBrokerDeadLetterChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} broker-dead-letter checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
