// A closed tenant on node (docs/tenancy.md → "Closing a tenant"), checked on the
// generated code against PGlite.
//
//   home          a caller whose home tenant is closed is refused, 403
//   member switch a member of the closed tenant is refused the switch into it
//   staff switch  a caller the registry rung admits is refused too, with no access
//                 record written
//   partner emit  an event raised in the closed tenant by a partner's operation is
//                 refused, as it is when the two are not partners
//   stream        the live stream of a closed tenant is refused
//   tenant-less       the session probe and the caller's own memberships still answer,
//                 and the caller still switches into another tenant they belong to
//   dropped       a tenant event still in flight reaches no listener; it is logged,
//                 counted, and its row is settled rather than retried or parked
//   shared        the shared event of the same operation is delivered: it has no tenant
//   reopened      clearing the flag lets the tenant's callers in again at once
//
// Not a corpus `test e2e`: that vocabulary cannot send the switch header, open
// the stream, or read a log line, a counter or an outbox row.  The corpus
// fixture `tenant-closed.ddd` holds what it can say.
//
//   node closed-tenant.mjs        (from test/behavioral, after `npm ci`)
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

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
import { baseLogger } from ${J(join(deplDir, "platform/obs/log.ts"))};
import { registry } from ${J(join(deplDir, "platform/obs/metrics.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const A1 = "a0000000-0000-4000-8000-000000000001";
const A2 = "a0000000-0000-4000-8000-000000000002";
const B1 = "b0000000-0000-4000-8000-000000000001";
const claims = (id, tenantId, staff = false) =>
  bearer({ id, tenantId, email: id + "@x.test", staff });

export async function run() {
  const pglite = new PGlite();
  let booted;
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const warned = [];
  const warn = baseLogger.warn;
  baseLogger.warn = function (line, ...rest) {
    warned.push(line);
    return warn.call(this, line, ...rest);
  };
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    booted = await bootApp(db, { infra: "in-process" });
    const send = async (who, method, path, body, headers = {}) => {
      const abort = new AbortController();
      const r = await booted.app.fetch(new Request("http://x" + path, {
        method,
        signal: abort.signal,
        headers: { "content-type": "application/json", authorization: who, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      if ((r.headers.get("content-type") ?? "").startsWith("text/event-stream")) {
        abort.abort();
        await r.body?.cancel().catch(() => undefined);
        return { status: r.status, text: "", body: null };
      }
      const text = await r.text();
      return { status: r.status, text, body: text ? JSON.parse(text) : null };
    };
    const q = async (sql) => (await pglite.query(sql)).rows;

    const ann = claims("ann", A1);
    const kim = claims("kim", A2);
    const sam = claims("sam", B1, true);
    const into = { "x-tenant-context": A1 };
    const support = { ...into, "x-access-reason": "ticket-42" };
    const closed = (r) => r.status === 403 && /tenant is closed|tenant context/.test(r.body?.detail ?? "");
    const entries = {
      home: () => send(ann, "GET", "/api/accounts"),
      member: () => send(kim, "GET", "/api/accounts", undefined, into),
      staff: () => send(sam, "GET", "/api/accounts", undefined, support),
      stream: () => send(ann, "GET", "/api/realtime/events"),
    };
    const enter = async () => {
      const out = {};
      for (const [name, go] of Object.entries(entries)) out[name] = await go();
      return out;
    };

    const acct = (await send(kim, "POST", "/api/accounts", { label: "two" })).body?.id;
    const tell = () => send(kim, "POST", "/api/accounts/" + acct + "/tell", { to: A1 });
    const toldBefore = await tell();
    const before = await enter();
    check("setup: every entry into the open org is admitted", Object.values(before).every((r) => r.status === 200) && toldBefore.status < 300,
      { told: toldBefore, ...Object.fromEntries(Object.entries(before).map(([k, r]) => [k, [r.status, r.text]])) });
    // A stored answer is replayed only to the principal it was given to, and the
    // tenant the request operates in is part of the principal.
    const keyed = (into) => send(ann, "POST", "/api/accounts", { label: "keyed" }, { "idempotency-key": "tenant-key", ...into });
    const given = await keyed({});
    const replayed = await keyed({});
    const elsewhere = await keyed({ "x-tenant-context": A2 });
    check("replay: the same caller gets the stored answer back", given.status === 201 && replayed.text === given.text,
      { given, replayed });
    check("replay: the same user in another tenant is refused the stored answer",
      elsewhere.status === 403 && /belongs to another caller/.test(elsewhere.body?.detail ?? "") && !elsewhere.text.includes(given.body?.id),
      elsewhere);
    const records = async () => (await q("select coalesce(sum(count), 0)::int as n from people.access_records"))[0].n;
    const recorded = await records();

    const close = await send(ann, "POST", "/api/orgs/" + A1 + "/close", {});
    check("setup: the org's admin closes it", close.status < 300, close);

    const after = await enter();
    check("home: a caller whose home org is closed is refused", closed(after.home), after.home);
    check("member switch: a member is refused the switch into the closed org", closed(after.member), after.member);
    check("staff switch: a caller the registry rung admits is refused, and no access is recorded",
      closed(after.staff) && (await records()) === recorded, { staff: after.staff, before: recorded, now: await records() });
    const told = await tell();
    check("partner emit: a partner's operation cannot raise an event in the closed org", told.status === 403, told);
    check("stream: the live stream of a closed org is refused", closed(after.stream), after.stream);

    const me = await send(ann, "GET", "/api/auth/me");
    const mine = await send(ann, "GET", "/api/me/memberships");
    const other = await send(ann, "GET", "/api/accounts", undefined, { "x-tenant-context": A2 });
    check("orgless: the session probe and the own-memberships feed answer, and another org admits the caller",
      me.status === 200 && mine.status === 200 && other.status === 200, { me: me.status, mine, other });

    const outbox = () => q("select type, dispatched_at, dead_at, attempts from d.__outbox where type = 'People.OrgClosing'");
    for (let i = 0; i < 400 && (await outbox()).some((r) => r.dispatched_at === null); i++) await sleep(25);
    const rows = await outbox();
    const notices = await q("select org from people.notices");
    const line = warned.filter((l) => l?.event === "delivery_dropped");
    const metric = await registry.getSingleMetricAsString("deliveries_dropped_total");
    check("dropped: the closed org's event reaches no listener", notices.length === 0, notices);
    check("dropped: its row is settled at the first attempt, neither retried nor parked",
      rows.length === 1 && rows[0].dispatched_at !== null && rows[0].dead_at === null && rows[0].attempts === 0, rows);
    check("dropped: one log line names the event, the org and the reason",
      line.length === 1 && line[0].event_type === "OrgClosing" && line[0].tenant_context === A1 && line[0].reason === "org_closed", line);
    check("dropped: the counter says one", /deliveries_dropped_total\\{reason="org_closed"\\} 1$/m.test(metric), metric);

    for (let i = 0; i < 400 && (await q("select 1 from people.closed_orgses")).length === 0; i++) await sleep(25);
    const folded = await q("select org_id, times from people.closed_orgses");
    check("shared: the shared event of the same operation is delivered", folded.length === 1 && folded[0].org_id === A1 && folded[0].times === 1, folded);

    await pglite.query("update people.orgs set is_deleted = false where id = '" + A1 + "'");
    const again = await enter();
    check("reopened: every entry is admitted again", Object.values(again).every((r) => r.status === 200),
      Object.fromEntries(Object.entries(again).map(([k, r]) => [k, [r.status, r.text]])));
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await booted?.stop();
    await sleep(50);
    await pglite.close();
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runClosedOrgChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-closed-org-"));
  const workDir = join(HERE, ".work", "closed-org");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "closed-org.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runClosedOrgChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} closed-org checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
