// What a stored event is after the author changes which events, contexts and listeners
// the app has: what it was.  Its row says its context always, so nothing about it
// depends on the other events of its name.  Checked on generated servers against a real
// Postgres, on either adapter.  The model is `namesake-rows.ddd`.
//
//   deploy    the version before `Sales` had events and the one with them run side by
//             side, and either raises events: each one reaches each of its listeners
//             once, none parks, and the version that has no listener for one spends no
//             attempt of it
//   changed   a listener that hears the other event of the name now is not given a row
//             that waited for it: the row waits for a version that has the old one, and
//             after an hour it parks, and says why
//
//   node namesake-rows.mjs [drizzle|mikroorm]     (from test/behavioral, DATABASE_URL set)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { reportChecks, runOnMikroApp } from "./mikro-app.mjs";

process.env.OUTBOX_MAX_ATTEMPTS ??= "5";

const MODEL = join(dirname(fileURLToPath(import.meta.url)), "namesake-rows.ddd");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const without = (text, ...parts) =>
  parts.reduce((t, part) => {
    if (!t.includes(part)) throw new Error(`the model has no \`${part}\``);
    return t.replace(part, "");
  }, text);
const SALES_HEARD = "on(e: Placed) by e.ref { sales += 1 }";
const BILLING_HEARD = "on(e: Billing.Placed) by e.ref { bills += 1 }";
const earlier = (text) =>
  without(
    text,
    SALES_HEARD,
    "published event Placed { ref: Billing.Bill id }",
    "published event Voided { ref: Billing.Bill id }",
    "channel Bus { carries: Placed  delivery: queue  retention: work }",
    "operation place() { emit Placed { ref: ref }  emit Voided { ref: ref } }",
  );
const later = (text) => without(text, BILLING_HEARD);

export const runNamesakeRowChecks = (databaseUrl, port, persistence) =>
  runOnMikroApp({ model: MODEL, databaseUrl, port, persistence }, async ({ check, q, ok, version, main, stop }) => {
    const [early, late] = [port + 10, port + 20];
    const settled = async () => {
      for (let i = 0; i < 600; i++) {
        const [{ n }] = await q("select count(*)::int as n from d.__outbox where dispatched_at is null and dead_at is null");
        if (n === 0) return;
        await sleep(100);
      }
      throw new Error("the outbox never settled");
    };
    const raise = async (at) => {
      const { id } = await ok("", "POST", "/api/bill", { n: 0 }, at);
      await ok("", "POST", `/api/bill/${id}/place`, {}, at);
      return id;
    };
    const counts = async () => {
      const one = async (sql) => new Map((await q(sql)).map(({ id, ...n }) => [id, JSON.stringify(n)]));
      return {
        bills: await one("select ref_id::text as id, placed, voided, settled from billing.bills"),
        both: await one("select ref_id::text as id, sales, bills from sales.both"),
        marked: await one("select id::text as id, n from billing.bill"),
      };
    };

    const before = await version("early", earlier, early);
    const mine = [];
    const sold = [];
    for (let i = 0; i < 30; i++) {
      mine.push(await raise(i % 2 === 0 ? port : early));
      const { id: ref } = await ok("", "POST", "/api/bill", { n: 0 });
      const { id } = await ok("", "POST", "/api/deal", { ref });
      await ok("", "POST", `/api/deal/${id}/place`, {});
      sold.push(ref);
    }
    await settled();
    const dead = await q("select type, destination, last_error from d.__outbox where dead_at is not null");
    check("deploy: nothing parks", dead.length === 0, { n: dead.length, first: dead.slice(0, 2) });
    const types = (await q("select distinct type from d.__outbox order by type")).map((r) => r.type);
    check("deploy: both versions store every event with its context",
      types.join() === "Billing.Placed,Billing.Settled,Billing.Voided,Sales.Placed", types);
    const spent = await q("select destination, attempts, last_error from d.__outbox where type = 'Sales.Placed' and attempts > 0");
    check("deploy: the version that does not know an event spends none of its attempts", spent.length === 0, { n: spent.length, first: spent.slice(0, 2) });
    const c = await counts();
    const wrong = mine.filter((id) => c.bills.get(id) !== '{"placed":1,"voided":1,"settled":1}' || c.both.get(id) !== '{"sales":0,"bills":1}' || c.marked.get(id) !== '{"n":1}');
    check("deploy: each event reaches each of its listeners once, whichever version raised or delivered it", wrong.length === 0,
      wrong.slice(0, 2).map((id) => [c.bills.get(id), c.both.get(id), c.marked.get(id)]));
    const lost = sold.filter((id) => c.both.get(id) !== '{"sales":1,"bills":0}');
    check("deploy: an event only the new version hears is delivered, also when the old one picks it", lost.length === 0, lost.slice(0, 2).map((id) => c.both.get(id)));

    // A row that waits for \`Both\` while the app that hears its event stops.
    await stop(before);
    await stop(main);
    const [ref, id] = [mine[0], randomUUID()];
    await q(
      `insert into d.__outbox (id, occurred_at, type, payload, attempts, message_id, kind, destination, order_key)
       select $1, now(), type, payload, 0, $2, kind, destination, order_key from d.__outbox where type = 'Billing.Placed' and destination like 'Sales/fold/Both.%' and order_key = $3`,
      [id, randomUUID(), ref],
    );
    await version("late", later, late);
    const now = async () => (await q("select type, dispatched_at, dead_at, last_error, attempts from d.__outbox where id = $1", [id]))[0];
    await sleep(3000);
    const waits = await now();
    check("changed: the row waits for a version that delivers it, unspent", waits.dead_at === null && waits.dispatched_at === null && waits.attempts === 0, waits);
    await q("update d.__outbox set occurred_at = now() - interval '61 minutes' where id = $1", [id]);
    await settled();
    const row = await now();
    check("changed: the row parks, and says that nothing here hears it",
      row !== undefined && row.dead_at !== null && row.type === "Billing.Placed" && row.last_error.startsWith("no destination: ") && row.last_error.endsWith(" for Billing.Placed"), row);
    check("changed: the listener's row is as it was", (await counts()).both.get(ref) === '{"sales":0,"bills":1}', (await counts()).both.get(ref));
  });

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  const one = process.argv[2];
  let good = true;
  for (const [i, persistence] of ["drizzle", "mikroorm"].entries()) {
    if (one !== undefined && one !== persistence) continue;
    process.stdout.write(`\n▶ namesake-rows  [${persistence}]\n`);
    good = reportChecks(await runNamesakeRowChecks(url, 8125 + i, persistence)) && good;
  }
  process.exit(good ? 0 : 1);
}
