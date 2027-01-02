// The operator jobs of a node deployable (docs/tenancy.md → "Purging a closed
// tenant", docs/boundaries.md), run as they ship: the built image's entry points
// (`dist/purge-tenant.js`, `dist/purge-audit.js`) against a real Postgres that the
// built server has just written to.
//
//   refused  an open tenant is not purged; a missing argument or retention refuses
//   planned  without --confirm the job counts and deletes nothing
//   purged   every row of the closed tenant is gone, whatever way its table names
//            the tenant (a column, a document, a part of a part, a join, a value
//            list, rows referring to each other, the outbox), and its files
//   blocked  another tenant's row that keeps a row of this one stops the purge, and the
//            job names both; an entry of another tenant's list is deleted and counted
//   kept     the registry row (the tenant stays closed), its audit entries and
//            access records, shared data (even with a field called tenantId, and
//            the file it holds), and every row and file of the other tenant,
//            compared row by row
//   crashed  a purge that fails on a file keeps the rows, and runs again
//   audit    only entries and access records older than the retention go
//   two      (purge-two-databases.ddd) a tenant's rows in two databases all go; a
//            run that stops between the two finishes when it is run again
//   roles    (drizzle, which has two) the runtime role may not delete an audit
//            entry, so the audit job works only as the owner
//
// Needs Postgres at DATABASE_URL, where it creates a database and a role of its
// own; `run-mikroorm.mjs` runs it after its cases, because that leg has one.
//
//   node ops-jobs.mjs [drizzle|mikroorm|two]     (from test/behavioral)

import { LEFT_BY_PURGE } from "./left-by-purge.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";
import { bearer } from "../support/bearer.mjs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const ADMIN_URL = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
const DATABASE = "ops_jobs_test";
const RUNTIME = "ops_jobs_test_runtime";
const PORT = Number(process.env.OPS_JOBS_PORT ?? "8131");

const A1 = "a0000000-0000-4000-8000-000000000001";
const A2 = "a0000000-0000-4000-8000-000000000002";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const urlFor = (user, password) => {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${DATABASE}`;
  if (user) {
    u.username = user;
    u.password = password;
  }
  return u.toString();
};

async function onAdmin(fn) {
  const c = new pg.Client({ connectionString: ADMIN_URL });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function dropDatabase() {
  await onAdmin(async (c) => {
    await c.query(`drop database if exists ${DATABASE} with (force)`);
    await c.query(`drop role if exists ${RUNTIME}`);
  });
}

/** The model without what MikroORM does not render: an `observe` member (so no audit store) and an operation's cross-tenant emit. */
function onMikroorm(model) {
  const out = model
    .replace("platform: node", "platform: node { persistence: mikroorm }")
    .replace("is tenantOwned, changeAudited, ", "is tenantOwned, ")
    .replace(/operation tell\(to: Org id\) \{\n.*\n\s*\}/, "");
  if (/, changeAudited|operation tell/.test(out)) throw new Error("closed-org.ddd changed shape: update onMikroorm");
  return out;
}

async function runOn(persistence) {
  const checks = [];
  // Drizzle has two roles and the audit store.
  const twoRoles = persistence === "drizzle";
  const check = (name, ok, detail) => checks.push({ name: `${persistence}: ${name}`, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), "loom-ops-jobs-"));
  const workDir = join(HERE, ".work", `ops-jobs-${persistence}`);
  mkdirSync(workDir, { recursive: true });
  let server;
  let client;
  let log = "";
  try {
    await dropDatabase();
    await onAdmin(async (c) => {
      await c.query(`create database ${DATABASE}`);
      await c.query(`create role ${RUNTIME} login password '${RUNTIME}'`);
    });
    const src = join(workDir, "system.ddd");
    const model = readFileSync(join(HERE, "closed-org.ddd"), "utf8");
    writeFileSync(src, twoRoles ? model : onMikroorm(model));
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const cwd = join(genDir, "d");
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd, stdio: "pipe" });
    execFileSync("npm", ["run", "build"], { cwd, stdio: "pipe" });

    const owner = urlFor();
    const files = join(genDir, "uploads");
    const env = {
      ...process.env,
      LOG_LEVEL: "info",
      PORT: String(PORT),
      AUDIT_RETENTION_DAYS: "",
      UPLOADS_DIR: files,
      ...(twoRoles
        ? { DATABASE_URL: urlFor(RUNTIME, RUNTIME), MIGRATOR_DATABASE_URL: owner, RUNTIME_DB_ROLE: RUNTIME }
        : { DATABASE_URL: owner }),
    };
    const job = (file, args = [], extra = {}) => {
      const r = spawnSync("node", [`dist/${file}.js`, ...args], { cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 60_000 });
      const events = r.stdout.split("\n").flatMap((l) => {
        try {
          return [JSON.parse(l)];
        } catch {
          return [];
        }
      });
      return { status: r.status, stderr: r.stderr, events };
    };

    server = spawn("node", ["dist/index.js"], { cwd, env, stdio: "pipe" });
    server.stdout.on("data", (d) => (log += d));
    server.stderr.on("data", (d) => (log += d));
    const base = `http://127.0.0.1:${PORT}`;
    for (let i = 0; ; i++) {
      if (await fetch(`${base}/ready`).then((r) => r.ok, () => false)) break;
      if (i > 200 || server.exitCode !== null) throw new Error(`the server did not start:\n${log.slice(-3000)}`);
      await sleep(100);
    }
    const as = (id, tenantId, staff = false) => async (method, path, body, headers = {}) => {
      const claims = bearer({ id, tenantId, email: `${id}@x.test`, staff });
      const r = await fetch(base + path, {
        method,
        headers: { "content-type": "application/json", authorization: claims, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await r.text();
      if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${text}`);
      return text ? JSON.parse(text) : null;
    };
    /** Upload a file as `id` of `org`, and answer its reference. */
    const upload = async (id, org) => {
      const claims = bearer({ id, tenantId: org, email: `${id}@x.test`, staff: false });
      const form = new FormData();
      form.append("file", new Blob(["scan"], { type: "text/plain" }), "scan.txt");
      const r = await fetch(`${base}/api/files`, { method: "POST", headers: { authorization: claims }, body: form });
      if (r.status !== 201) throw new Error(`upload → ${r.status} ${await r.text()}`);
      return r.json();
    };
    const stored = (file) => join(files, file.key);
    const fill = async (org) => {
      const ann = as("ann", org);
      const scan = await upload("ann", org);
      const folder = await ann("POST", "/api/folders", { title: "F", parent: null });
      const page = await ann("POST", "/api/pages", {
        folder: folder.id,
        tags: [{ name: "t1" }, { name: "t2" }],
      });
      await ann("POST", `/api/pages/${page.id}/add_line`, { text: "l1" });
      await ann("POST", "/api/shelves", { pinned: [page.id] });
      // Two folders that refer to each other.
      const inner = await ann("POST", "/api/folders", { title: "G", parent: folder.id });
      await ann("POST", `/api/folders/${folder.id}/update`, { title: "F2", parent: inner.id });
      await ann("POST", "/api/drafts", { body: "a document", scan });
      const account = await ann("POST", "/api/accounts", { label: "one", total: 0 });
      await ann("POST", `/api/accounts/${account.id}/charge`, { n: 5 });
      await ann("POST", `/api/accounts/${account.id}/settle`, {});
      await as("sam", "b0000000-0000-4000-8000-000000000001", true)("GET", "/api/accounts", undefined, {
        "x-tenant-context": org,
        "x-access-reason": "ticket",
      });
      return scan;
    };
    const scan1 = await fill(A1);
    const scan2 = await fill(A2);
    // Shared data a member of A1 wrote: a file of A1, and a field called tenantId.
    const sharedScan = await upload("ann", A1);
    await as("ann", A1)("POST", "/api/notices", { org: "shared", scan: sharedScan });
    await as("ann", A1)("POST", "/api/drafts", { body: "holds the shared file too", scan: sharedScan });
    await as("ann", A1)("POST", "/api/listings", { tenantId: A1 });
    const orphan = await upload("ann", A1);
    // One from before uploads were recorded.
    const unrecorded = await upload("ann", A1);

    client = new pg.Client({ connectionString: owner });
    await client.connect();
    await client.query("delete from d.__upload where key = $1", [unrecorded.key]);
    /** Per table, how many rows mention `tenant` anywhere. */
    const mentions = async (org) => {
      const { rows } = await client.query(
        "select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('people', 'd') and tablename <> '__migrations'",
      );
      const out = {};
      for (const { t } of rows) {
        const n = (await client.query(`select count(*)::int as n from ${t} as r where r::text ilike '%' || $1 || '%'`, [org])).rows[0].n;
        if (n > 0) out[t] = n;
      }
      return out;
    };
    /** Every row of every table, as text. */
    const dump = async () => {
      const { rows } = await client.query(
        "select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('people', 'd') and tablename <> '__migrations' order by 1",
      );
      const out = {};
      for (const { t } of rows) out[t] = (await client.query(`select r::text as row from ${t} as r order by 1`)).rows.map((r) => r.row);
      return out;
    };
    const count = async (t) => (await client.query(`select count(*)::int as n from ${t}`)).rows[0].n;

    // Lineage: one row from the request's own handler, one from the handler a
    // workflow sent to.
    const lineage = async () =>
      (await client.query("select tenant_id, computed_value as total from people.provenance_records order by 1, 2")).rows.map((r) => `${r.tenant_id} ${r.total}`).sort();
    for (let i = 0; i < 200 && (await lineage()).length < 4; i++) await sleep(50);
    check("lineage names the tenant of its row, written by a request or by a workflow",
      JSON.stringify(await lineage()) === JSON.stringify([`${A1} 12`, `${A1} 5`, `${A2} 12`, `${A2} 5`].sort()), await lineage());
    // One from before the column existed.
    await client.query(
      "insert into people.provenance_records (trace_id, snapshot_id, target_type, target_id, field, inputs, computed_value, at) values ('old', 's', 'Account', 'gone', 'total', '[]', '1', now())",
    );
    // One of the tenant's whose row has been deleted since: the purge finds it by tenant.
    await client.query(
      "insert into people.provenance_records (trace_id, snapshot_id, target_type, target_id, field, inputs, computed_value, at, tenant_id) values ('lost', 's', 'Account', 'deleted', 'total', '[]', '2', now(), $1)",
      [A1],
    );

    // Refused.
    const open = job("purge-tenant", [A1, "--confirm"]);
    check("an open tenant is not purged", open.status === 1 && /is not closed/.test(open.stderr) && (await count("people.accounts")) === 2, open);
    const noArg = job("purge-tenant", ["--confirm"]);
    check("the purge needs a tenant", noArg.status === 1 && /usage/.test(noArg.stderr), noArg);
    const noDays = [job("purge-audit"), job("purge-audit", [], { AUDIT_RETENTION_DAYS: "0" }), job("purge-audit", [], { AUDIT_RETENTION_DAYS: "soon" })];
    check("the audit purge has no default retention", noDays.every((r) => r.status === 1 && /AUDIT_RETENTION_DAYS is required/.test(r.stderr)), noDays);

    // Close, and let the relay settle the closing's own events.
    await as("ann", A1)("POST", `/api/orgs/${A1}/close`, {});
    for (let i = 0; i < 200; i++) {
      if ((await client.query("select 1 from d.__outbox where dispatched_at is null")).rows.length === 0) break;
      await sleep(50);
    }

    const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

    // Rows of the other tenant that name rows of this one, as a shared row lets them.  A
    // key that keeps its target stops the purge, and the job says whose it is.
    const [{ folder_id: ownFolder, id: page2 }] = (await client.query("select id, folder_id from people.pages where tenant_id = $1", [A2])).rows;
    await client.query("update people.pages set folder_id = (select id from people.folders where tenant_id = $1 limit 1) where id = $2", [A1, page2]);
    const stopped = await dump();
    const asked = job("purge-tenant", [A1]);
    const blockedBy = asked.events.find((e) => e.event === "tenant_purge_planned")?.blocked_by;
    check("the plan names the rows that would stop the purge",
      same(blockedBy, [{ key: "people.pages.folder_id -> people.folders", tenant: A2, rows: 1 }]), asked);
    const blocked = job("purge-tenant", [A1, "--confirm"]);
    check("a purge another tenant's row stops names the tables and the tenant, and changes nothing",
      blocked.status === 1 && /cannot be purged/.test(blocked.stderr) && blocked.stderr.includes(`people.pages.folder_id -> people.folders: 1 row(s) of tenant ${A2}`) &&
        !/violates foreign key/.test(blocked.stderr) && same(stopped, await dump()) && existsSync(stored(scan1)), blocked);
    await client.query("update people.pages set folder_id = $1 where id = $2", [ownFolder, page2]);
    // An entry of the other tenant's list goes with the page it names.
    await client.query("insert into people.shelf_pinned (tenant_id, shelf_id, page_id) select s.tenant_id, s.id, p.id from people.shelves s, people.pages p where s.tenant_id = $1 and p.tenant_id = $2", [A2, A1]);

    // Planned.
    const before = await dump();
    const byTable = (rows) => Object.fromEntries((rows ?? []).map((p) => [p.table, p.rows]));
    const plan = job("purge-tenant", [A1.toUpperCase()]);
    const planned = plan.events.find((e) => e.event === "tenant_purge_planned");
    check("without --confirm the purge only counts",
      plan.status === 0 && planned?.rows.length > 0 && planned.files === 2 && planned.files_kept === 1 && /--confirm/.test(plan.stderr) && same(before, await dump()) && existsSync(stored(scan1)), plan);

    // A file that cannot be deleted: the job fails and the rows stay.
    renameSync(stored(scan1), `${stored(scan1)}.aside`);
    mkdirSync(join(stored(scan1), "in-the-way"), { recursive: true });
    const broken = job("purge-tenant", [A1, "--confirm"]);
    check("a purge that fails on a file keeps every row", broken.status === 1 && same(before, await dump()), broken);
    rmSync(stored(scan1), { recursive: true });
    // What a crash after the file's deletion and before the commit leaves: the
    // rows, and no file.
    rmSync(`${stored(scan1)}.aside`);

    // Purged.
    const purge = job("purge-tenant", [A1.toUpperCase(), "--confirm"]);
    const line = purge.events.find((e) => e.event === "tenant_purged");
    const purged = byTable(line?.rows);
    const parts = ["people.line", "people.remark", "people.page_tags", "people.shelf_pinned"];
    const expected = ["d.__outbox", "d.__upload", "people.accounts", "people.drafts", "people.folders", "people.members", "people.pages", "people.partners", "people.provenance_records", "people.shelves", ...parts];
    check("run again, it deletes what was planned, table by table",
      purge.status === 0 && expected.every((t) => purged[t] > 0) && same(line.rows, planned?.rows), { purge, planned });
    const after = await dump();
    const wrong = Object.keys(before).flatMap((t) => {
      const left = [...after[t]];
      const gone = before[t].filter((row) => {
        const at = left.indexOf(row);
        if (at >= 0) left.splice(at, 1);
        return at < 0;
      });
      const foreign = parts.includes(t) ? [] : gone.filter((row) => !row.toLowerCase().includes(A1));
      return left.length > 0 || foreign.length > 0 || gone.length !== (purged[t] ?? 0) ? [{ t, left, foreign, gone: gone.length }] : [];
    });
    check("every other row is untouched, the other tenant's included", wrong.length === 0, wrong);
    check("an entry of the other tenant's list that goes with a page is in the counts", purged["people.shelf_pinned"] === 2, purged);
    const partRows = {};
    for (const t of parts) partRows[t] = await count(t);
    check("the other tenant keeps its parts",
      partRows["people.line"] === 1 && partRows["people.remark"] === 1 && partRows["people.page_tags"] === 2 && partRows["people.shelf_pinned"] === 1, partRows);
    const left = await mentions(A1);
    check("what still names the tenant is history, shared data, the registry row and the partner's own row, and the job reports it",
      same(Object.keys(left).sort(), (twoRoles ? LEFT_BY_PURGE : LEFT_BY_PURGE.filter((t) => t !== "people.audit_entries"))) &&
        left["people.partners"] === 1 && same(byTable(line?.kept), Object.fromEntries(Object.entries(left).sort(([x], [y]) => Object.keys(byTable(line?.kept)).indexOf(x) - Object.keys(byTable(line?.kept)).indexOf(y)))), { left, kept: line?.kept });
    check("lineage from before it named a tenant stays, and the job counts it",
      JSON.stringify(await lineage()) === JSON.stringify([`${A2} 12`, `${A2} 5`, "null 1"]) && byTable(line?.unattributed)["people.provenance_records"] === 1, { lineage: await lineage(), line });
    check("the tenant's file is gone; the other tenant's and the shared row's stay",
      !existsSync(stored(scan1)) && existsSync(stored(scan2)) && existsSync(stored(sharedScan)) && line?.files === 2 && line.files_kept === 1, line);
    check("an upload no row holds is gone too; one from before the record stays, and the job says so",
      !existsSync(stored(orphan)) && existsSync(stored(unrecorded)) && line?.not_covered.some((n) => /uploads from before they were recorded/.test(n)), line?.not_covered);
    const still = await as("ann", A1)("GET", "/api/accounts").then(() => 200, (e) => e.message);
    check("the tenant is still closed", /403/.test(String(still)), still);
    const again = job("purge-tenant", [A1, "--confirm"]);
    check("a second purge finds nothing and succeeds", again.status === 0 && again.events.find((e) => e.event === "tenant_purged")?.rows.length === 0, again);

    // Audit retention: the closed tenant's history goes by age like any other.
    if (twoRoles) {
      const runtime = new pg.Client({ connectionString: urlFor(RUNTIME, RUNTIME) });
      await runtime.connect();
      const refused = await runtime.query("delete from people.audit_entries").then(() => null, (e) => e.message);
      await runtime.end();
      check("the runtime role may not delete an audit entry", /permission denied/.test(refused ?? ""), refused);
      const asRuntime = job("purge-audit", [], { AUDIT_RETENTION_DAYS: "30", MIGRATOR_DATABASE_URL: urlFor(RUNTIME, RUNTIME) });
      check("so the audit purge fails as that role", asRuntime.status === 1, asRuntime);
    }
    const aged = [["people.access_records", "first_seen", "last_seen"], ...(twoRoles ? [["people.audit_entries", "at"]] : [])];
    const totals = {};
    // The app may move an access record's `last_seen`: that alone does not age the row.
    await client.query(`update people.access_records set last_seen = now() - interval '31 days'`);
    for (const [t, ...at] of aged) {
      totals[t] = await count(t);
      await client.query(`update ${t} set ${at.map((c) => `${c} = now() - interval '31 days'`).join(", ")} where id = (select id from ${t} where tenant_id = $1 limit 1)`, [A1]);
    }
    const rest = await dump();
    const audit = job("purge-audit", [], { AUDIT_RETENTION_DAYS: "30" });
    const counts = byTable(audit.events.find((e) => e.event === "audit_purged")?.rows);
    let only = true;
    for (const [t] of aged) only &&= totals[t] >= 2 && counts[t] === 1 && (await count(t)) === totals[t] - 1;
    const now = await dump();
    check("only audit entries and access records older than the retention go",
      audit.status === 0 && only && Object.keys(counts).length === aged.length && Object.keys(rest).every((t) => aged.some(([a]) => a === t) || same(rest[t], now[t])), { audit, totals });

    // The parked deliveries of no tenant.  The server runs, so its relay may park a
    // retried one again: a retry is seen by the old park time being gone.
    const park = async (tenant) =>
      (await client.query(
        "insert into d.__outbox (id, type, payload, attempts, message_id, kind, destination, order_key, tenant_id, occurred_at, dead_at, last_error) values (gen_random_uuid(), 'Gone', '{\"secret\":1}', 5, gen_random_uuid(), 'effect', 'nobody', 'k', $1, '2020-01-01', '2020-01-02', 'why') returning id::text as id",
        [tenant],
      )).rows[0].id;
    const [back, away, owned] = [await park(null), await park(null), await park(A2)];
    const parkedAt = async (id) => (await client.query("select dead_at::text as at from d.__outbox where id = $1", [id])).rows[0]?.at;
    const old = await parkedAt(back);
    const list = job("dead-letters", ["list"]);
    const mine = list.events.filter((e) => [back, away, owned].includes(e.id));
    check("the parked deliveries of no tenant are listed, without their payload",
      list.status === 0 && same(mine.map((e) => e.id).sort(), [back, away].sort()) && mine.every((e) => e.attempts === 5 && e.reason === "why" && e.event === "Gone") && !list.events.some((e) => JSON.stringify(e).includes("secret")), list);
    const unsure = job("dead-letters", ["discard", away]);
    check("nothing is discarded without --confirm", unsure.status === 1 && (await parkedAt(away)) !== undefined, unsure);
    const discarded = job("dead-letters", ["discard", away, "--confirm"]);
    check("discard deletes the one named", discarded.status === 0 && (await parkedAt(away)) === undefined && (await parkedAt(back)) === old, discarded);
    const retried = job("dead-letters", ["retry", back, "--confirm"]);
    check("retry gives the one named back to the relay", retried.status === 0 && (await parkedAt(back)) !== old, retried);
    const others = [job("dead-letters", ["retry", owned, "--confirm"]), job("dead-letters", ["discard", owned, "--confirm"])];
    check("a tenant's own is not the operator's to retry or discard", others.every((r) => r.status === 1) && (await parkedAt(owned)) === old, others);
  } catch (err) {
    check("harness", false, `${err instanceof Error ? err.stack : err}\n${err?.stdout ?? ""}${err?.stderr ?? ""}\n${log.slice(-2000)}`);
  } finally {
    await client?.end().catch(() => undefined);
    if (server && server.exitCode === null) {
      const gone = new Promise((r) => server.once("exit", r));
      server.kill("SIGTERM");
      await Promise.race([gone, sleep(5000)]);
      if (server.exitCode === null) server.kill("SIGKILL");
    }
    await dropDatabase().catch(() => undefined);
    rmSync(genDir, { recursive: true, force: true });
  }
  return checks;
}

/** The tenant purge where the tenant's rows are in two databases.  The rows are
 *  written by hand: which database a request writes to is not under test here. */
async function runOnTwoDatabases() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name: `two databases: ${name}`, ok: !!ok, detail });
  const genDir = mkdtempSync(join(tmpdir(), "loom-ops-jobs-two-"));
  const names = [`${DATABASE}_a`, `${DATABASE}_b`];
  const drop = () => onAdmin(async (c) => {
    for (const n of names) await c.query(`drop database if exists ${n} with (force)`);
  });
  const urls = names.map((n) => Object.assign(new URL(ADMIN_URL), { pathname: `/${n}` }).toString());
  const clients = [];
  try {
    await drop();
    await onAdmin(async (c) => {
      for (const n of names) await c.query(`create database ${n}`);
    });
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", join(HERE, "purge-two-databases.ddd"), "-o", genDir], { stdio: "pipe" });
    const cwd = join(genDir, "d");
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd, stdio: "pipe" });
    execFileSync("npm", ["run", "build"], { cwd, stdio: "pipe" });
    const env = { ...process.env, PORT: String(PORT), LOG_LEVEL: "info", DATABASE_URL: urls[0], DATABASE_URL_SECOND: urls[1] };
    // The server's boot migrates both databases.
    const server = spawn("node", ["dist/index.js"], { cwd, env, stdio: "ignore" });
    const gone = new Promise((r) => server.once("exit", r));
    for (let i = 0; i < 200 && server.exitCode === null; i++) {
      if (await fetch(`http://127.0.0.1:${PORT}/ready`).then((r) => r.ok, () => false)) break;
      await sleep(100);
    }
    server.kill("SIGKILL");
    await gone;
    for (const connectionString of urls) {
      const c = new pg.Client({ connectionString });
      await c.connect();
      clients.push(c);
    }
    const [a, b] = clients;
    for (const [org, closed] of [[A1, true], [A2, false]]) {
      await a.query("insert into billing.orgs (id, name, is_deleted) values ($1, 'O', $2)", [org, closed]);
      await a.query("insert into billing.invoices (id, number, tenant_id) values (gen_random_uuid(), 'N', $1)", [org]);
      await b.query("insert into books.postings (id, amount, tenant_id) values (gen_random_uuid(), 1, $1)", [org]);
    }
    const job = (...args) => spawnSync("node", ["dist/purge-tenant.js", ...args], { cwd, env, encoding: "utf8", timeout: 60_000 });
    const tenants = async () => [
      (await a.query("select tenant_id from billing.invoices order by 1")).rows.map((r) => r.tenant_id),
      (await b.query("select tenant_id from books.postings order by 1")).rows.map((r) => r.tenant_id),
    ];
    // Stop between the two: the second database refuses the delete.
    await b.query("alter table books.postings rename to postings_aside");
    const stopped = job(A1, "--confirm");
    await b.query("alter table books.postings_aside rename to postings");
    const half = await tenants();
    check("a run that stops after the first says so", stopped.status === 1 && JSON.stringify(half) === JSON.stringify([[A2], [A1, A2]]), { stopped, half });
    const again = job(A1, "--confirm");
    const done = await tenants();
    check("run again, both are purged and the other tenant's rows stay", again.status === 0 && JSON.stringify(done) === JSON.stringify([[A2], [A2]]), { again, done });
  } catch (err) {
    check("harness", false, `${err instanceof Error ? err.stack : err}\n${err?.stdout ?? ""}${err?.stderr ?? ""}`);
  } finally {
    for (const c of clients) await c.end().catch(() => undefined);
    await drop().catch(() => undefined);
    rmSync(genDir, { recursive: true, force: true });
  }
  return checks;
}

export async function runOpsJobChecks(only = ["drizzle", "mikroorm", "two"]) {
  const out = [];
  for (const p of only) out.push(...(p === "two" ? await runOnTwoDatabases() : await runOn(p)));
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runOpsJobChecks(process.argv.length > 2 ? process.argv.slice(2) : undefined);
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} operator-job checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
