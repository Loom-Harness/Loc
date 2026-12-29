// The deletion of uploads no row holds, on the generated node code of
// `upload-cleanup.ddd`: a server and one look at a time, over two databases, on
// both adapters.
//
//   held      a file stays wherever a row holds it, and its record is settled
//   unheld    a file no row holds is marked by one look and deleted by a later one
//   race      a file a save was taking during a look, or takes while it is
//             deleted, is never lost
//   unread    a database that cannot be read stops the look: nothing is deleted
//   refusal   an upload older than a day is a field error that says to upload it
//             again; an older one with no record, or one a row holds, is taken
//   event     a file only an event carries is checked as one a field holds
//   start     the server itself looks when it starts
//
//   node upload-cleanup.mjs [drizzle|mikroorm]   (from test/behavioral, after `npm ci`)
//
// Needs a Postgres at ADMIN_DATABASE_URL (or DATABASE_URL) that may create
// databases.  `run-mikroorm.mjs` runs it on both adapters.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { closeSync, constants, existsSync, linkSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { startMockIssuer } from "./oidc-mock.mjs";
import { bearer } from "../support/bearer.mjs";
import { stopServer, waitForPortFree } from "./proc.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const ADMIN_URL = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
const PORT = Number(process.env.UPLOAD_CLEANUP_PORT ?? 8147);
const DATABASES = ["loom_upload_cleanup_a", "loom_upload_cleanup_b"];
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One look, then the end: what the server's hourly timer runs. */
const LOOK = {
  drizzle: `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
const open = async (url: string, _name: string) => drizzle(new pg.Pool({ connectionString: url }));
`,
  mikroorm: `
import { MikroORM } from "@mikro-orm/postgresql";
import { mikroConfigFor } from "./mikro-orm.config";
const open = async (url: string, name: string) => (await MikroORM.init(mikroConfigFor(url, name as never))).em;
`,
};
const LOOK_BODY = `
import { DATABASES, registerDatabase } from "./platform/databases";
import { cleanUploads } from "./host/upload-cleanup";
const handles: unknown[] = [];
for (const { name, url } of DATABASES) {
  const db = await open(process.env[url]!, name);
  registerDatabase(name, db as never);
  handles.push(db);
}
await cleanUploads(handles[0] as never).then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
`;

async function onAdmin(fn) {
  const c = new pg.Client({ connectionString: ADMIN_URL });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
const dropDatabases = () => onAdmin(async (c) => {
  for (const n of DATABASES) await c.query(`drop database if exists ${n} with (force)`);
});

async function runOn(persistence) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name: `${persistence}: ${name}`, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), "loom-upload-cleanup-"));
  const clients = [];
  let server;
  let log = "";
  try {
    await dropDatabases();
    await onAdmin(async (c) => {
      for (const n of DATABASES) await c.query(`create database ${n}`);
    });
    const src = join(genDir, "system.ddd");
    const model = readFileSync(join(HERE, "upload-cleanup.ddd"), "utf8");
    writeFileSync(src, persistence === "mikroorm"
      ? model.replace("platform: node\n", "platform: node { persistence: mikroorm }\n")
      : model);
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const cwd = join(genDir, "d");
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd, stdio: "pipe" });
    writeFileSync(join(cwd, "look.ts"), LOOK[persistence] + LOOK_BODY);

    const urls = DATABASES.map((n) => Object.assign(new URL(ADMIN_URL), { pathname: `/${n}` }).toString());
    const files = join(genDir, "uploads");
    // Its own log level: a check that ran before this one may have silenced the process.
    const env = { ...process.env, LOG_LEVEL: "info", PORT: String(PORT), UPLOADS_DIR: files, FILES_DIR: files, DATABASE_URL: urls[0], DATABASE_URL_SECOND: urls[1] };
    const base = `http://127.0.0.1:${PORT}`;
    const start = async () => {
      server = spawn("npm", ["run", "dev"], { cwd, env, stdio: "pipe", detached: true });
      server.stdout.on("data", (d) => (log += d));
      server.stderr.on("data", (d) => (log += d));
      for (let i = 0; ; i++) {
        if (await fetch(`${base}/ready`).then((r) => r.ok, () => false)) break;
        if (i > 600 || server.exitCode !== null) throw new Error(`the server did not start:\n${log.slice(-3000)}`);
        await sleep(100);
      }
    };
    await start();
    for (const connectionString of [urls[0], urls[1], urls[0]]) {
      const c = new pg.Client({ connectionString });
      await c.connect();
      clients.push(c);
    }
    const [first, second, holder] = clients;

    const claimsOf = (id) => ({ authorization: bearer({ id }) });
    const claims = claimsOf("ann");
    const send = async (method, path, body) => {
      const res = await fetch(base + path, { method, headers: { ...claims, "content-type": "application/json" }, body: J(body) });
      const text = await res.text();
      return { status: res.status, body: text === "" ? null : JSON.parse(text) };
    };
    const must = async (method, path, body) => {
      const res = await send(method, path, body);
      if (res.status >= 300) throw new Error(`${method} ${path}: ${J(res)}`);
      return res.body;
    };
    const create = async (path, body) => (await must("POST", path, body)).id;
    const upload = async (by = "ann") => {
      const form = new FormData();
      form.set("file", new Blob(["bytes"], { type: "text/plain" }), "a.txt");
      const res = await fetch(`${base}/api/files`, { method: "POST", headers: claimsOf(by), body: form });
      if (res.status !== 201) throw new Error(`upload → ${res.status} ${await res.text()}`);
      return await res.json();
    };
    const age = (file, hours) => first.query(`update d.__upload set uploaded_at = now() - make_interval(hours => $2) where key = $1`, [file.key, hours]);
    /** The earlier look was long enough ago for the next one to delete. */
    const waitOut = () => first.query("update d.__upload set unheld_at = unheld_at - interval '2 hours' where unheld_at is not null");
    const record = async (file) => {
      const [r] = (await first.query("select settled_at is not null as settled, unheld_at is not null as marked from d.__upload where key = $1", [file.key])).rows;
      return r === undefined ? "gone" : r.settled ? "settled" : r.marked ? "marked" : "new";
    };
    const there = (file) => existsSync(join(files, file.key));
    const look = () => {
      const r = spawnSync("npx", ["tsx", "look.ts"], { cwd, env, encoding: "utf8", timeout: 60_000 });
      return { status: r.status, out: r.stdout + r.stderr };
    };
    const mustLook = () => {
      const r = look();
      if (r.status !== 0) throw new Error(`the look failed: ${r.out}`);
    };
    const until = async (what, ok) => {
      for (let i = 0; i < 200; i++) {
        if (await ok()) return;
        await sleep(50);
      }
      throw new Error(`timed out: ${what}\n${log.slice(-2000)}`);
    };

    // --- held ---------------------------------------------------------------
    const held = [];
    const hold = async (where, attach) => {
      const file = await upload();
      await attach(file);
      held.push({ where, file });
    };
    const rel = await create("/api/rels", { title: "r" });
    const emb = await create("/api/embs", { title: "e" });
    const thing = () => create("/api/things", { title: "t" });
    const rowNaming = async (client, table, file) => (await client.query(`select 1 from ${table} t where strpos(t::text, $1) > 0`, [file.key])).rows.length > 0;
    await hold("a column", (f) => create("/api/rels", { title: "r", main: f }));
    // By SQL, into a row no save touches: MikroORM cannot write a list of files (#4321).
    const listed = await create("/api/rels", { title: "l" });
    await hold("a list of files", (f) => first.query("update work.rels set many = array[$2::jsonb] where id = $1", [listed, J(f)]));
    await hold("a value object", (f) => create("/api/rels", { title: "r", att: { note: "n", file: f } }));
    await hold("a list of value objects", (f) => first.query("insert into work.rel_atts (rel_id, ordinal, note, file) values ($1, 0, 'n', $2)", [listed, f]));
    await hold("a part", (f) => must("POST", `/api/rels/${rel}/add_page`, { scan: f }));
    await hold("a document", (f) => create("/api/docs", { title: "d", body: f }));
    await hold("an embedded aggregate's column", (f) => create("/api/embs", { title: "e", body: f }));
    await hold("an embedded part", (f) => must("POST", `/api/embs/${emb}/add_sheet`, { scan: f }));
    await hold("an event a later one replaced", async (f) => {
      const led = await create("/api/leds", { proof: f });
      await must("POST", `/api/leds/${led}/swap`, { other: held[0].file });
    });
    await hold("a soft-deleted row", async (f) => {
      const id = await create("/api/rels", { title: "gone", main: f });
      const { rowCount } = await first.query("update work.rels set is_deleted = true where id = $1", [id]);
      if (rowCount !== 1) throw new Error("no row was soft-deleted");
    });
    await hold("a row of the second database", (f) => create("/api/notes", { title: "n", scan: f }));
    for (const [where, op, table] of [
      ["a folded projection", "show", "work.overviews"],
      ["a workflow's state", "track", "work.trackers"],
      ["a workflow's stream", "log", "work.work_events"],
    ]) {
      await hold(where, async (f) => {
        await must("POST", `/api/things/${await thing()}/${op}`, { file: f });
        await until(`${where} takes the file`, () => rowNaming(first, table, f));
      });
    }
    await hold("an event not yet delivered", async (f) => {
      await must("POST", `/api/things/${await thing()}/dispatch`, { file: f });
      await until("the event is delivered", async () =>
        (await first.query("select 1 from d.__outbox where strpos(payload::text, $1) > 0 and dispatched_at is not null", [f.key])).rows.length > 0);
      // A dead letter: an operator may still replay it.
      await first.query("update d.__outbox set dispatched_at = null, dead_at = now() where strpos(payload::text, $1) > 0", [f.key]);
    });
    for (const { file } of held) await age(file, 72);
    const [unheld, replaced, young] = [await upload(), await upload(), await upload()];
    await age(unheld, 72);
    await age(young, 47);
    // Taken and dropped again: nothing holds it now.
    const doc = await create("/api/docs", { title: "d", body: replaced });
    await must("POST", `/api/docs/${doc}/update`, { title: "d", body: null });
    await age(replaced, 72);
    // From before uploads were recorded.
    const unrecorded = await upload();
    await first.query("delete from d.__upload where key = $1", [unrecorded.key]);

    mustLook();
    for (const { where, file } of held) check(`held: ${where}`, there(file) && (await record(file)) === "settled", await record(file));
    check("unheld: the first look marks it and deletes nothing",
      there(unheld) && there(replaced) && (await record(unheld)) === "marked" && (await record(replaced)) === "marked", [await record(unheld), await record(replaced)]);
    mustLook();
    check("unheld: a look within the hour deletes nothing", there(unheld) && (await record(unheld)) === "marked", await record(unheld));

    // --- unread ---------------------------------------------------------------
    await waitOut();
    await second.query("alter table far.notes rename to notes_aside");
    const blind = look();
    const afterBlind = [there(unheld), there(replaced), await record(unheld), await record(replaced)];
    await second.query("alter table far.notes_aside rename to notes");
    check("unread: a database that cannot be read ends the look, and nothing is deleted",
      blind.status === 1 && J(afterBlind) === J([true, true, "marked", "marked"]), { blind, afterBlind });

    mustLook();
    check("unheld: a later look deletes the file, then its record",
      !there(unheld) && !there(replaced) && (await record(unheld)) === "gone" && (await record(replaced)) === "gone", [await record(unheld), await record(replaced)]);
    check("unheld: an upload under two days old is left alone", there(young) && (await record(young)) === "new", await record(young));
    check("unheld: a file with no record stays", there(unrecorded), null);
    check("held: a second look leaves every held file", held.every(({ file }) => there(file)), held.filter(({ file }) => !there(file)).map((h) => h.where));

    // --- race -----------------------------------------------------------------
    // A save copies the file from the row that holds it, and is stopped before it
    // writes; that row is deleted; then the cleanup looks.
    const copied = await upload();
    const from = await create("/api/docs", { title: "from", body: copied });
    await age(copied, 72);
    await holder.query("begin");
    await holder.query("lock table work.embs in share mode");
    const saving = send("POST", "/api/embs", { title: "to", body: copied });
    await until("the save waits", async () =>
      (await first.query("select 1 from pg_locks l join pg_class c on c.oid = l.relation where c.relname = 'embs' and not l.granted")).rows.length > 0);
    await first.query("delete from work.docs where id = $1", [from]);
    mustLook();
    const during = { there: there(copied), record: await record(copied) };
    await holder.query("commit");
    const saved = await saving;
    await waitOut();
    mustLook();
    check("race: a file a save was copying during a look is kept",
      saved.status === 201 && during.there && during.record === "marked" && there(copied) && (await record(copied)) === "settled",
      { saved, during, after: await record(copied) });

    // The same through a chain.  At the first look one save is copying the file; it ends,
    // and a second save copies the file from its row.  That row is deleted, and the look
    // that would delete the file runs before the second save has ended.
    const waitsFor = (table) => until(`the save waits for ${table}`, async () =>
      (await first.query("select 1 from pg_locks l join pg_class c on c.oid = l.relation where c.relname = $1 and not l.granted", [table])).rows.length > 0);
    const chained = await upload();
    const origin = await create("/api/docs", { title: "origin", body: chained });
    await age(chained, 72);
    await holder.query("begin");
    await holder.query("lock table work.embs in share mode");
    const link = send("POST", "/api/embs", { title: "link", body: chained });
    await waitsFor("embs");
    await first.query("delete from work.docs where id = $1", [origin]);
    mustLook();
    const marked = await record(chained);
    await holder.query("commit");
    const linked = await link;
    await waitOut();
    await holder.query("begin");
    await holder.query("lock table work.rels in share mode");
    const end = send("POST", "/api/rels", { title: "end", main: chained });
    await waitsFor("rels");
    await first.query("delete from work.embs where id = $1", [linked.body?.id]);
    mustLook();
    const between = there(chained);
    await holder.query("commit");
    const ended = await end;
    await waitOut();
    mustLook();
    check("race: a file copied from row to row between two looks is kept",
      marked === "marked" && linked.status === 201 && ended.status === 201 && between && there(chained) && (await record(chained)) === "settled",
      { marked, linked, ended, between, there: there(chained), record: await record(chained) });

    // A save that took the mark off in a transaction still open.
    const taking = await upload();
    await age(taking, 72);
    mustLook();
    await waitOut();
    await holder.query("begin");
    await holder.query("update d.__upload set unheld_at = null where key = $1", [taking.key]);
    mustLook();
    const passed = there(taking);
    await holder.query("rollback");
    mustLook();
    check("race: a look passes over an upload a save is taking, and the next one does not",
      passed && !there(taking) && (await record(taking)) === "gone", { passed, there: there(taking), record: await record(taking) });

    // Saves of uploads that are being deleted.
    const racing = [];
    for (let i = 0; i < 30; i++) {
      const file = await upload();
      await age(file, 72);
      racing.push(file);
    }
    mustLook();
    await waitOut();
    const cleaning = new Promise((done) => spawn("npx", ["tsx", "look.ts"], { cwd, env, stdio: "ignore" }).on("exit", done));
    const answers = [];
    let finished = false;
    void cleaning.then(() => (finished = true));
    while (!finished) {
      for (const file of racing) answers.push({ file, status: (await send("POST", "/api/docs", { title: "late", body: file })).status });
    }
    const lost = answers.filter((a) => a.status === 201 && !there(a.file));
    check("race: a save during the deletion takes no file that goes",
      answers.length > 0 && lost.length === 0 && answers.every((a) => a.status === 422) && racing.every((f) => !there(f)),
      { statuses: [...new Set(answers.map((a) => a.status))], lost: lost.length, left: racing.filter(there).length });

    // The same with the save stopped inside its read of the object, while a whole
    // look deletes it.  The store reads the bytes, then the type beside them: a
    // pipe in the type's place holds the save between the two.  A save that is
    // refused before it reads the object never opens the pipe.
    const stopped = await upload();
    await age(stopped, 72);
    mustLook();
    await waitOut();
    const type = join(files, `${stopped.key}.meta.json`);
    const pipe = join(genDir, "type.pipe");
    if (!existsSync(type)) throw new Error("the store keeps no type beside the bytes");
    rmSync(type);
    execFileSync("mkfifo", [pipe]);
    linkSync(pipe, type); // The look unlinks the store's name; the pipe keeps its other one.
    let answer;
    const late = send("POST", "/api/docs", { title: "late", body: stopped }).then((r) => (answer = r));
    let writer;
    await until("the save reads the object or is answered", () => {
      try {
        writer = openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK);
      } catch (err) {
        if (err.code !== "ENXIO") throw err; // ENXIO: no reader yet
      }
      return writer !== undefined || answer !== undefined;
    });
    mustLook();
    if (writer !== undefined) {
      writeSync(writer, J({ contentType: "text/plain" }));
      closeSync(writer);
    }
    await late;
    check("race: a save stopped in its read of the object takes no file that goes",
      answer.status === 422 && answer.body?.errors?.[0]?.code === "field.upload-expired" && !there(stopped) && (await record(stopped)) === "gone",
      { answer, heldInRead: writer !== undefined, there: there(stopped), record: await record(stopped) });

    // --- refusal ----------------------------------------------------------------
    const refused = (res, pointer) =>
      res.status === 422 && res.body?.errors?.length === 1 && res.body.errors[0].pointer === pointer &&
      res.body.errors[0].code === "field.upload-expired" && /Upload it again/.test(res.body.errors[0].message);
    const old = await upload();
    await age(old, 25);
    const top = await send("POST", "/api/docs", { title: "old", body: old });
    check("refusal: an upload older than a day is an error on its field", refused(top, "/body"), top);
    const nested = await send("POST", "/api/rels", { title: "old", att: { note: "n", file: old } });
    check("refusal: in a value object too", refused(nested, "/att/file"), nested);
    const deleted = await send("POST", "/api/docs", { title: "deleted", body: unheld });
    check("refusal: a deleted upload says the same", refused(deleted, "/body"), deleted);
    const takes = async (file, path = "/api/docs", field = "body") => (await send("POST", path, { title: "t", [field]: file })).status;
    const fresh = await upload();
    await age(fresh, 23);
    check("refusal: a younger upload is taken", (await takes(fresh)) === 201, null);
    check("refusal: an upload with no record is taken", (await takes(unrecorded)) === 201, null);
    const row = held.find((h) => h.where === "a document").file;
    check("refusal: a file a row holds is taken by another, however old", (await takes(row, "/api/embs")) === 201, null);
    const kept = await upload();
    const keeper = await create("/api/docs", { title: "keeper", body: kept });
    await age(kept, 40);
    const update = await send("POST", `/api/docs/${keeper}/update`, { title: "renamed", body: kept });
    check("refusal: a row keeps the file it holds", update.status === 204, update);
    const sent = await send("POST", `/api/things/${await thing()}/show`, { file: old });
    check("refusal: in an event too", refused(sent, "/file"), sent);

    // --- event ------------------------------------------------------------------
    // `Thing` keeps no file, so only its event names the one its caller sent.
    const honest = await upload();
    const shower = await thing();
    await must("POST", `/api/things/${shower}/show`, { file: { ...honest, contentType: "image/png", size: 1 } });
    await until("the overview takes the file", () => rowNaming(first, "work.overviews", honest));
    const [overview] = (await first.query("select file from work.overviews where thing_id = $1", [shower])).rows;
    check("event: the type and size are the upload's, not the caller's", overview.file.contentType === honest.contentType && overview.file.size === 5, overview);
    const bobs = await upload("bob");
    const taken = await send("POST", `/api/things/${await thing()}/show`, { file: bobs });
    check("event: another user's upload is refused",
      taken.status === 422 && !(await rowNaming(first, "work.overviews", bobs)), taken);

    // Waiting for its row in a workflow, for longer than a day.
    const waiting = await upload();
    await must("POST", `/api/things/${await thing()}/track`, { file: waiting });
    await until("the workflow takes the file", () => rowNaming(first, "work.trackers", waiting));
    await age(waiting, 40);
    check("refusal: a file a workflow holds is taken", (await takes(waiting)) === 201, null);

    // --- the server's own look ----------------------------------------------------
    const last = await upload();
    await age(last, 72);
    mustLook();
    await waitOut();
    await stopServer(server);
    await waitForPortFree(PORT);
    await start();
    // The look logs once it is through, which is after the record went.
    const cleaned = () => /"uploads_cleaned"/.test(log);
    await until("the server's look deletes the file", async () => (await record(last)) === "gone" && cleaned()).catch(() => undefined);
    check("start: the server looks when it starts", !there(last) && cleaned(), { record: await record(last), there: there(last), logged: cleaned() });
  } catch (err) {
    check("harness", false, `${err instanceof Error ? err.stack : err}\n${err?.stdout ?? ""}${err?.stderr ?? ""}\n${log.slice(-2000)}`);
  } finally {
    for (const c of clients) await c.end().catch(() => undefined);
    if (server) await stopServer(server);
    await dropDatabases().catch(() => undefined);
    rmSync(genDir, { recursive: true, force: true });
  }
  return checks;
}

export async function runUploadCleanupChecks(only = ["drizzle", "mikroorm"]) {
  const out = [];
  for (const p of only) out.push(...(await runOn(p)));
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const only = process.argv.slice(2);
  const checks = await runUploadCleanupChecks(only.length > 0 ? only : undefined);
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${typeof c.detail === "string" ? c.detail : J(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} upload-cleanup checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
