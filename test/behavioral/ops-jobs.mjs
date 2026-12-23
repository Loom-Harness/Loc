// The operator jobs of a node deployable (docs/tenancy.md → "Purging a closed
// org", docs/boundaries.md), run as they ship: the built image's entry points
// (`dist/purge-org.js`, `dist/purge-audit.js`) against a real Postgres that the
// built server has just written to.
//
//   refused  an open org is not purged; a missing argument or retention refuses
//   purged   every row of the closed org is gone, whatever way its table names the
//            org (a column, a document, a part of a part, a join, a value list, rows
//            referring to each other, the outbox, the audit store)
//   kept     the registry row (the org stays closed), shared data, and every row
//            of the other org
//   audit    only entries older than the retention go
//   roles    (drizzle, which has two) the runtime role may not delete an audit
//            entry, so the job works only as the owner
//
// Needs Postgres at DATABASE_URL, where it creates a database and a role of its
// own; `run-mikroorm.mjs` runs it after its cases, because that leg has one.
//
//   node ops-jobs.mjs [drizzle|mikroorm]     (from test/behavioral)

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** The model without what MikroORM does not render: an `observe` member (so no
 *  audit store and no audit job) and an operation's cross-org emit. */
function onMikroorm(model) {
  const out = model
    .replace("platform: node", "platform: node { persistence: mikroorm }")
    .replace("is tenantOwned, changeAudited has crud", "is tenantOwned has crud")
    .replace(/operation tell\(to: Org id\) \{\n.*\n\s*\}/, "");
  if (/changeAudited has|operation tell/.test(out)) throw new Error("closed-org.ddd changed shape: update onMikroorm");
  return out;
}

async function runOn(persistence) {
  const checks = [];
  // Drizzle has two roles, the audit store, and an outbox for in-process listeners.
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
    const env = {
      ...process.env,
      DEV_AUTH: "1",
      LOG_LEVEL: "info",
      PORT: String(PORT),
      AUDIT_RETENTION_DAYS: "",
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
      const claims = Buffer.from(JSON.stringify({ id, tenantId, email: `${id}@x.test`, staff })).toString("base64");
      const r = await fetch(base + path, {
        method,
        headers: { "content-type": "application/json", "x-dev-claims": claims, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await r.text();
      if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${text}`);
      return text ? JSON.parse(text) : null;
    };
    const fill = async (org) => {
      const ann = as("ann", org);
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
      await ann("POST", "/api/drafts", { body: "a document" });
      await ann("POST", "/api/accounts", { label: "one" });
      await as("sam", "b0000000-0000-4000-8000-000000000001", true)("GET", "/api/accounts", undefined, {
        "x-org-context": org,
        "x-access-reason": "ticket",
      });
    };
    await fill(A1);
    await fill(A2);
    await as("ann", A1)("POST", "/api/notices", { org: "shared" });

    client = new pg.Client({ connectionString: owner });
    await client.connect();
    /** Per table, how many rows mention `org` anywhere. */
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
    const count = async (t) => (await client.query(`select count(*)::int as n from ${t}`)).rows[0].n;

    // Refused.
    const open = job("purge-org", [A1]);
    check("an open org is not purged", open.status === 1 && /is not closed/.test(open.stderr) && (await count("people.accounts")) === 2, open);
    const noArg = job("purge-org");
    check("the purge needs an org", noArg.status === 1 && /usage/.test(noArg.stderr), noArg);
    if (twoRoles) {
      const noDays = [job("purge-audit"), job("purge-audit", [], { AUDIT_RETENTION_DAYS: "0" }), job("purge-audit", [], { AUDIT_RETENTION_DAYS: "soon" })];
    check("the audit purge has no default retention", noDays.every((r) => r.status === 1 && /AUDIT_RETENTION_DAYS is required/.test(r.stderr)), noDays);
    }

    // Close, and let the relay settle the closing's own events.
    await as("ann", A1)("POST", `/api/orgs/${A1}/close`, {});
    for (let i = 0; twoRoles && i < 200; i++) {
      if ((await client.query("select 1 from d.__outbox where dispatched_at is null")).rows.length === 0) break;
      await sleep(50);
    }

    if (twoRoles) {
      const runtime = new pg.Client({ connectionString: urlFor(RUNTIME, RUNTIME) });
      await runtime.connect();
      const refused = await runtime.query("delete from people.audit_entries").then(() => null, (e) => e.message);
      await runtime.end();
      check("the runtime role may not delete an audit entry", /permission denied/.test(refused ?? ""), refused);
      const asRuntime = job("purge-org", [A1], { MIGRATOR_DATABASE_URL: urlFor(RUNTIME, RUNTIME) });
      check("so the purge fails as that role, and deletes nothing", asRuntime.status === 1 && (await count("people.accounts")) === 2, asRuntime);
    }

    const otherBefore = await mentions(A2);
    const purge = job("purge-org", [A1.toUpperCase()]);
    const line = purge.events.find((e) => e.event === "org_purged");
    const purged = Object.fromEntries((line?.purged ?? []).map((p) => [p.table, p.rows]));
    const parts = ["people.line", "people.remark", "people.page_tags", "people.shelf_pinned"];
    const expected = [...(twoRoles ? ["d.__outbox", "people.audit_entries"] : []), "people.access_records", "people.accounts", "people.drafts", "people.folders", "people.members", "people.pages", "people.partners", "people.shelves", ...parts];
    check("the purge says what it deleted, table by table", purge.status === 0 && expected.every((t) => purged[t] > 0), { purge, purged });
    const left = await mentions(A1);
    check("no row of the closed org is left: the registry row, a shared fold and the partner's own row name it still",
      JSON.stringify(Object.keys(left).sort()) === JSON.stringify(["people.closed_orgses", "people.orgs", "people.partners"]) && left["people.partners"] === 1, left);
    const partRows = {};
    for (const t of parts) partRows[t] = await count(t);
    check("the other org keeps its parts, and only its own remain",
      partRows["people.line"] === 1 && partRows["people.remark"] === 1 && partRows["people.page_tags"] === 2 && partRows["people.shelf_pinned"] === 1, partRows);
    const otherAfter = await mentions(A2);
    // A1's own partner row and outbox rows may name A2; they went with A1.
    const lost = Object.keys(otherBefore).filter((t) => !["people.partners", "d.__outbox"].includes(t) && otherBefore[t] !== otherAfter[t]);
    check("the other org keeps every row", lost.length === 0, { otherBefore, otherAfter });
    check("shared data stays", (await count("people.notices")) === 1, await count("people.notices"));
    const still = await as("ann", A1)("GET", "/api/accounts").then(() => 200, (e) => e.message);
    check("the org is still closed", /403/.test(String(still)), still);
    const again = job("purge-org", [A1]);
    check("a second purge finds nothing and succeeds", again.status === 0 && again.events.find((e) => e.event === "org_purged")?.purged.length === 0, again);

    // Audit retention.
    if (!twoRoles) return checks;
    await as("ann", A2)("POST", "/api/pages", { folder: (await client.query("select id from people.folders limit 1")).rows[0].id, tags: [] });
    const total = await count("people.audit_entries");
    await client.query("update people.audit_entries set at = now() - interval '31 days' where id = (select id from people.audit_entries limit 1)");
    const audit = job("purge-audit", [], { AUDIT_RETENTION_DAYS: "30" });
    check("only audit entries older than the retention go",
      audit.status === 0 && total >= 2 && (await count("people.audit_entries")) === total - 1 &&
        audit.events.find((e) => e.event === "audit_purged")?.purged[0]?.rows === 1, { audit, total });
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

export async function runOpsJobChecks(only = ["drizzle", "mikroorm"]) {
  const out = [];
  for (const p of only) out.push(...(await runOn(p)));
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runOpsJobChecks(process.argv.length > 2 ? process.argv.slice(2) : undefined);
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} operator-job checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
