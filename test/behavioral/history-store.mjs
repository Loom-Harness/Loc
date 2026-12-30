// The history store (`src/generator/typescript/emit/history-store.ts`) of the app
// generated from `history-store.ddd`, run on PGlite.  Each check names what it
// rests on:
//
//   owner     an entry belongs to the tenant of the row, whoever ran the command
//   frame     the actor, the operating tenant and the request are the caller's
//   lineage   the drained lineage is stored once, with the ids of its request
//   atomic    rows written in a transaction that rolls back are gone
//   trail     a trail holds its own row's entries only, oldest first
//   page      a page of a trail is ordered by time, then by id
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

const A1 = "a0000000-0000-4000-8000-000000000001";
const B1 = "b0000000-0000-4000-8000-000000000001";
const KEY = "history-store-test-key";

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
import { Rating } from ${J(join(dir, "people/rating.ts"))};
import { RatingRepository } from ${J(join(dir, "people/rating.repository.ts"))};
import { runCommand } from ${J(join(dir, "platform/obs/command.ts"))};
import { ambientWork } from ${J(join(dir, "platform/ambient-work.ts"))};
import { pass as mark } from ${J(join(dir, "platform/gate.ts"))};
import { unboundedWork } from ${J(join(dir, "platform/work.ts"))};
import { openAccountHistory, openRatingHistory, openTariffHistory } from ${J(join(dir, "people/history.store.ts"))};

const A1 = ${J(A1)}, B1 = ${J(B1)};

// A row as its gates module marks it, for a store without an entry.
const pass = (row, as) => mark(unboundedWork(null, () => null, null), row, as);

export async function run() {
  process.env.HISTORY_PSEUDONYM_KEY = ${J(KEY)};
  const pg = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    ${applyMigrationsStmt(dir, "pg")}
    const db = drizzle(pg, { schema });
    const as = (id, tenantId, operatingTenant, command, fn) =>
      requestContextStore.run({
        correlationId: "req-" + id, currentUser: { id, tenantId, operatingTenant, role: "admin", email: id + "@x.test" },
        actorId: id, locale: "en", startedAt: 0, scopeId: "s-" + id, parentId: null, traceId: "t", spanId: "s", log: baseLogger,
      }, () => runCommand(command, fn));
    // The caller of the frame a step runs in, as a body holds it.
    const me = () => ambientWork(db, NoopDomainEventDispatcher).caller;
    const accounts = (tx) => new AccountRepository(ambientWork(tx, NoopDomainEventDispatcher));
    const rows = async () => (await pg.query("select * from people.audit_entries order by at")).rows;
    const lineages = async () => (await pg.query("select * from people.provenance_records")).rows;
    const create = (label) => as("carol", A1, A1, "create", () => db.transaction(async (tx) => {
      const a = Account.create({ label, phone: "555-0100" });
      await accounts(tx).insert(pass(a, "new"));
      return await accounts(tx).getById(a.id);
    }));
    const tick = () => new Promise((r) => setTimeout(r, 5));

    const one = await create("one");
    await tick();
    const two = await create("two");
    const [first] = await rows();
    check("owner and frame: an entry holds the row's tenant, the caller and the request",
      first.tenant_id === A1 && first.operating_tenant === A1 && first.actor.id === "carol" && !("email" in first.actor) &&
        first.correlation_id === "req-carol" && first.target_type === "Account", first);
    // A caller of B1 working in A1.
    await tick();
    const charged = await as("sam", B1, A1, "charge", () => db.transaction(async (tx) => {
      const a = await accounts(tx).getById(one.id);
      a.charge(5);
      await accounts(tx).save(pass(a, "changed"));
      await openAccountHistory(tx, me()).lineage(a);
      await openAccountHistory(tx, me()).lineage(a);
      return a;
    }));
    const last = (await rows()).at(-1);
    check("owner: another tenant's caller leaves the row's tenant as the owner",
      last.tenant_id === A1 && last.actor.homeTenant === B1 && last.actor.id === "sam" && last.correlation_id === "req-sam", last);
    const stored = await lineages();
    check("lineage: one drained write is stored once", stored.length === 1 && stored[0].field === "total" && stored[0].actor_id === "sam", stored);
    check("lineage: it holds the ids of the request", stored[0].correlation_id === "req-sam" && stored[0].scope_id === "s-sam", stored);
    check("lineage: another tenant's caller leaves the row's tenant as the owner", stored[0].tenant_id === A1, stored);

    const kept = [(await rows()).length, (await lineages()).length];
    await as("carol", A1, A1, "charge", () => db.transaction(async (tx) => {
      const a = await accounts(tx).getById(one.id);
      a.charge(1);
      await accounts(tx).save(pass(a, "changed"));
      await openAccountHistory(tx, me()).lineage(a);
      throw new Error("undo");
    })).catch((err) => { if (err.message !== "undo") throw err; });
    check("atomic: a transaction that rolls back takes its rows with it",
      [(await rows()).length, (await lineages()).length].join() === kept.join(), kept);

    const trail = await as("carol", A1, A1, "read", () => openAccountHistory(db, me()).trail(charged));
    check("trail: the row's own entries, oldest first",
      trail.map((r) => r.action).join() === "create,charge" && (await as("carol", A1, A1, "read", () => openAccountHistory(db, me()).trail(two))).length === 1, trail);
    const id = "actor_" + createHmac("sha256", ${J(KEY)}).update(A1 + "\\u0000" + "sam").digest("hex").slice(0, 24);
    check("resolved: another tenant's actor is an opaque id, the tenant's own is kept",
      trail[1].actor.id === id && trail[1].actor.role === null && !JSON.stringify(trail).includes(B1) && trail[0].actor.id === "carol", trail.map((r) => r.actor));

    // Six more entries of the second account at one instant, stored in the opposite order of
    // their ids, read one a page.
    const twin = (n) => "00000000-0000-4000-8000-00000000000" + n;
    for (const n of [6, 5, 4, 3, 2, 1])
      await pg.query(
        "insert into people.audit_entries select (jsonb_populate_record(e, jsonb_build_object('id', $1::text, 'at', '2030-01-01T00:00:00Z'))).* from people.audit_entries e where target_id = $2 and at < '2030-01-01'",
        [twin(n), String(two.id)],
      );
    const pages = [];
    for (let n = 1; n <= 8; n++)
      pages.push(await as("carol", A1, A1, "read", () => openAccountHistory(db, me()).trailPage(two, n, 1)));
    check("page: entries of one instant are ordered by id, each on one page, none past the end",
      pages.slice(1).flatMap((p) => p.rows.map((r) => r.auditId)).join() === [1, 2, 3, 4, 5, 6].map(twin).join() &&
        pages[0].rows.length === 1 && pages.every((p) => p.total === 7),
      pages.map((p) => [p.total, p.rows.map((r) => r.auditId)]));
    const whole = await as("carol", A1, A1, "read", () => openAccountHistory(db, me()).trail(two));
    check("trail: entries of one instant are ordered by id",
      whole.slice(1).map((r) => r.auditId).join() === [1, 2, 3, 4, 5, 6].map(twin).join(), whole.map((r) => r.auditId));

    const shared = await as("sam", B1, B1, "create", () => db.transaction(async (tx) => {
      const t = Tariff.create({ code: "T" });
      await new TariffRepository(ambientWork(tx, NoopDomainEventDispatcher)).insert(pass(t, "new"));
      return t;
    }));
    const [tariff] = await openTariffHistory(db, me()).trail(shared);
    check("owner: a row no tenant owns keeps its actor as stored", tariff.actor.id === "sam", tariff);

    // Three calls: one that writes nothing, one through each branch.
    await as("carol", A1, A1, "assess", () => db.transaction(async (tx) => {
      const ratings = new RatingRepository(ambientWork(tx, NoopDomainEventDispatcher));
      const r = Rating.create({ title: "R" });
      await ratings.insert(pass(r, "new"));
      for (const [high, low] of [[20, 5], [5, 50], [20, 30]]) {
        r.assess(high, low);
        await ratings.save(pass(r, "changed"));
        await openRatingHistory(tx, me()).lineage(r);
      }
    }));
    const scored = (await lineages()).filter((l) => l.field === "score").sort((a, b) => a.computed_value - b.computed_value);
    check("lineage: a write inside a branch is stored with the inputs of the branch that ran",
      scored.map((l) => [l.computed_value, ...l.inputs.map((i) => i.path).sort()].join(" ")).join() === "6 high,600 high low" &&
        scored[0].snapshot_id !== scored[1].snapshot_id, scored);
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await pg.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks. */
export async function runHistoryStoreChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-history-store-"));
  const workDir = join(HERE, ".work", "history-store");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "history-store.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const dir = join(genDir, "d");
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
