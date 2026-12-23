// The history rows of a handler's writes, checked on the generated node code of
// `handler-history.ddd` against PGlite.  Each check names what it rests on:
//
//   loop       each turn's row and lineage are written after that turn's save
//   branch     a write in a branch leaves a row when the branch ran, none else
//   queued     a write repeated on a row saved once, after the loop, leaves one
//              row per turn, each holding that turn's own change
//   early      a parent saved ahead of a loop and again at the end has one
//              `create` row
//   refused    a call answering its error arm saves nothing and leaves no row
//   rollback   a save the database refuses leaves no row, of its turn or earlier
//
// Not a corpus `test e2e`: the order of the statements, the stored lineage and a
// save the database refuses are not on the wire.
//
//   node handler-history.mjs        (from test/behavioral, after `npm ci`)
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

function entrySource(dir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { createApp } from ${J(join(dir, "host/app.ts"))};

export async function run() {
  const db = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    ${applyMigrationsStmt(dir, "db")}
    // The order of the writes: "save", "audit" or "lineage" per statement.
    const wrote = [];
    const handle = drizzle(db, { schema, logger: { logQuery(text) {
      const table = /^(?:insert into|update) (?:"\\w+"\\.)?"(\\w+)"/.exec(text)?.[1];
      const kind = { orders: "save", audit_records: "audit", provenance_records: "lineage" }[table];
      if (kind) wrote.push(kind);
    } } });
    const app = createApp(handle);
    const send = async (path, body) => {
      wrote.length = 0;
      const res = await app.fetch(new Request("http://x/api" + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }));
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };
    const open = async (reference) =>
      (await send("/orders", { reference, quantity: 0, total: 0 })).body.id;
    const trail = async (id) =>
      (await db.query("select action, before, after from ordering.audit_records where target_id = $1 order by at, (after->>'quantity')::int", [id]))
        .rows.filter((r) => r.action !== "create");
    const lineage = async () =>
      (await db.query("select count(*)::int as n from ordering.provenance_records")).rows[0].n;
    const ofRef = async (ref) =>
      (await db.query("select a.action, o.id from ordering.audit_records a join ordering.orders o on o.id::text = a.target_id where o.reference = $1", [ref])).rows;

    // loop
    const a1 = await open("A");
    const a2 = await open("A");
    const before = await lineage();
    const all = await send("/charge-all", { ref: "A", by: 3 });
    check("loop: each turn saves, then writes its row and its lineage",
      all.status < 300 && wrote.join() === "save,audit,lineage,save,audit,lineage", { all, wrote: [...wrote] });
    const [t1, t2] = [await trail(a1), await trail(a2)];
    check("loop: each charged row has one entry holding its change",
      [t1, t2].every((t) => t.length === 1 && t[0].before.quantity === 0 && t[0].after.quantity === 3), { t1, t2 });
    check("loop: each turn's lineage is stored", (await lineage()) === before + 2, await lineage());

    // branch
    const b = await open("B");
    const no = await send("/charge-maybe", { id: b, by: 0 });
    check("branch: one that did not run saves nothing and leaves no row",
      no.status < 300 && wrote.length === 0 && (await trail(b)).length === 0, { no, wrote: [...wrote] });
    const yes = await send("/charge-maybe", { id: b, by: 2 });
    check("branch: one that ran writes its row after its save",
      yes.status < 300 && wrote.join() === "save,audit,lineage" && (await trail(b)).length === 1, { yes, wrote: [...wrote] });

    // queued
    const c = await open("C");
    const many = await send("/charge-repeatedly", { id: c, ref: "A" });
    const ct = await trail(c);
    check("queued: two turns on a row saved after the loop write two rows, after that save",
      many.status < 300 && wrote.join() === "save,audit,audit,lineage,lineage", { many, wrote: [...wrote] });
    check("queued: each row holds its own turn's change",
      ct.map((r) => r.before.quantity + ">" + r.after.quantity).join() === "0>1,1>2", ct);

    // early
    const batch = await send("/open-batch", { ref: "A", batch: "D" });
    const actions = (await ofRef("D")).map((r) => r.action).sort();
    check("early: a parent and two children leave one create row each, and the parent's charge one",
      batch.status < 300 && actions.join() === "charge,create,create,create", { batch, actions });

    // refused
    const e = await open("E");
    const refused = await send("/try-charge", { id: e, by: 500 });
    check("refused: the error arm saves nothing and leaves no row",
      wrote.length === 0 && (await trail(e)).length === 0, { refused, wrote: [...wrote] });
    const taken = await send("/try-charge", { id: e, by: 5 });
    check("refused: the success arm writes its row after its save",
      taken.status < 300 && wrote.join() === "save,audit,lineage" && (await trail(e)).length === 1, { taken, wrote: [...wrote] });

    // rollback
    const f1 = await open("F");
    const f2 = await open("F");
    await db.exec(\`
      create function refuse() returns trigger language plpgsql as $$ begin
        if (select count(*) from ordering.orders where reference = 'F' and quantity > 0) > 0 then raise exception 'refused'; end if;
        return new;
      end $$;
      create trigger refuse before update on ordering.orders for each row execute function refuse();
    \`);
    const kept = await lineage();
    const failed = await send("/charge-all", { ref: "F", by: 1 });
    check("rollback: a refused save writes no row for its turn",
      failed.status === 500 && wrote.join() === "save,audit,lineage,save", { failed, wrote: [...wrote] });
    check("rollback: and the earlier turn's row and lineage go with it",
      (await trail(f1)).length === 0 && (await trail(f2)).length === 0 && (await lineage()) === kept,
      { f1: await trail(f1), f2: await trail(f2) });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await db.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runHandlerHistoryChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-handler-history-"));
  const workDir = join(HERE, ".work", "handler-history");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "handler-history.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(join(genDir, "d")));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runHandlerHistoryChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} handler-history checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
