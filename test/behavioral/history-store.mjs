// The history store (`src/generator/typescript/emit/history-store.ts`), rendered
// for `history-store.ddd`, written beside the generated app and run on PGlite.
// Each check names what it rests on:
//
//   owner     an entry belongs to the tenant of the row, whoever ran the command
//   frame     the actor and the operating org are the caller's, or the frame
//             handed in for a write recorded later
//   tagged    a `sensitive(…)` value is in no stored snapshot, only its name
//   lineage   the drained lineage is stored once
//   atomic    rows written in a transaction that rolls back are gone
//   trail     a trail holds its own row's entries only, oldest first
//   resolved  another tenant's actor leaves the store as an opaque id
//
//   node history-store.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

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
const out = (p) => import(pathToFileURL(join(REPO, "out", p)).href);

const A1 = "a0000000-0000-4000-8000-000000000001";
const B1 = "b0000000-0000-4000-8000-000000000001";
const KEY = "history-store-test-key";

/** The store of the model's one context, as a file of the generated project. */
export async function renderedStore(src, usingMikro = false) {
  const { createDddServices } = await out("language/ddd-module.js");
  const { NodeFileSystem } = await import(pathToFileURL(join(REPO, "node_modules/langium/lib/node/index.js")).href);
  const { URI } = await import(pathToFileURL(join(REPO, "node_modules/vscode-uri/lib/esm/index.mjs")).href);
  const { lowerModel } = await out("ir/lower/lower.js");
  const { enrichLoomModel } = await out("ir/enrich/enrichments.js");
  const { historyActorsOn } = await out("ir/plan/history-actor.js");
  const { renderHistoryStore } = await out("generator/typescript/emit/history-store.js");
  const { contextFiles, nodeModuleResolver } = await out("generator/typescript/layout.js");
  const { TsOutputMap } = await out("generator/typescript/ts-output.js");
  const { shared } = createDddServices(NodeFileSystem).Ddd;
  const doc = await shared.workspace.LangiumDocuments.getOrCreateDocument(URI.file(src));
  await shared.workspace.DocumentBuilder.build([doc], { validation: false });
  const { deployableView } = await out("ir/util/tenancy-view.js");
  const declared = enrichLoomModel(lowerModel(doc.parseResult.value)).systems[0];
  const sys = deployableView(declared, declared.deployables[0]);
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  const files = new TsOutputMap("history store", nodeModuleResolver(contexts));
  for (const ctx of contexts) {
    const text = renderHistoryStore(ctx, usingMikro, historyActorsOn(sys, sys.deployables[0]));
    if (text) files.set(contextFiles(ctx.name).historyStore, text);
  }
  return files.assertFinal();
}

function entrySource(dir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { createHmac } from "node:crypto";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { NoopDomainEventDispatcher } from ${J(join(dir, "host/events.ts"))};
import { requestContextStore } from ${J(join(dir, "platform/obs/als.ts"))};
import { baseLogger } from ${J(join(dir, "platform/obs/log.ts"))};
import { Account } from ${J(join(dir, "people/account.ts"))};
import { AccountRepository } from ${J(join(dir, "people/account.repository.ts"))};
import { Tariff } from ${J(join(dir, "people/tariff.ts"))};
import { TariffRepository } from ${J(join(dir, "people/tariff.repository.ts"))};
import { historyFrame, openAccountHistory, openTariffHistory } from ${J(join(dir, "people/history.store.ts"))};

const A1 = ${J(A1)}, B1 = ${J(B1)};

export async function run() {
  process.env.HISTORY_PSEUDONYM_KEY = ${J(KEY)};
  const pg = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    ${applyMigrationsStmt(dir, "pg")}
    const db = drizzle(pg, { schema });
    const as = (id, tenantId, operatingOrg, fn) =>
      requestContextStore.run({
        correlationId: "req-" + id, currentUser: { id, tenantId, operatingOrg, role: "admin", email: id + "@x.test" },
        actorId: id, locale: "en", startedAt: 0, scopeId: "s-" + id, parentId: null, traceId: "t", spanId: "s", log: baseLogger,
      }, fn);
    const accounts = (tx) => new AccountRepository(tx, NoopDomainEventDispatcher);
    const rows = async () => (await pg.query("select * from people.audit_records order by at, action")).rows;
    const lineages = async () => (await pg.query("select * from people.provenance_records")).rows;
    const create = (label) => as("carol", A1, A1, () => db.transaction(async (tx) => {
      const a = Account.create({ label, phone: "555-0100" });
      await accounts(tx).save(a);
      const saved = await accounts(tx).getById(a.id);
      await openAccountHistory(tx).append(saved, { action: "create", operationId: "createAccount", before: null, after: accounts(tx).toWire(saved) });
      return saved;
    }));
    const tick = () => new Promise((r) => setTimeout(r, 5));

    const one = await create("one");
    await tick();
    const two = await create("two");
    const [first] = await rows();
    check("owner and frame: an entry holds the row's tenant, the caller and the request",
      first.tenant_id === A1 && first.operating_org === A1 && first.actor.id === "carol" && !("email" in first.actor) &&
        first.correlation_id === "req-carol" && first.scope_id === "s-carol" && first.target_type === "Account", first);
    check("tagged: the value is not stored, its name is",
      !JSON.stringify(await rows()).includes("555-0100") && JSON.stringify(first.after).includes('"phone"'), first.after);

    // A caller of B1 working in A1, recorded from a frame of its own.
    await tick();
    const frame = await as("sam", B1, A1, async () => historyFrame());
    const charged = await as("carol", A1, A1, () => db.transaction(async (tx) => {
      const a = await accounts(tx).getById(one.id);
      const before = accounts(tx).toWire(a);
      a.charge(5);
      await accounts(tx).save(a);
      await openAccountHistory(tx).append(a, { action: "charge", operationId: "chargeAccount", before, after: accounts(tx).toWire(a), by: frame });
      await openAccountHistory(tx).lineage(a);
      await openAccountHistory(tx).lineage(a);
      return a;
    }));
    const last = (await rows()).at(-1);
    check("owner: another tenant's caller leaves the row's tenant as the owner", last.tenant_id === A1 && last.actor.homeOrg === B1, last);
    check("frame: a write recorded with its own frame names that frame's caller",
      last.actor.id === "sam" && last.correlation_id === "req-sam", last);
    const stored = await lineages();
    check("lineage: one drained write is stored once", stored.length === 1 && stored[0].field === "total" && stored[0].actor_id === "carol", stored);

    const kept = [(await rows()).length, (await lineages()).length];
    await as("carol", A1, A1, () => db.transaction(async (tx) => {
      const a = await accounts(tx).getById(one.id);
      a.charge(1);
      await openAccountHistory(tx).append(a, { action: "charge", operationId: "chargeAccount", before: null, after: null });
      await openAccountHistory(tx).lineage(a);
      throw new Error("undo");
    })).catch((err) => { if (err.message !== "undo") throw err; });
    check("atomic: a transaction that rolls back takes its rows with it",
      [(await rows()).length, (await lineages()).length].join() === kept.join(), kept);

    const trail = await as("carol", A1, A1, () => openAccountHistory(db).trail(charged));
    check("trail: the row's own entries, oldest first",
      trail.map((r) => r.action).join() === "create,charge" && (await as("carol", A1, A1, () => openAccountHistory(db).trail(two))).length === 1, trail);
    const id = "actor_" + createHmac("sha256", ${J(KEY)}).update(A1 + "\\u0000" + "sam").digest("hex").slice(0, 24);
    check("resolved: another tenant's actor is an opaque id, the tenant's own is kept",
      trail[1].actor.id === id && trail[1].actor.role === null && !JSON.stringify(trail).includes(B1) && trail[0].actor.id === "carol", trail.map((r) => r.actor));

    const shared = await as("sam", B1, B1, () => db.transaction(async (tx) => {
      const t = Tariff.create({ code: "T" });
      await new TariffRepository(tx, NoopDomainEventDispatcher).save(t);
      await openTariffHistory(tx).append(t, { action: "create", operationId: "createTariff", before: null, after: null });
      return t;
    }));
    const [tariff] = await openTariffHistory(db).trail(shared);
    check("owner: a row no tenant owns has no owner, and its actor is kept as stored",
      tariff.tenantId === null && tariff.actor.id === "sam", tariff);
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await pg.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** Generate the model, add its store, bundle the entry, run the checks. */
export async function runHistoryStoreChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-history-store-"));
  const workDir = join(HERE, ".work", "history-store");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "history-store.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const dir = join(genDir, "d");
    for (const [file, text] of await renderedStore(src)) writeFileSync(join(dir, file), text);
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(dir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runHistoryStoreChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} history-store checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
