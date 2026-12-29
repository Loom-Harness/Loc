// Two contexts declare one event name, each on its own channel, on the generated
// code of `namesake-events.ddd`: a listener of the one is never handed the
// other, whether its deployable queues a consumed event or folds it in the
// consumer.  Four deployables boot, each on its own database, over one loopback
// broker.
//
//   node namesake-events.mjs      (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bearer } from "../support/bearer.mjs";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const bootSource = (deplDir) => `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};

export async function boot(transport) {
  const pglite = new PGlite();
  ${applyMigrationsStmt(deplDir)}
  const booted = await bootApp(drizzle(pglite, { schema }), { channelTransport: () => transport });
  return { booted, pglite };
}
`;

/** One broker: every subscription to an address is handed each envelope once. */
function loopback() {
  const subscribers = [];
  const deliveries = [];
  return {
    deliveries,
    transport: (service) => ({
      async publish(address, envelope) {
        for (const s of subscribers.filter((x) => x.address === address)) {
          const wire = JSON.parse(JSON.stringify(envelope));
          setTimeout(() => {
            s.handler(wire).then(
              () => deliveries.push({ service: s.service, type: wire.type, ok: true }),
              (err) => deliveries.push({ service: s.service, type: wire.type, ok: false, err: String(err) }),
            );
          }, 1);
        }
      },
      async subscribe(address, _group, handler) {
        subscribers.push({ service, address, handler });
        return async () => {};
      },
      async close() {},
    }),
  };
}

async function bundled(genDir, workDir, service) {
  const entry = join(workDir, `${service}.mts`);
  const bundle = join(workDir, `${service}-${Date.now()}.mjs`);
  writeFileSync(entry, bootSource(join(genDir, service)));
  await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
  return import(pathToFileURL(bundle).href);
}

export async function runNamesakeEventChecks() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), "loom-namesake-events-"));
  const workDir = join(HERE, ".work", "namesake-events");
  mkdirSync(workDir, { recursive: true });
  const apps = {};
  // Expected log lines aside, a consumer that refuses an envelope says so.
  const refusals = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    if (String(chunk).includes("channel_consume_failed")) refusals.push(String(chunk));
    return write(chunk, ...rest);
  };
  try {
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", join(HERE, "namesake-events.ddd"), "-o", genDir], { stdio: "pipe" });
    const broker = loopback();
    for (const service of ["a", "b", "g", "d"]) {
      const { boot } = await bundled(genDir, workDir, service);
      apps[service] = await boot(broker.transport(service));
    }
    const post = async (service, path, body) => {
      const r = await apps[service].booted.app.fetch(
        new Request("http://x/api" + path, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: bearer({ id: "ann", role: "agent" }) },
          body: JSON.stringify(body ?? {}),
        }),
      );
      const text = await r.text();
      if (r.status >= 300) throw new Error(`POST ${path} → ${r.status} ${text}`);
      return text ? JSON.parse(text) : null;
    };
    const rows = async (service, table) => {
      const { pglite } = apps[service];
      const found = await pglite.query(`select table_schema s from information_schema.tables where table_name = '${table}'`);
      if (found.rows.length !== 1) throw new Error(`${service} has ${found.rows.length} tables ${table}`);
      return (await pglite.query(`select * from "${found.rows[0].s}"."${table}"`)).rows;
    };
    const until = async (service, table) => {
      for (let i = 0; i < 1000 && (await rows(service, table)).length === 0; i++) await sleep(20);
      return rows(service, table);
    };

    const bet = await post("b", "/bets", { code: "hidden" });
    await post("b", `/bets/${bet.id}/ship`);
    // `Packed` is raised after `Shipped`, on the same channel: once it is folded,
    // the event before it has been handed over.
    const packedAtD = await until("d", "packed_bets");
    const packedAtG = await until("g", "gamma_packed");
    check("the channel's own event is folded without an outbox", packedAtD.length === 1 && packedAtD[0].times === 1, packedAtD);
    check("and with one", packedAtG.length === 1 && packedAtG[0].times === 1, packedAtG);
    const handed = (service) => broker.deliveries.filter((d) => d.service === service && d.type === "Beta.Shipped");
    for (let i = 0; i < 250 && (handed("g").length === 0 || handed("d").length === 0); i++) await sleep(20);
    check("both consumers were handed the namesake, and took it off the broker", handed("g")[0]?.ok && handed("d")[0]?.ok, broker.deliveries);
    await sleep(1000);
    const foreign = {
      codes: await rows("g", "codes"),
      seen: await rows("g", "seen"),
      note: await rows("g", "note"),
      deltaCodes: await rows("d", "delta_codes"),
    };
    check("no fold and no workflow of the other context's event ran", Object.values(foreign).every((r) => r.length === 0), foreign);
    check("the namesake is passed over, not reported as an unknown event", refusals.length === 0, refusals);

    const alph = await post("a", "/alphs", { code: "open" });
    await post("a", `/alphs/${alph.id}/ship`);
    const codes = await until("g", "codes");
    const seen = await until("g", "seen");
    const deltaCodes = await until("d", "delta_codes");
    check("the event the fold names is folded from the queue", codes.length === 1 && codes[0].ref_id === alph.id && codes[0].code === "open", codes);
    check("it starts the workflow that names it", seen.length === 1 && seen[0].ref_id === alph.id && seen[0].times === 1, seen);
    check("and is folded without an outbox", deltaCodes.length === 1 && deltaCodes[0].ref_id === alph.id && deltaCodes[0].code === "open", deltaCodes);
  } finally {
    process.stdout.write = write;
    for (const { booted, pglite } of Object.values(apps)) {
      await booted.stop();
      await pglite.close();
    }
    rmSync(genDir, { recursive: true, force: true });
  }
  return checks;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runNamesakeEventChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} namesake-event checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
