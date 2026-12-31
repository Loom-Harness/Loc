// How a repository works, on each adapter, through its `work` (`repository-work.ddd`), per way a
// row is stored.
//
// For its caller: each repository is opened for bo of `globex`, for ann of `acme` or for
// nobody:
//
//   read     by id, by ids and the list answer bo's rows and none of ann's, where the
//            filter stands on the table and where it runs over the loaded row; an
//            `exists` looks among bo's rows alone.  Nobody is answered no row, and
//            never ann's
//   compare  a predicate that names the user compares with bo
//   stamp    a row bo creates carries his tenant and his id, and so does its change
//   own      opened for ann, it answers hers
//   nobody   reads no row of a tenant and stores none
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
// `run-mikroorm.mjs` runs it after the corpus.  `test/system/repository-work.test.ts` runs the
// checks of Drizzle on every PR, on PGlite: what only the run on Postgres needs is imported
// there.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { importRepositories } from "./repositories.mjs";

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

/** Drizzle on one PGlite, whose `migrations` are given as statements. */
export const pgliteStore = (migrations) => (dir, context) => `
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from ${J(join(dir, `${context}/schema.ts`))};
const client = new PGlite();
const db = drizzle(client, { schema });
const open = async () => ({
  db,
  migrate: async () => { for (const statement of ${J(migrations)}) await client.exec(statement); },
  transaction: (body) => db.transaction(body),
  query: async (sql, values = []) => (await client.query(sql.replace("?", "$1"), values)).rows,
  close: async () => {},
});
`;

/** The model as `adapter` runs it.  Only Drizzle scopes a stream of events by tenant, so
 *  there the ledger belongs to one. */
export const modelFor = (adapter, text) => {
  const model = text.replace("platform: node", `platform: node { persistence: ${adapter} }`);
  if (adapter !== "drizzle") return model;
  return model
    .replace("aggregate Ledger persistedAs: eventLog {", "aggregate Ledger persistedAs: eventLog, is tenantOwned {")
    .replace("event Opened {", "event Opened is tenantOwned {")
    .replace("event Noted {", "event Noted is tenantOwned {");
};

export const entrySource = (dir, adapter, store = STORES[adapter]) => `
${store(dir, "desk")}
import { migrate } from ${J(join(dir, "platform/migrate.ts"))};
import { callerOf } from ${J(join(dir, "platform/auth/callers.ts"))};
import { principalOf } from ${J(join(dir, "platform/auth/middleware.ts"))};
import { anonymousScope } from ${J(join(dir, "platform/store.ts"))};${importRepositories(dir)}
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

export async function run() {
  const checks = [];
  const store = await open();
  try {
    await (store.migrate ?? (() => migrate(store.db, { migrationsFolder: "./migrations" })))();
    const events = { dispatch: async () => {} };
    const [annsCaller, bosCaller] = [ann, bo].map((claims) => callerOf(principalOf(claims)));
    const opened = (Repository, caller) => repository(Repository, { db: store.db, caller, tenant: "tenant" });
    /** Opened for bo on \`db\`, raising to \`to\`. */
    const bos = (Repository, db = store.db, to = events) =>
      repository(Repository, { db, caller: bosCaller, events: to, tenant: "tenant" });
    const items = (list) => (Array.isArray(list) ? list : list.items).map((r) => r.id);
    const list = async (repo) => items(await repo.all(1, 50, "", ""));
    // Counted in the table: a row stored without its tenant is one that nobody can read.
    const refusesNobody = async (name, Row, Repository, hers, table) => {
      const repo = opened(Repository, anonymousScope());
      const read = async (run) => run().then((x) => x, (e) => e.constructor.name + ": " + e.message);
      const seen = {
        byId: await read(async () => (await repo.findById(hers.id)) === null),
        byIds: await read(async () => (await repo.findManyByIds([hers.id])).length === 0),
        list: await read(async () => (repo.all ? await list(repo) : await repo.findAll()).length === 0),
      };
      const refused = (x) => x === true || /answers its rows to a signed-in user only|nobody signed in to this work/.test(x);
      checks.push({ name: "nobody reads no row: " + name, ok: Object.values(seen).every(refused), detail: seen });
      const lost = Row.create({ title: "t" });
      const why = await read(async () => { await repo.insert(lost); return "saved"; });
      const [{ n }] = await store.query("select count(*) as n from desk." + table[0] + " where " + table[1] + " = ?", [lost.id]);
      checks.push({ name: "nobody stores no row: " + name, ok: /^ForbiddenError: /.test(why) && Number(n) === 0, detail: { why, stored: n } });
    };
    const tables = ${J(TABLES)};
    for (const [name, [Row, Repository]] of Object.entries({ ${Object.keys(SHAPES).map((n) => `${n}: [${n}, ${n}Repository]`).join(", ")} })) {
      const hers = Row.create({ title: "t" });
      {
        const check = (what, ok, detail) => checks.push({ name: what + ": " + name, ok, detail });
        const forAnn = opened(Repository, annsCaller);
        const forBo = opened(Repository, bosCaller);
        await forAnn.insert(hers);
        const his = Row.create({ title: "t" });
        await forBo.insert(his);

        check("stamp: a new row", his.tenant === GLOBEX && his.createdBy === "bo", { tenant: his.tenant, by: his.createdBy });
        const byId = [await forBo.findById(his.id), await forBo.findById(hers.id)].map((r) => r?.id ?? null);
        check("read: by id", byId[0] === his.id && byId[1] === null, byId);
        const many = (await forBo.findManyByIds([his.id, hers.id])).map((r) => r.id);
        check("read: by ids", many.join() === his.id, many);
        const listed = await list(forBo);
        check("read: the list", listed.join() === his.id, listed);

        const again = await forBo.findById(his.id);
        again._updatedBy = "someone";
        await forBo.save(again);
        const changed = await forBo.findById(his.id);
        check("stamp: a changed row", changed.updatedBy === "bo" && changed.createdBy === "bo", { by: changed.updatedBy, first: changed.createdBy });

        const own = await list(forAnn);
        check("own: the rows of ann", own.join() === hers.id && hers.createdBy === "ann", { own, by: hers.createdBy });

        const nobody = await list(opened(Repository, anonymousScope())).then((ids) => ids.join(), () => "");
        check("read: nobody is answered no row", nobody === "", nobody);
        if (name === "Plain") {
          // ann has the tag, and bo has none.
          await opened(TagRepository, annsCaller).insert(Tag.create({ title: "t" }));
          const tagged = [await forBo.findTagged("t"), await forAnn.findTagged("t")].map((rows) => rows.map((x) => x.id).join());
          check("read: a row another one must exist for", tagged[0] === "" && tagged[1] === hers.id, tagged);
          const mine = async (repo) => (await repo.findMineTitled("t")).map((x) => x.id).join();
          check("compare: the user of a criterion", (await mine(forBo)) === his.id && (await mine(forAnn)) === hers.id, { bo: await mine(forBo), ann: await mine(forAnn) });
        }
      }
      await refusesNobody(name, Row, Repository, hers, tables[name]);
    }
    if (${adapter === "drizzle"}) {
      const hers = Ledger.create({ title: "t" });
      {
        const [forAnn, forBo] = [opened(LedgerRepository, annsCaller), opened(LedgerRepository, bosCaller)];
        const his = Ledger.create({ title: "t" });
        await forAnn.insert(hers);
        await forBo.insert(his);
        const ids = async (read) => (await read).map((r) => r?.id ?? null).join();
        const seen = {
          tenant: his.tenant === GLOBEX && hers.tenant === ACME,
          byId: (await ids(Promise.all([forBo.findById(his.id), forBo.findById(hers.id)]))) === his.id + ",",
          byIds: (await ids(forBo.findManyByIds([his.id, hers.id]))) === his.id,
          list: (await ids(forBo.findAll())) === his.id && (await ids(forAnn.findAll())) === hers.id,
          nobody: (await ids(opened(LedgerRepository, anonymousScope()).findAll()).catch(() => "")) === "",
        };
        checks.push({ name: "read and stamp: Ledger", ok: Object.values(seen).every(Boolean), detail: seen });
      }
      await refusesNobody("Ledger", Ledger, LedgerRepository, hers, tables.Ledger);
    }
    const other = await open();
    try {
      const shapes = { ${Object.keys(SHAPES).map((n) => `${n}: [${n}, ${n}Repository]`).join(", ")}, Ledger: [Ledger, LedgerRepository] };
      for (const [name, [Row, Repository]] of Object.entries(shapes)) {
        {
          const check = (what, ok, detail) => checks.push({ name: what + ": " + name, ok, detail });
          const reader = bos(Repository, other.db, events);
          const stored = async (row) => (await reader.findById(row.id)) !== null;
          const raising = () => { const row = Row.create({ title: "t" }); row.announce(); return row; };
          const refused = (run) => run.then(() => null, (e) => e);

          const lost = raising();
          const unrecorded = bos(Repository, store.db, { ...events, recordDurable: async () => { throw Object.assign(new Error("no outbox"), { code: "23505" }); } });
          const why = await refused(unrecorded.insert(lost));
          check("whole: an event that cannot be recorded", why?.message === "no outbox" && !(await stored(lost)), { why: why?.message, stored: await stored(lost) });

          const kept = raising();
          const seen = [];
          const listening = bos(Repository, store.db, { dispatch: async () => { seen.push(await stored(kept)); throw Object.assign(new Error("listener"), { code: "23505" }); } });
          const said = await refused(listening.insert(kept));
          check("after: a listener sees the committed row", seen.length > 0 && seen[0], seen);
          check("after: a listener's error is its own", said?.message === "listener" && (await stored(kept)), { said: said?.message });

          const joined = Row.create({ title: "t" });
          let inside;
          await refused(store.transaction(async (tx) => {
            const repo = bos(Repository, tx, events);
            await repo.insert(joined);
            inside = (await repo.findById(joined.id)) !== null;
            throw new Error("undo");
          }));
          check("joined: a rollback takes the row along", inside === true && !(await stored(joined)), { inside, stored: await stored(joined) });

          const raced = raising();
          await bos(Repository, store.db, events).insert(raced);
          const [first, second] = [await reader.findById(raced.id), await reader.findById(raced.id)];
          first.announce();
          second.announce();
          const heard = [];
          const writer = bos(Repository, store.db, { dispatch: async (e) => { heard.push(e.type); } });
          await writer.save(first);
          const behind = await refused(writer.save(second));
          check("lost: the later of two saves", behind?.constructor.name === "ConcurrencyError" && heard.length === 1, { why: behind?.message, heard });

          // The first save holds its transaction open while the second one runs.
          const [here, there] = [await reader.findById(raced.id), await reader.findById(raced.id)];
          here.announce();
          there.announce();
          let release;
          const held = new Promise((done) => { release = done; });
          let written;
          const wrote = new Promise((done) => { written = done; });
          const slow = bos(Repository, store.db, { dispatch: async () => {}, recordDurable: async (raised) => { written(); await held; return raised; } });
          const winner = refused(slow.save(here));
          await Promise.race([wrote, winner]);
          const told = [];
          let over = false;
          const loser = refused(bos(Repository, other.db, { dispatch: async (e) => { told.push(e.type); } }).save(there)).finally(() => { over = true; });
          await new Promise((done) => setTimeout(done, 300));
          const waited = !over;
          release();
          const [won, lostRace] = [await winner, await loser];
          check("lost: the loser of two saves at once", waited && won === null && lostRace?.constructor.name === "ConcurrencyError" && told.length === 0, { waited, won: won?.message, lost: lostRace?.constructor.name + ": " + lostRace?.message, told });

          const behindRow = await reader.findById(raced.id);
          behindRow.announce();
          const threw = await refused(listening.save(behindRow));
          behindRow.announce();
          const secondTry = await refused(bos(Repository, store.db, events).save(behindRow));
          check("version: behind the row when a dispatcher throws", threw?.message === "listener" && secondTry?.constructor.name === "ConcurrencyError", { threw: threw?.message, secondTry: secondTry?.message });
        }
      }
      {
        const repo = bos(PlainRepository);
        const count = async (id) => [
          (await repo.findById(id)) !== null,
          Number((await other.query("select count(*) as n from desk.lines where plain_id = ?", [id]))[0].n),
        ].join();
        const broken = Plain.create({ title: "t" });
        broken.addLine("a");
        broken.addLine(null);
        const why = await repo.insert(broken).then(() => null, (e) => e.message);
        checks.push({ name: "whole: a part that is refused", ok: why !== null && (await count(broken.id)) === "false,0", detail: { why, left: await count(broken.id) } });

        const owner = Plain.create({ title: "t" });
        owner.addLine("a");
        await repo.insert(owner);
        await other.query("create function desk.refuse() returns trigger language plpgsql as $$ begin raise exception 'kept'; end $$");
        await other.query("create trigger refuse before delete on desk.lines for each row execute function desk.refuse()");
        const kept = await repo.remove(owner).then(() => null, (e) => e.message);
        checks.push({ name: "whole: a part that cannot be deleted", ok: kept !== null && (await count(owner.id)) === "true,1", detail: { kept, left: await count(owner.id) } });
      }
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
import { DATABASES, onDatabase, registerDatabase } from ${J(join(dir, "platform/databases.ts"))};
import { anonymousScope } from ${J(join(dir, "platform/store.ts"))};${importRepositories(dir)}
import { Car } from ${J(join(dir, "fleet/car.ts"))};
import { CarRepository } from ${J(join(dir, "fleet/car.repository.ts"))};
import { Truck } from ${J(join(dir, "fleet/truck.ts"))};
import { TruckRepository } from ${J(join(dir, "fleet/truck.repository.ts"))};
import { VehicleRepository } from ${J(join(dir, "fleet/vehicle.repository.ts"))};

export async function run() {
  const checks = [];
  const [first, second] = DATABASES.map((d) => d.name);
  const stores = [await open(), await open(second)];
  try {
    for (const [i, name] of [first, second].entries()) {
      registerDatabase(name, stores[i].db);
      await migrate(stores[i].db, { migrationsFolder: "./migrations", database: name });
    }
    const opened = (Repository) => repository(Repository, { db: (name) => onDatabase(name, stores[0].db), caller: anonymousScope() });
    const car = Car.create({ plate: "C", seats: 4 });
    const truck = Truck.create({ plate: "T", payloadKg: 9 });
    await opened(CarRepository).insert(car);
    await opened(TruckRepository).insert(truck);
    const both = [car.id, truck.id].sort().join();
    const vehicles = opened(VehicleRepository);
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
  const { default: pg } = await import("pg");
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
    const { resetDatabase } = await import("./cases.mjs");
    for (const url of urls) await resetDatabase(url);
    const entry = join(dir, "work-entry.mts");
    const bundle = join(dir, "work-entry.mjs");
    writeFileSync(entry, entryOf(dir, adapter));
    const { build } = await import("esbuild");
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
  const { reportChecks } = await import("./mikro-app.mjs");
  let ok = true;
  for (const adapter of process.argv[2] ? [process.argv[2]] : Object.keys(STORES)) {
    process.stdout.write(`▶ ${adapter}\n`);
    ok = reportChecks(await runRepositoryWorkChecks({ databaseUrl, adapter })) && ok;
  }
  process.exit(ok ? 0 : 1);
}
