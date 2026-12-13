// Workflow runs on node (D-WORKFLOW-STEPS), checked on the generated code
// against PGlite.
//
// `workflow-runs.ddd`'s `Pay` commits three steps one by one: `first` and
// `second` credit `acct` and carry undos, `third` credits `other` and is
// final.  A run row records each committed step in that step's transaction.
// A crash is a request that never returns: the database handle the app gets
// stops answering at a chosen `transaction()` call, exactly as if the process
// died there, and a sweep with another lease owner takes the run over once
// its lease expires.  Each check names the mechanism it rests on; breaking
// that mechanism makes it fail:
//
//   done          a run that finishes ends `done`, with nothing owed    → finishRun in the end write
//   in-request    a failure in the request runs the undos there,
//                 newest first, and ends the run `failed`               → runUndos + failRun
//   crash-undo    a create that died after two committed steps is
//                 undone by the sweep, newest first; the final step
//                 never ran                                             → advanceRun + the sweep
//   exactly-once  a sweep that died after one undo committed: the next
//                 sweep runs only the remaining undo                    → retreatRun in the undo's transaction
//   fencing       a request whose run the sweep took over commits no
//                 further step                                          → the compare-and-set on seq + owner
//   park          an undo that keeps failing parks the run
//                 `failed-to-undo` and the older undo waits             → the sweep's attempts
//
//   node workflow-runs.mjs        (from test/behavioral, after `npm ci`)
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

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { createApp } from ${J(join(deplDir, "host/app.ts"))};
import { startRunSweep } from ${J(join(deplDir, "host/workflows.ts"))};
import { NoopDomainEventDispatcher } from ${J(join(deplDir, "host/events.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LEASE_MS = 300;

export async function run() {
  process.env.WORKFLOW_RUN_LEASE_MS = String(LEASE_MS);
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    // A handle whose \`transaction()\` calls are counted: the call numbered
    // \`dieAt\` never returns (the process died before it), and one numbered
    // \`stallAt\` waits \`stallMs\` before it runs.
    const handle = (opts = {}) => {
      let n = 0;
      return new Proxy(db, {
        get(target, prop, receiver) {
          const member = Reflect.get(target, prop, receiver);
          if (prop !== "transaction") return member;
          return async (...args) => {
            n += 1;
            if (n === opts.dieAt) return new Promise(() => {});
            if (n === opts.stallAt) await sleep(opts.stallMs);
            return member.apply(target, args);
          };
        },
      });
    };
    const appOver = (h) => createApp(h);
    const fetchOn = (app, method, path, body) =>
      app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
    const app = appOver(db);
    const call = async (method, path, body) => {
      const r = await fetchOn(app, method, path, body);
      const text = await r.text();
      if (r.status >= 300) throw new Error(method + " " + path + " → " + r.status + " " + text);
      return text ? JSON.parse(text) : null;
    };
    const q = async (sql) => (await pglite.query(sql)).rows;
    const account = async (name, bal = 0) => (await call("POST", "/api/accounts", { name, bal, last: 0 })).id;
    const read = async (id) => { const a = await call("GET", "/api/accounts/" + id); return { bal: a.bal, last: a.last }; };
    const runsOf = async () => q("select status, direction, steps, attempts from d.__workflow_run order by started_at");
    const lastRun = async () => (await runsOf()).at(-1);
    const until = async (pred, ms = 20000) => {
      const end = Date.now() + ms;
      for (;;) {
        if (await pred()) return true;
        if (Date.now() > end) return false;
        await sleep(25);
      }
    };
    const sweeps = [];
    const sweep = (h, owner, maxAttempts = 5) =>
      sweeps.push(startRunSweep(h, NoopDomainEventDispatcher, { intervalMs: 20, owner, maxAttempts }));
    const stopSweeps = () => { for (const stop of sweeps.splice(0)) stop(); };
    const pay = (target, acct, other) => fetchOn(target, "POST", "/api/workflows/pay", { acct, other });

    // done
    const a1 = await account("a1");
    const o1 = await account("o1");
    const done = await pay(app, a1, o1);
    const r1 = await lastRun();
    check("done: a run that finishes ends done, with nothing owed",
      done.status < 300 && r1?.status === "done" && r1.steps.length === 3 && (await read(o1)).bal === 100,
      { status: done.status, run: r1 });

    // in-request: \`other\` does not exist, so \`third\` fails in the request.
    const a2 = await account("a2");
    const failed = await pay(app, a2, "00000000-0000-4000-8000-000000000000");
    const r2 = await lastRun();
    check("in-request: a failure runs the undos in the request, newest first, and ends the run failed",
      failed.status >= 400 && r2?.status === "failed" && r2.steps.every((s) => s.undo === undefined) && (await read(a2)).bal === 0 && (await read(a2)).last === 1,
      { status: failed.status, run: r2, a2: await read(a2) });

    // crash-undo: the process dies before \`third\` (the third transaction).
    const a3 = await account("a3");
    const o3 = await account("o3");
    void pay(appOver(handle({ dieAt: 3 })), a3, o3);
    await until(async () => (await read(a3)).bal === 11);
    const beforeSweep = await read(a3);
    sweep(db, "sweeper-1");
    const undone = await until(async () => (await lastRun())?.status === "failed");
    stopSweeps();
    const r3 = await lastRun();
    check("crash-undo: a create that died after two committed steps is undone by the sweep, newest first",
      beforeSweep.bal === 11 && undone && (await read(a3)).bal === 0 && (await read(a3)).last === 1 && (await read(o3)).bal === 0 && r3.direction === "backward",
      { beforeSweep, after: await read(a3), other: await read(o3), run: r3 });

    // exactly-once: the first sweep dies before its second undo; the next
    // sweep runs only \`first\`'s undo.
    const a4 = await account("a4");
    const o4 = await account("o4");
    void pay(appOver(handle({ dieAt: 3 })), a4, o4);
    await until(async () => (await read(a4)).bal === 11);
    sweep(handle({ dieAt: 2 }), "sweeper-dies");
    await until(async () => (await read(a4)).last === 2);
    stopSweeps();
    const mid = await read(a4);
    sweep(db, "sweeper-2");
    await until(async () => (await lastRun())?.status === "failed");
    stopSweeps();
    check("exactly-once: a sweep that died after one undo committed; the next runs only the remaining undo",
      mid.bal === 1 && (await read(a4)).bal === 0 && (await read(a4)).last === 1 && (await lastRun())?.status === "failed",
      { mid, after: await read(a4), run: await lastRun() });

    // fencing: \`third\` stalls past the lease; the sweep takes the run over
    // and undoes it; the request then wakes and must not commit \`third\`.
    const a5 = await account("a5");
    const o5 = await account("o5");
    sweep(db, "sweeper-3");
    const late = await pay(appOver(handle({ stallAt: 3, stallMs: LEASE_MS * 4 })), a5, o5);
    await until(async () => (await lastRun())?.status === "failed");
    stopSweeps();
    check("fencing: a request whose run the sweep took over commits no further step",
      late.status >= 400 && (await read(o5)).bal === 0 && (await read(a5)).bal === 0 && (await read(a5)).last === 1,
      { status: late.status, a5: await read(a5), o5: await read(o5), run: await lastRun() });

    // park: after the crash, \`a6\` is drained, so \`second\`'s undo (a debit
    // of 10) keeps failing; the run parks and \`first\`'s undo never runs.
    const a6 = await account("a6");
    const o6 = await account("o6");
    void pay(appOver(handle({ dieAt: 3 })), a6, o6);
    await until(async () => (await read(a6)).bal === 11);
    await call("POST", "/api/accounts/" + a6 + "/update", { name: "a6", bal: 5, last: 0 });
    sweep(db, "sweeper-4", 2);
    const parked = await until(async () => (await lastRun())?.status === "failed-to-undo");
    stopSweeps();
    const r6 = await lastRun();
    check("park: an undo that keeps failing parks the run failed-to-undo; the older undo waits",
      parked && r6.steps.filter((s) => s.undo !== undefined).map((s) => s.step).join() === "first,second" && (await read(a6)).last === 0,
      { run: r6, a6: await read(a6) });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await sleep(LEASE_MS);
    await pglite.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runWorkflowRunChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-runs-"));
  const workDir = join(HERE, ".work", "workflow-runs");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "workflow-runs.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runWorkflowRunChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} workflow-run checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
