// Workflow reactions on node (D-WORKFLOW-STEPS), checked on the generated code
// against PGlite.
//
// `workflow-reactions.ddd`'s `Pay` is one transaction: it credits `acct` and
// announces `Paid`.  The work that follows is `Settle`, a reaction to `Paid`
// that credits `other` and then debits `acct`: one transaction of its own,
// claimed in the consumer inbox.  A crash is a request that never returns: the
// database handle the reaction gets stops answering at its first
// `transaction()` call, exactly as if the process died there.  Each check names
// the mechanism it rests on; breaking that mechanism makes it fail:
//
//   start         a workflow start answers the create's result, with no
//                 `Location` and no run to poll                       → the create's own route
//   reaction      the reaction runs once the block has committed, in a
//                 transaction of its own                               → the dispatch after commit
//   rolled-back   a reaction that fails at its debit leaves its credit
//                 unwritten, and the block that raised it stays
//                 committed                                            → the reaction's one transaction
//   redelivered   the same event delivered again changes nothing       → the inbox claim in the reaction's transaction
//   crash-retry   a reaction that died before its commit left nothing,
//                 and the redelivery applies it once                   → claim and effects commit together
//
//   node workflow-reactions.mjs        (from test/behavioral, after `npm ci`)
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
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
import { settleOnPaid } from ${J(join(deplDir, "ledger/settle.workflow.ts"))};
import { NoopDomainEventDispatcher } from ${J(join(deplDir, "host/events.ts"))};
import { reacting } from ${J(join(deplDir, "host/reactions.ts"))};

const settle = (db, event) => reacting(db, NoopDomainEventDispatcher, "a check", null, (work) => settleOnPaid(work, event));

export async function run() {
  const pglite = new PGlite();
  let booted;
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    booted = await bootApp(db);
    const app = booted.app;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (pred, ms = 5000) => {
      const end = Date.now() + ms;
      while (!(await pred())) {
        if (Date.now() > end) return false;
        await sleep(20);
      }
      return true;
    };
    const fetchOn = (method, path, body) =>
      app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
    const call = async (method, path, body) => {
      const r = await fetchOn(method, path, body);
      const text = await r.text();
      if (r.status >= 300) throw new Error(method + " " + path + " → " + r.status + " " + text);
      return text ? JSON.parse(text) : null;
    };
    const account = async (name, bal = 0) => (await call("POST", "/api/accounts", { name, bal })).id;
    const bal = async (id) => (await call("GET", "/api/accounts/" + id)).bal;
    const pay = (acct, other) => fetchOn("POST", "/api/workflows/pay", { acct, other });
    // A handle whose first \`transaction()\` never returns: the process died
    // before the reaction's transaction.
    const dying = new Proxy(db, {
      get(target, prop, receiver) {
        const member = Reflect.get(target, prop, receiver);
        if (prop !== "transaction") return member;
        return () => new Promise(() => {});
      },
    });
    const paid = (acct, other, id) => ({ type: "Paid", acct, other, __eventId: id });

    // start
    const a1 = await account("a1", 20);
    const o1 = await account("o1");
    const started = await pay(a1, o1);
    check("start: the create answers its own result, with no Location and no run to poll",
      started.status === 204 && started.headers.get("location") === null,
      { status: started.status, location: started.headers.get("location") });

    // reaction
    await until(async () => (await bal(o1)) === 100);
    check("reaction: the reaction ran after the block committed, in a transaction of its own",
      (await bal(a1)) === 11 && (await bal(o1)) === 100,
      { acct: await bal(a1), other: await bal(o1) });

    // rolled-back: \`a2\` holds 0, so the debit fails after the credit to \`other\`.
    const a2 = await account("a2");
    const o2 = await account("o2");
    await pay(a2, o2);
    await sleep(300);
    check("rolled-back: a reaction that fails at its debit leaves its credit unwritten; the block stays committed",
      (await bal(a2)) === 1 && (await bal(o2)) === 0,
      { acct: await bal(a2), other: await bal(o2) });

    // redelivered
    const a3 = await account("a3", 50);
    const o3 = await account("o3");
    const event = paid(a3, o3, "00000000-0000-4000-8000-0000000000c3");
    await settle(db, event);
    await settle(db, event);
    check("redelivered: the same event delivered again changes nothing",
      (await bal(a3)) === 40 && (await bal(o3)) === 100,
      { acct: await bal(a3), other: await bal(o3) });

    // crash-retry
    const a4 = await account("a4", 50);
    const o4 = await account("o4");
    const again = paid(a4, o4, "00000000-0000-4000-8000-0000000000c4");
    void settle(dying, again);
    await sleep(100);
    const left = { acct: await bal(a4), other: await bal(o4) };
    await settle(db, again);
    check("crash-retry: a reaction that died before its commit left nothing; the redelivery applies it once",
      left.acct === 50 && left.other === 0 && (await bal(a4)) === 40 && (await bal(o4)) === 100,
      { left, acct: await bal(a4), other: await bal(o4) });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await booted?.stop().catch(() => undefined);
    await pglite.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runWorkflowReactionChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-reactions-"));
  const workDir = join(HERE, ".work", "workflow-reactions");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "workflow-reactions.ddd");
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
  const checks = await runWorkflowReactionChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} workflow-reaction checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
