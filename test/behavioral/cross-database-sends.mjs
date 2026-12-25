// A workflow `send` to a context in another database of the same deployable
// (`sendDelivery` → `own-database`), checked on the generated node code of
// `cross-database-send.ddd` against two PGlite databases, one per storage.
// The send runs as one transaction in Billing's database: it claims its effect
// key in `__send_result`, runs the handler and stores the result there.  Each
// check names the mechanism it rests on; breaking that mechanism makes it fail:
//
//   replay      the same request retried with its `Idempotency-Key` answers
//               the same bill and Billing holds ONE bill                  → the claim + the stored result
//   revived     the body computes on the money amount a send answered,
//               first run and replay alike                                → `resultRevival`
//   effect-key  the stored key is `<base>:Billing.OpenBill:0`            → `effectKeyOf` + `sendEffectStep`
//   unkeyed     a request without the header opens a bill every time      → a fresh base per execution
//   apart       the bill is written in Billing's database only            → `databaseHandle(<target database>)`
//   store       `sendOnce`, called by itself: a key runs its send once and
//               then answers what it stored, a send that throws stores nothing,
//               and a send with no result replays as none
//
//   node cross-database-sends.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyMigrationsStmt, databasesOfDeployable, MIGRATOR_IMPORT } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;
const out = (p) => import(pathToFileURL(join(REPO, "out", p)).href);

function entrySource(dir, [main, ledger]) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { createApp } from ${J(join(dir, "host/app.ts"))};
import { registerDatabase } from ${J(join(dir, "platform/databases.ts"))};

import { withWork } from ${J(join(dir, "platform/work.ts"))};
import * as Sends from ${J(join(dir, "platform/send-once.ts"))};

const quiet = { record: async (raised) => raised, deliver: async () => {}, failed: () => {}, unwritten: () => {}, late: () => {} };
const sendOnce = (db, key, send) => withWork(db, null, quiet, (work) => Sends.sendOnce(work, key, send));

export async function run() {
  const mainPg = new PGlite();
  const ledgerPg = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    ${applyMigrationsStmt(dir, "mainPg", main)}
    ${applyMigrationsStmt(dir, "ledgerPg", ledger)}
    const db = drizzle(mainPg, { schema });
    registerDatabase(${J(main)}, db);
    registerDatabase(${J(ledger)}, drizzle(ledgerPg, { schema }));
    const app = createApp(db);
    const open = (body, headers = {}) =>
      app.fetch(new Request("http://x/api/workflows/open_only", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }));
    const bills = async (ref) =>
      (await ledgerPg.query("select id from billing.bills where ref = $1", [ref])).rows.length;

    // replay
    const k = { "idempotency-key": "retry-1" };
    const first = await open({ ref: "R1", amt: 1 }, k);
    const firstBody = await first.text();
    const again = await open({ ref: "R1", amt: 1 }, k);
    const againBody = await again.text();
    check("replay: the request retried with its key answers the same bill, and Billing holds one bill",
      first.status < 300 && again.status < 300 && firstBody === againBody && (await bills("R1")) === 1,
      { first: [first.status, firstBody], again: [again.status, againBody], bills: await bills("R1") });

    // revived
    const price = (headers) =>
      app.fetch(new Request("http://x/api/workflows/price_twice", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ ref: "P1", cost: "1.25" }),
      }));
    const pk = { "idempotency-key": "retry-2" };
    const priced = await price(pk);
    const pricedBody = await priced.text();
    const repriced = await price(pk);
    const repricedBody = await repriced.text();
    check("revived: a body computes on the money amount a send answered, first run and replay alike",
      priced.status === 200 && repriced.status === 200 && pricedBody === repricedBody,
      { first: [priced.status, pricedBody], again: [repriced.status, repricedBody] });

    // effect-key
    const keys = (await ledgerPg.query("select key from shop.__send_result")).rows.map((r) => r.key);
    check("effect-key: the stored key is <base>:Billing.OpenBill:0",
      keys.length > 0 && keys.some((k) => /^request-key:[0-9a-f]{64}:Billing\\.OpenBill:0$/.test(k)), { keys });

    // unkeyed
    await open({ ref: "U1", amt: 1 });
    await open({ ref: "U1", amt: 1 });
    check("unkeyed: a request without the header opens a bill every time", (await bills("U1")) === 2,
      { bills: await bills("U1") });

    // apart
    const inMain = await mainPg.query("select 1 from information_schema.tables where table_schema = 'billing' and table_name = 'bills'");
    check("apart: the bill is written in Billing's database only", inMain.rows.length === 0 && (await bills("R1")) === 1,
      { billsTableInMain: inMain.rows.length });

    // store
    const ledgerDb = drizzle(ledgerPg, { schema });
    const ran = [];
    const open1 = (ref, answer) => async (work) => {
      ran.push(ref);
      await work.run((tx) => tx.execute("insert into billing.bills select * from jsonb_populate_record((select b from billing.bills b limit 1), '{\\"id\\": \\"" + ref + "\\"}')"));
      if (answer instanceof Error) throw answer;
      return answer;
    };
    const [S1, S2] = ["d0000000-0000-4000-8000-000000000001", "d0000000-0000-4000-8000-000000000002"];
    const held = async (id) => (await ledgerPg.query("select id from billing.bills where id = $1", [id])).rows.length;
    const answers = [await sendOnce(ledgerDb, "s1", open1(S1, { n: 1 })), await sendOnce(ledgerDb, "s1", open1("never", { n: 2 }))];
    check("store: a key runs its send once, then answers what it stored",
      JSON.stringify(answers) === '[{"n":1},{"n":1}]' && ran.length === 1 && (await held(S1)) === 1, { answers, ran });
    const refused = await sendOnce(ledgerDb, "s2", open1(S2, new Error("no"))).catch((e) => e.message);
    const afterwards = [await held(S2), await sendOnce(ledgerDb, "s2", async () => "ok")];
    check("store: a send that throws keeps neither its rows nor its key",
      refused === "no" && afterwards[0] === 0 && afterwards[1] === "ok", { refused, afterwards });
    const none = [await sendOnce(ledgerDb, "s3", async () => undefined), await sendOnce(ledgerDb, "s3", async () => "never")];
    check("store: a send with no result replays as none", none[0] === undefined && none[1] === undefined, none);
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await mainPg.close().catch(() => undefined);
    await ledgerPg.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** The send results' store, as a file of the project. */
async function renderedStore(src) {
  const { createDddServices } = await out("language/ddd-module.js");
  const { NodeFileSystem } = await import(pathToFileURL(join(REPO, "node_modules/langium/lib/node/index.js")).href);
  const { URI } = await import(pathToFileURL(join(REPO, "node_modules/vscode-uri/lib/esm/index.mjs")).href);
  const { lowerModel } = await out("ir/lower/lower.js");
  const { enrichLoomModel } = await out("ir/enrich/enrichments.js");
  const { systemTablesOf } = await out("ir/plan/system-tables.js");
  const { NODE_FILES, nodeModuleResolver } = await out("generator/typescript/layout.js");
  const { TsOutputMap } = await out("generator/typescript/ts-output.js");
  const { renderSendOnce, renderSendResultStore } = await out("platform/hono/shared/send-result-store-builder.js");
  const { shared } = createDddServices(NodeFileSystem).Ddd;
  const doc = await shared.workspace.LangiumDocuments.getOrCreateDocument(URI.file(src));
  await shared.workspace.DocumentBuilder.build([doc], { validation: false });
  const sys = enrichLoomModel(lowerModel(doc.parseResult.value)).systems[0];
  const files = new TsOutputMap("send results store", nodeModuleResolver(sys.subdomains.flatMap((s) => s.contexts)));
  files.set(NODE_FILES.sendResultStore, renderSendResultStore(systemTablesOf(sys.deployables[0])));
  files.set(NODE_FILES.sendOnce, renderSendOnce());
  return files.assertFinal();
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runCrossDatabaseSendChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-cross-db-send-"));
  const workDir = join(HERE, ".work", "cross-database-sends");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(workDir, "cross-database-send.ddd");
    const fixture = readFileSync(join(REPO, "test/fixtures/corpus/cross-database-send.ddd"), "utf8");
    writeFileSync(src, fixture.replaceAll("__PLATFORM__", "node"));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const dir = join(genDir, "shop");
    for (const [file, text] of await renderedStore(src)) writeFileSync(join(dir, file), text);
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(dir, databasesOfDeployable(dir)));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runCrossDatabaseSendChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} cross-database send checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
