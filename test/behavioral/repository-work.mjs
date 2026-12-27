// How a repository works, on each adapter, through its `work` (`repository-work.ddd`), per way a
// row is stored.
//
// For its caller, whoever the ambient frame names: each repository is opened here for bo
// of `globex`, or for nobody, inside a request of ann of `acme`:
//
//   read     by id, by ids and the list answer bo's rows and none of ann's, where the
//            filter stands on the table and where it runs over the loaded row; an
//            `exists` looks among bo's rows alone.  Nobody is answered no row, and
//            never ann's
//   compare  a predicate that names the user compares with bo
//   stamp    a row bo creates carries his tenant and his id, and so does its change
//   ambient  opened as today's code does, it still works for ann
//   no frame opened as today's code does where no request, event or tick runs: it is
//            opened for nobody, reads no row of a tenant and stores none
//
// In one transaction:
//
//   whole    a save whose event cannot be recorded, or one of whose parts is refused,
//            stores nothing; a delete that cannot remove a part removes nothing
//   after    a listener runs once the row is committed, and its own error is not taken
//            for the save's
//   joined   opened on a transaction, it writes in it: a rollback takes the row along
//   lost     of two saves of one row the later is refused, also when they run at once on
//            two connections, and stores nothing.  Only its own write can lose that race:
//            a unique violation from recording an event stays what it is
//   version  a saved object has its new version once its events are out: when a dispatcher
//            throws, the row is stored and the object is behind it
//
// On its own database (`repository-databases.ddd`), whatever handle it is opened with:
//
//   base     each read of an abstract base answers the rows of the database its context
//            keeps them in, not of the one the handle is on
//
//   node repository-work.mjs     over the Postgres at DATABASE_URL, whose schemas
//                                  are dropped first, and those of `<database>_second`
//
// `run-mikroorm.mjs` runs it after the corpus.

import { build } from "esbuild";
import pg from "pg";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resetDatabase } from "./cases.mjs";
import { reportChecks } from "./mikro-app.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

/** Aggregate → how its rows are stored. */
const SHAPES = { Plain: "columns", Embedded: "columns and JSON parts", Document: "one JSON document" };
/** Its table, and the column that holds a row's id. */
const TABLES = {
  Plain: ["plains", "id"],
  Embedded: ["embeddeds", "id"],
  Document: ["documents", "id"],
  Ledger: ["desk_events", "stream_id"],
};
const stem = (name) => name[0].toLowerCase() + name.slice(1);

/** How the entry reaches the database, per adapter: `open()` answers a handle for
 *  repositories, one transaction on it, a plain query and what closes it.  With a name,
 *  on the second database. */
const STORES = {
  mikroorm: (dir) => `
import { MikroORM } from "@mikro-orm/postgresql";
import config, * as configs from ${J(join(dir, "mikro-orm.config.ts"))};
const { mikroConfigFor } = configs;
const open = async (name) => {
  const orm = await MikroORM.init(name ? mikroConfigFor(process.env.DATABASE_URL_SECOND, name) : config);
  return {
    db: orm.em,
    transaction: (body) => orm.em.transactional(body),
    query: (sql, values = []) => orm.em.execute(sql, values),
    close: () => orm.close(true),
  };
};
`,
  drizzle: (dir, context) => `
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from ${J(join(dir, `${context}/schema.ts`))};
const open = async (name) => {
  const pool = new pg.Pool({ connectionString: name ? process.env.DATABASE_URL_SECOND : process.env.DATABASE_URL });
  const db = drizzle(pool, { schema });
  return {
    db,
    transaction: (body) => db.transaction(body),
    query: async (sql, values = []) => (await pool.query(sql.replace("?", "$1"), values)).rows,
    close: () => pool.end(),
  };
};
`,
};

/** The model as `adapter` runs it.  Only Drizzle scopes a stream of events by tenant, so
 *  there the ledger belongs to one. */
const modelFor = (adapter, text) => {
  const model = text.replace("platform: node", `platform: node { persistence: ${adapter} }`);
  if (adapter !== "drizzle") return model;
  return model
    .replace("aggregate Ledger persistedAs: eventLog {", "aggregate Ledger persistedAs: eventLog, is tenantOwned {")
    .replace("event Opened {", "event Opened is tenantOwned {")
    .replace("event Noted {", "event Noted is tenantOwned {");
};

const entrySource = (dir, adapter) => `
${STORES[adapter](dir, "desk")}
import { migrate } from ${J(join(dir, "platform/migrate.ts"))};
import { runAsUser } from ${J(join(dir, "platform/auth/middleware.ts"))};
import { anonymousScope, principalScope } from ${J(join(dir, "platform/store.ts"))};
import { unboundedWork } from ${J(join(dir, "platform/work.ts"))};
import { ambientWork } from ${J(join(dir, "platform/ambient-work.ts"))};
import { pass as mark } from ${J(join(dir, "platform/gate.ts"))};
${Object.keys(SHAPES)
  .map((n) => `import { ${n} } from ${J(join(dir, `desk/${stem(n)}.ts`))};\nimport { ${n}Repository } from ${J(join(dir, `desk/${stem(n)}.repository.ts`))};`)
  .join("\n")}
import { Tag } from ${J(join(dir, "desk/tag.ts"))};
import { TagRepository } from ${J(join(dir, "desk/tag.repository.ts"))};
import { Ledger } from ${J(join(dir, "desk/ledger.ts"))};
import { LedgerRepository } from ${J(join(dir, "desk/ledger.repository.ts"))};

const ACME = "11111111-1111-4111-8111-111111111111";
const GLOBEX = "22222222-2222-4222-8222-222222222222";
const ann = { id: "ann", tenantId: ACME, role: "staff" };
const bo = { id: "bo", tenantId: GLOBEX, role: "staff" };

// A row as its gates module marks it, for a store without an entry.
const pass = (row, as) => mark(unboundedWork(null, () => null, null), row, as);

export async function run() {
  const checks = [];
  const store = await open();
  try {
    await migrate(store.db, { migrationsFolder: "./migrations" });
    const events = { dispatch: async () => {} };
    const delivery = { record: async (raised) => raised, deliver: async () => {}, failed: (_r, e) => { throw e; }, unwritten: (_c, e) => { throw e; } };
    const boScope = await runAsUser(bo, async () => principalScope({ ...bo, operatingTenant: GLOBEX }, GLOBEX));
    const opened = (Repository, caller) => {
      const work = caller ? unboundedWork(store.db, () => caller, delivery) : ambientWork(store.db, events);
      return new Repository(work);
    };
    const items = (list) => (Array.isArray(list) ? list : list.items).map((r) => r.id);
    const list = async (repo) => items(await repo.all(1, 50, "", ""));
    // Counted in the table: a row stored without its tenant is one that nobody can read.
    const frameless = async (name, Row, Repository, hers, table) => {
      const repo = opened(Repository);
      const read = async (run) => run().then((x) => x, (e) => e.constructor.name + ": " + e.message);
      const seen = {
        byId: await read(async () => (await repo.findById(hers.id)) === null),
        byIds: await read(async () => (await repo.findManyByIds([hers.id])).length === 0),
        list: await read(async () => (repo.all ? await list(repo) : await repo.findAll()).length === 0),
      };
      const refused = (x) => x === true || /answers its rows to a signed-in user only|nobody signed in to this work/.test(x);
      checks.push({ name: "no frame reads no row: " + name, ok: Object.values(seen).every(refused), detail: seen });
      const lost = Row.create({ title: "t" });
      const why = await read(async () => { await repo.insert(pass(lost, "new")); return "saved"; });
      const [{ n }] = await store.query("select count(*) as n from desk." + table[0] + " where " + table[1] + " = ?", [lost.id]);
      checks.push({ name: "no frame stores no row: " + name, ok: /^ForbiddenError: /.test(why) && Number(n) === 0, detail: { why, stored: n } });
    };
    const tables = ${J(TABLES)};
    for (const [name, [Row, Repository]] of Object.entries({ ${Object.keys(SHAPES).map((n) => `${n}: [${n}, ${n}Repository]`).join(", ")} })) {
      const hers = Row.create({ title: "t" });
      await runAsUser(ann, async () => {
        const check = (what, ok, detail) => checks.push({ name: what + ": " + name, ok, detail });
        const ambient = opened(Repository);
        const forBo = opened(Repository, boScope);
        await ambient.insert(pass(hers, "new"));
        const his = Row.create({ title: "t" });
        await forBo.insert(pass(his, "new"));

        check("stamp: a new row", his.tenantId === GLOBEX && his.createdBy === "bo", { tenant: his.tenantId, by: his.createdBy });
        const byId = [await forBo.findById(his.id), await forBo.findById(hers.id)].map((r) => r?.id ?? null);
        check("read: by id", byId[0] === his.id && byId[1] === null, byId);
        const many = (await forBo.findManyByIds([his.id, hers.id])).map((r) => r.id);
        check("read: by ids", many.join() === his.id, many);
        const listed = await list(forBo);
        check("read: the list", listed.join() === his.id, listed);

        const again = await forBo.findById(his.id);
        again._updatedBy = "someone";
        await forBo.save(pass(again, "changed"));
        const changed = await forBo.findById(his.id);
        check("stamp: a changed row", changed.updatedBy === "bo" && changed.createdBy === "bo", { by: changed.updatedBy, first: changed.createdBy });

        const own = await list(ambient);
        check("ambient: the request's own", own.join() === hers.id && hers.createdBy === "ann", { own, by: hers.createdBy });

        const nobody = await list(opened(Repository, anonymousScope())).then((ids) => ids.join(), () => "");
        check("read: nobody is answered no row", nobody === "", nobody);
        if (name === "Plain") {
          // ann has the tag, and bo has none.
          await new TagRepository(ambientWork(store.db, events)).insert(pass(Tag.create({ title: "t" }), "new"));
          const tagged = [await forBo.findTagged("t"), await ambient.findTagged("t")].map((rows) => rows.map((x) => x.id).join());
          check("read: a row another one must exist for", tagged[0] === "" && tagged[1] === hers.id, tagged);
          const mine = async (repo) => (await repo.findMineTitled("t")).map((x) => x.id).join();
          check("compare: the user of a criterion", (await mine(forBo)) === his.id && (await mine(ambient)) === hers.id, { bo: await mine(forBo), ann: await mine(ambient) });
        }
      });
      await frameless(name, Row, Repository, hers, tables[name]);
    }
    if (${adapter === "drizzle"}) {
      const hers = Ledger.create({ title: "t" });
      await runAsUser(ann, async () => {
        const [ambient, forBo] = [opened(LedgerRepository), opened(LedgerRepository, boScope)];
        const his = Ledger.create({ title: "t" });
        await ambient.insert(pass(hers, "new"));
        await forBo.insert(pass(his, "new"));
        const ids = async (read) => (await read).map((r) => r?.id ?? null).join();
        const seen = {
          tenant: his.tenantId === GLOBEX && hers.tenantId === ACME,
          byId: (await ids(Promise.all([forBo.findById(his.id), forBo.findById(hers.id)]))) === his.id + ",",
          byIds: (await ids(forBo.findManyByIds([his.id, hers.id]))) === his.id,
          list: (await ids(forBo.findAll())) === his.id && (await ids(ambient.findAll())) === hers.id,
          nobody: (await ids(opened(LedgerRepository, anonymousScope()).findAll()).catch(() => "")) === "",
        };
        checks.push({ name: "read and stamp: Ledger", ok: Object.values(seen).every(Boolean), detail: seen });
      });
      await frameless("Ledger", Ledger, LedgerRepository, hers, tables.Ledger);
    }
    const other = await open();
    try {
      const shapes = { ${Object.keys(SHAPES).map((n) => `${n}: [${n}, ${n}Repository]`).join(", ")}, Ledger: [Ledger, LedgerRepository] };
      for (const [name, [Row, Repository]] of Object.entries(shapes)) {
        await runAsUser(bo, async () => {
          const check = (what, ok, detail) => checks.push({ name: what + ": " + name, ok, detail });
          const reader = new Repository(ambientWork(other.db, events));
          const stored = async (row) => (await reader.findById(row.id)) !== null;
          const raising = () => { const row = Row.create({ title: "t" }); row.announce(); return row; };
          const refused = (run) => run.then(() => null, (e) => e);

          const lost = raising();
          const unrecorded = new Repository(ambientWork(store.db, { ...events, recordDurable: async () => { throw Object.assign(new Error("no outbox"), { code: "23505" }); } }));
          const why = await refused(unrecorded.insert(pass(lost, "new")));
          check("whole: an event that cannot be recorded", why?.message === "no outbox" && !(await stored(lost)), { why: why?.message, stored: await stored(lost) });

          const kept = raising();
          const seen = [];
          const listening = new Repository(ambientWork(store.db, { dispatch: async () => { seen.push(await stored(kept)); throw Object.assign(new Error("listener"), { code: "23505" }); } }));
          const said = await refused(listening.insert(pass(kept, "new")));
          check("after: a listener sees the committed row", seen.length > 0 && seen[0], seen);
          check("after: a listener's error is its own", said?.message === "listener" && (await stored(kept)), { said: said?.message });

          const joined = Row.create({ title: "t" });
          let inside;
          await refused(store.transaction(async (tx) => {
            const repo = new Repository(ambientWork(tx, events));
            await repo.insert(pass(joined, "new"));
            inside = (await repo.findById(joined.id)) !== null;
            throw new Error("undo");
          }));
          check("joined: a rollback takes the row along", inside === true && !(await stored(joined)), { inside, stored: await stored(joined) });

          const raced = raising();
          await new Repository(ambientWork(store.db, events)).insert(pass(raced, "new"));
          const [first, second] = [await reader.findById(raced.id), await reader.findById(raced.id)];
          first.announce();
          second.announce();
          const heard = [];
          const writer = new Repository(ambientWork(store.db, { dispatch: async (e) => { heard.push(e.type); } }));
          await writer.save(pass(first, "changed"));
          const behind = await refused(writer.save(pass(second, "changed")));
          check("lost: the later of two saves", behind?.constructor.name === "ConcurrencyError" && heard.length === 1, { why: behind?.message, heard });

          // The first save holds its transaction open while the second one runs.
          const [here, there] = [await reader.findById(raced.id), await reader.findById(raced.id)];
          here.announce();
          there.announce();
          let release;
          const held = new Promise((done) => { release = done; });
          let written;
          const wrote = new Promise((done) => { written = done; });
          const slow = new Repository(ambientWork(store.db, { dispatch: async () => {}, recordDurable: async (raised) => { written(); await held; return raised; } }));
          const winner = refused(slow.save(pass(here, "changed")));
          await Promise.race([wrote, winner]);
          const told = [];
          let over = false;
          const loser = refused(new Repository(ambientWork(other.db, { dispatch: async (e) => { told.push(e.type); } })).save(pass(there, "changed"))).finally(() => { over = true; });
          await new Promise((done) => setTimeout(done, 300));
          const waited = !over;
          release();
          const [won, lostRace] = [await winner, await loser];
          check("lost: the loser of two saves at once", waited && won === null && lostRace?.constructor.name === "ConcurrencyError" && told.length === 0, { waited, won: won?.message, lost: lostRace?.constructor.name + ": " + lostRace?.message, told });

          const behindRow = await reader.findById(raced.id);
          behindRow.announce();
          const threw = await refused(listening.save(pass(behindRow, "changed")));
          behindRow.announce();
          const secondTry = await refused(new Repository(ambientWork(store.db, events)).save(pass(behindRow, "changed")));
          check("version: behind the row when a dispatcher throws", threw?.message === "listener" && secondTry?.constructor.name === "ConcurrencyError", { threw: threw?.message, secondTry: secondTry?.message });
        });
      }
      await runAsUser(bo, async () => {
        const repo = new PlainRepository(ambientWork(store.db, events));
        const count = async (id) => [
          (await repo.findById(id)) !== null,
          Number((await other.query("select count(*) as n from desk.lines where plain_id = ?", [id]))[0].n),
        ].join();
        const broken = Plain.create({ title: "t" });
        broken.addLine("a");
        broken.addLine(null);
        const why = await repo.insert(pass(broken, "new")).then(() => null, (e) => e.message);
        checks.push({ name: "whole: a part that is refused", ok: why !== null && (await count(broken.id)) === "false,0", detail: { why, left: await count(broken.id) } });

        const owner = Plain.create({ title: "t" });
        owner.addLine("a");
        await repo.insert(pass(owner, "new"));
        await other.query("create function desk.refuse() returns trigger language plpgsql as $$ begin raise exception 'kept'; end $$");
        await other.query("create trigger refuse before delete on desk.lines for each row execute function desk.refuse()");
        const kept = await repo.remove(pass(owner, "removed")).then(() => null, (e) => e.message);
        checks.push({ name: "whole: a part that cannot be deleted", ok: kept !== null && (await count(owner.id)) === "true,1", detail: { kept, left: await count(owner.id) } });
      });
    } finally {
      await other.close();
    }
  } catch (err) {
    checks.push({ name: "harness", ok: false, detail: err instanceof Error ? err.stack : String(err) });
  } finally {
    await store.close();
  }
  return checks;
}
`;

/** The reads of an abstract base whose rows are in the second database, opened on the first. */
const databasesEntry = (dir, adapter) => `
${STORES[adapter](dir, "fleet")}
import { migrate } from ${J(join(dir, "platform/migrate.ts"))};
import { DATABASES, registerDatabase } from ${J(join(dir, "platform/databases.ts"))};
import { ambientWork } from ${J(join(dir, "platform/ambient-work.ts"))};
import { pass as mark } from ${J(join(dir, "platform/gate.ts"))};
import { unboundedWork } from ${J(join(dir, "platform/work.ts"))};
import { Car } from ${J(join(dir, "fleet/car.ts"))};
import { CarRepository } from ${J(join(dir, "fleet/car.repository.ts"))};
import { Truck } from ${J(join(dir, "fleet/truck.ts"))};
import { TruckRepository } from ${J(join(dir, "fleet/truck.repository.ts"))};
import { VehicleRepository } from ${J(join(dir, "fleet/vehicle.repository.ts"))};

// A row as its gates module marks it, for a store without an entry.
const pass = (row, as) => mark(unboundedWork(null, () => null, null), row, as);

export async function run() {
  const checks = [];
  const [first, second] = DATABASES.map((d) => d.name);
  const stores = [await open(), await open(second)];
  try {
    for (const [i, name] of [first, second].entries()) {
      registerDatabase(name, stores[i].db);
      await migrate(stores[i].db, { migrationsFolder: "./migrations", database: name });
    }
    const events = { dispatch: async () => {} };
    const handle = stores[0].db;
    const car = Car.create({ plate: "C", seats: 4 });
    const truck = Truck.create({ plate: "T", payloadKg: 9 });
    await new CarRepository(ambientWork(handle, events)).insert(pass(car, "new"));
    await new TruckRepository(ambientWork(handle, events)).insert(pass(truck, "new"));
    const both = [car.id, truck.id].sort().join();
    const vehicles = new VehicleRepository(ambientWork(handle, events));
    const reads = {
      "by id": async () => (await vehicles.findById(car.id))?.id === car.id && (await vehicles.findById(truck.id))?.id === truck.id,
      "by ids": async () => (await vehicles.findManyByIds([car.id, truck.id])).map((v) => v.id).join() === both,
      "the list": async () => (await vehicles.findAll()).map((v) => v.id).join() === both,
      "a page": async () => { const page = await vehicles.findPage(1, 10); return page.total === 2 && page.items.map((v) => v.id).join() === both; },
    };
    for (const [what, read] of Object.entries(reads)) {
      const got = await read().catch((e) => e.message);
      checks.push({ name: "base: " + what, ok: got === true, detail: got });
    }
  } catch (err) {
    checks.push({ name: "harness", ok: false, detail: err instanceof Error ? err.stack : String(err) });
  } finally {
    // MikroORM can wait for ever when it is closed right after a query failed.
    const enough = new Promise((done) => setTimeout(done, 5000).unref());
    await Promise.race([Promise.all(stores.map((store) => store.close())), enough]);
  }
  return checks;
}
`;

/** The Postgres beside the one at `url`, created when it is not there. */
async function secondDatabase(url) {
  const second = new URL(url);
  second.pathname += "_second";
  const name = second.pathname.slice(1);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query("select 1 from pg_database where datname = $1", [name]);
    if (rows.length === 0) await client.query(`create database "${name}"`);
  } finally {
    await client.end();
  }
  return second.href;
}

/** What `entryOf` runs in the app generated from `model` for one adapter, over the
 *  Postgres at `urls`, the first one first. */
async function runInApp(model, entryOf, adapter, urls) {
  process.env.DATABASE_URL = urls[0];
  if (urls[1]) process.env.DATABASE_URL_SECOND = urls[1];
  const genDir = mkdtempSync(join(tmpdir(), "loom-repository-work-"));
  try {
    const src = join(genDir, "system.ddd");
    writeFileSync(src, model);
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", join(genDir, "out")], { stdio: "pipe" });
    const dir = join(genDir, "out", "d");
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "pipe" });
    for (const url of urls) await resetDatabase(url);
    const entry = join(dir, "work-entry.mts");
    const bundle = join(dir, "work-entry.mjs");
    writeFileSync(entry, entryOf(dir, adapter));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    // The migration runner reads `migrations/` from the working directory.
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      return await run();
    } finally {
      process.chdir(cwd);
    }
  } catch (err) {
    return [{ name: "harness", ok: false, detail: err instanceof Error ? err.stack : String(err) }];
  } finally {
    delete process.env.DATABASE_URL_SECOND;
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** The checks for one adapter, over the Postgres at `databaseUrl`. */
export async function runRepositoryWorkChecks({ databaseUrl, adapter }) {
  const model = (file) => readFileSync(join(HERE, file), "utf8");
  const second = await secondDatabase(databaseUrl);
  try {
    return [
      ...(await runInApp(modelFor(adapter, model("repository-work.ddd")), entrySource, adapter, [databaseUrl])),
      ...(await runInApp(
        model("repository-databases.ddd").replace("platform: node", `platform: node { persistence: ${adapter} }`),
        databasesEntry,
        adapter,
        [databaseUrl, second],
      )),
    ];
  } finally {
    process.env.DATABASE_URL = databaseUrl;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const databaseUrl = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  let ok = true;
  for (const adapter of process.argv[2] ? [process.argv[2]] : Object.keys(STORES)) {
    process.stdout.write(`▶ ${adapter}\n`);
    ok = reportChecks(await runRepositoryWorkChecks({ databaseUrl, adapter })) && ok;
  }
  process.exit(ok ? 0 : 1);
}
