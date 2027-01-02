// A `cron:` timer (cron-tick.ddd), on the generated node code against PGlite:
// one tick per scheduled time across replicas, its delivery rows written with
// the "last fired" mark, and one catch-up tick after downtime.  Downtime is a
// mark set back.  And an `every:` timer whose claim answers late: the event's
// time is still in the period it claimed.
//
// The process's clock is put at ten past the hour, so no scheduled time of the
// hourly timer falls into the run.
//
//   node cron-tick.mjs        (from test/behavioral, after `npm ci`)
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
import { createInProcessDispatcher } from ${J(join(deplDir, "host/workflows.ts"))};
import { createOutboxDispatcher } from ${J(join(deplDir, "host/outbox.ts"))};
import { startTimerScheduler } from ${J(join(deplDir, "host/scheduler.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Move \`Date\` to ten past the hour; answers how to put it back. */
function tenPast() {
  const Real = Date;
  const by = 600000 - (Real.now() % 3600000);
  globalThis.Date = class extends Real {
    constructor(...args) {
      if (args.length === 0) super(Real.now() + by);
      else super(...args);
    }
    static now() {
      return Real.now() + by;
    }
  };
  return () => { globalThis.Date = Real; };
}

export async function run() {
  const realTime = tenPast();
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const stops = [];
  // Named, never called: no request is made.
  process.env.OIDC_ISSUER ??= "http://127.0.0.1:9/realms/none";
  process.env.OIDC_CLIENT_ID ??= "none";
  process.env.OIDC_AUDIENCE ??= "none";
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    const q = async (sql) => (await pglite.query(sql)).rows;
    const table = async (name) =>
      (await q("select table_schema s from information_schema.tables where table_name = '" + name + "'"))
        .map((r) => '"' + r.s + '".' + name)[0];
    const booted = await bootApp(db);
    stops.push(booted.stop);
    const marks = await table("__timer_runs");
    const outbox = await table("__outbox");
    const mark = async () => new Date((await q("select last_fired_at from " + marks))[0]?.last_fired_at).toISOString();
    const runs = async () => q("select scheduled from chores.runs");
    const ticks = async () => q("select * from " + outbox + " where type = 'Chores.Swept'");
    // The latest full hour: the schedule's latest time, in UTC.
    const hour = () => new Date(Math.floor(Date.now() / 3600000) * 3600000).toISOString();
    const downtime = () => pglite.query("update " + marks + " set last_fired_at = $1", [new Date(Date.now() - 5 * 3600000)]);
    // Longer than two polls, so a second tick would have shown.
    const settle = async (n) => {
      for (let i = 0; i < 200 && (await runs()).length < n; i++) await sleep(25);
      await sleep(2500);
    };

    await sleep(1500);
    check("a first boot records a mark and raises nothing", (await mark()) === hour() && (await ticks()).length === 0, { mark: await mark(), ticks: await ticks() });

    // A replica reads a time once it has claimed it, so downtime ends with a
    // replica that starts: the mark is set back, then one is started.
    const replica = () => startTimerScheduler(db, createOutboxDispatcher(createInProcessDispatcher(db)));

    // A tick whose delivery rows cannot be written.  A sequence keeps its
    // value through a rollback, so it counts the attempts.
    await pglite.exec("create sequence public.tries");
    await pglite.exec("create function public.refuse() returns trigger language plpgsql as $$ begin perform nextval('public.tries'); raise exception 'no delivery rows'; end $$");
    await pglite.exec("create trigger refuse before insert on " + outbox + " for each row when (new.type = 'Chores.Swept') execute function public.refuse()");
    await downtime();
    const before = await mark();
    stops.push(await replica());
    await sleep(2500);
    const tries = Number((await q("select last_value from public.tries"))[0].last_value);
    check("a failed claim is asked again", tries >= 2, tries);
    check("the mark does not move without the tick's rows", (await mark()) === before && (await ticks()).length === 0, { before, now: await mark() });
    await pglite.exec("drop trigger refuse on " + outbox);

    await settle(1);
    const first = await runs();
    check("downtime of five hours gives one tick", first.length === 1 && (await ticks()).length === 1, { runs: first, ticks: await ticks() });
    check("the tick carries its scheduled time, the latest one missed", first[0] && new Date(first[0].scheduled).toISOString() === hour() && (await mark()) === hour(), { first, mark: await mark() });

    stops.push(await replica());
    await settle(1);
    check("a replica that joins raises nothing for a claimed time", (await runs()).length === 1, await runs());
    await downtime();
    stops.push(...(await Promise.all([replica(), replica(), replica()])));
    await settle(2);
    check("three replicas raise one tick for one scheduled time", (await runs()).length === 2 && (await ticks()).length === 2, { runs: await runs(), ticks: await ticks() });

    // Every claim of a period takes longer than the period.
    const claims = await table("__timer");
    await pglite.exec("create table public.claimed (period bigint)");
    await pglite.exec("create function public.slow() returns trigger language plpgsql as $$ begin perform pg_sleep(2.1); insert into public.claimed values (new.last_period); return new; end $$");
    await pglite.exec("create trigger slow before update on " + claims + " for each row when (old.last_period < new.last_period) execute function public.slow()");
    const claimed = async () => (await q("select period from public.claimed order by period")).map((r) => Number(r.period));
    for (let i = 0; i < 400 && (await claimed()).length < 4; i++) await sleep(50);
    // The last claim's event may still be on its way.
    const periods = (await claimed()).slice(0, -1);
    const events = (await q("select payload->>'at' as at from " + outbox + " where type = 'Chores.Beaten'")).map((r) => Math.floor(new Date(r.at).getTime() / 2000) * 2000);
    check("a late claim's event is in the period it claimed", periods.length >= 3 && periods.every((p) => events.filter((e) => e === p).length === 1), { periods, events });
  } finally {
    realTime();
    for (const stop of stops) await stop();
    await pglite.close();
  }
  return checks;
}
`;
}

export async function runCronTickChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-cron-tick-"));
  const workDir = join(HERE, ".work", "cron-tick");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "cron-tick.ddd");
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
  const checks = await runCronTickChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} cron-tick checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
