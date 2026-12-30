// What becomes of an event stored while it was the only one of its name, once the
// deployable holds a second one, and of one stored beside a second once that is gone,
// checked on the generated server against a real
// Postgres, on either adapter.  The model is `namesake-rows.ddd`.
//
//   moved     a row whose listener hears one event of the name is delivered as it
//   ordered   an old name keeps its place among the rows of its key
//   beside    an earlier version of the app that still runs neither parks nor blocks
//   parked    a row that may be either event parks; the log line, the operator's
//             list and his refused retry name the event and the two
//   retried   the operator says which one it is, and that listener gets it
//   claimed   a delivery its listener took before is not applied again
//   returned  a row named with its context is delivered as the event, its namesake
//             gone, and a parked one has the name a list and a retry look for
//
//   node namesake-rows.mjs [drizzle|mikroorm]     (from test/behavioral, DATABASE_URL set)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { reportChecks, runOnMikroApp } from "./mikro-app.mjs";

const MODEL = join(dirname(fileURLToPath(import.meta.url)), "namesake-rows.ddd");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOTH = /'Placed' is one of (Billing|Sales)\.Placed, (Billing|Sales)\.Placed/;

export const runNamesakeRowChecks = (databaseUrl, port, persistence) =>
  runOnMikroApp({ model: MODEL, databaseUrl, port, persistence }, async ({ check, q, job, log }) => {
    const settled = async (id) => {
      for (let i = 0; i < 300; i++) {
        const [row] = await q("select * from d.__outbox where id = $1", [id]);
        if (!row || row.dispatched_at || row.dead_at) return row;
        await sleep(100);
      }
      throw new Error(`row ${id} never settled`);
    };
    /** A row as the app stored it before the second declaration: the bare name. */
    const store = async (event, listener, { messageId = randomUUID(), ref = randomUUID(), key = null, wait = 0 } = {}) => {
      const id = randomUUID();
      await q("insert into billing.bill (id, n, row_version) values ($1, 0, 1) on conflict do nothing", [ref]);
      await q(
        "insert into d.__outbox (id, occurred_at, type, payload, attempts, message_id, kind, destination, order_key, next_attempt_at) values ($1, now(), $2, $3, 0, $4, 'listener', $5, $6, now() + $7 * interval '1 second')",
        [id, event, JSON.stringify({ type: event, ref }), messageId, listener, key, wait],
      );
      return { id, ref };
    };
    /** `body`, given a row that another connection holds, as one that delivers it does,
     *  since it had its old name. */
    const whileHeld = async (body) => {
      const other = new pg.Client({ connectionString: databaseUrl });
      await other.connect();
      try {
        for (let tries = 0; tries < 10; tries++) {
          const row = await store("Placed", "Billing/fold/Bills.Placed");
          await other.query("begin");
          const { rowCount } = await other.query("select 1 from d.__outbox where id = $1 and type = 'Placed' for update skip locked", [row.id]);
          if (rowCount === 1) return await body(row).finally(() => other.query("rollback"));
          await other.query("rollback");
        }
        throw new Error("no row was held before a pass renamed it");
      } finally {
        await other.end();
      }
    };
    const bills = async (ref) => (await q("select placed, voided, settled from billing.bills where ref_id = $1", [ref]))[0];
    const both = async (ref) => (await q("select sales, bills from sales.both where ref_id = $1", [ref]))[0];

    const one = await store("Placed", "Billing/fold/Bills.Placed");
    const moved = await settled(one.id);
    check("moved: the row is delivered as the one event it can be",
      moved.type === "Billing.Placed" && moved.payload.type === moved.type && moved.dispatched_at !== null && (await bills(one.ref))?.placed === 1,
      { moved, bills: await bills(one.ref) });

    const messageId = randomUUID();
    await q("insert into d.__inbox (consumer, event_id, received_at) values ($1, $2, now())", ["Billing/fold/Bills.Placed", messageId]);
    const again = await store("Placed", "Billing/fold/Bills.Placed", { messageId });
    const row = await settled(again.id);
    check("claimed: a claim made before still counts", row.dispatched_at !== null && (await bills(again.ref)) === undefined, { row, bills: await bills(again.ref) });

    const back = await store("Billing.Settled", "Billing/fold/Bills.Settled");
    const returned = await settled(back.id);
    check("returned: the row is delivered as the one event of the name",
      returned.type === "Settled" && returned.payload.type === "Settled" && returned.dispatched_at !== null && (await bills(back.ref))?.settled === 1,
      { returned, bills: await bills(back.ref) });
    const [dead] = await q(
      "insert into d.__outbox (id, occurred_at, type, payload, attempts, dead_at, destination) values ($1, now(), 'Billing.Settled', '{\"type\":\"Billing.Settled\"}', 5, now(), 'Billing/fold/Bills.Settled') returning id",
      [randomUUID()],
    );
    let parkedNow;
    for (let i = 0; i < 100 && parkedNow?.type !== "Settled"; i++) {
      await sleep(100);
      [parkedNow] = await q("select type, dead_at from d.__outbox where id = $1", [dead.id]);
    }
    check("returned: a parked row has the name too, and stays parked", parkedNow.type === "Settled" && parkedNow.dead_at !== null, parkedNow);

    // The same for a workflow, whose claim is made on another path.
    const marks = async (claimed) => {
      const messageId = randomUUID();
      if (claimed) await q("insert into d.__inbox (consumer, event_id, received_at) values ('Billing/create/Marks.Voided', $1, now())", [messageId]);
      const { id, ref } = await store("Voided", "Billing/create/Marks.Voided", { messageId });
      const done = await settled(id);
      return { type: done.type, dispatched: done.dispatched_at !== null, n: (await q("select n from billing.bill where id = $1", [ref]))[0].n };
    };
    const [fresh, taken] = [await marks(false), await marks(true)];
    check("claimed: a workflow's claim too",
      JSON.stringify([fresh, taken]) === JSON.stringify([{ type: "Billing.Voided", dispatched: true, n: 1 }, { type: "Billing.Voided", dispatched: true, n: 0 }]), { fresh, taken });

    // One key of one consumer, whose rows hold an old and a current name: the first waits
    // for a retry, so the second waits too.
    const key = randomUUID();
    const first = await store("Voided", "Billing/fold/Bills.Voided", { ref: key, key, wait: 3 });
    const second = await store("Billing.Placed", "Billing/fold/Bills.Placed", { ref: key, key });
    const [before, after] = [await settled(first.id), await settled(second.id)];
    check("ordered: a key's rows go out in the order stored, whichever name they hold",
      before.type === "Billing.Voided" && before.dispatched_at !== null && after.dispatched_at >= before.dispatched_at && (await bills(key))?.placed === 1, { before, after });

    // An earlier version of the app that still runs: it writes old names between two
    // passes, and holds a row of its own for as long as it delivers it.
    const held = await whileHeld(async (row) => {
      const late = await Promise.all(Array.from({ length: 40 }, async (_, i) => {
        await sleep(i * 40);
        return store("Placed", "Billing/fold/Bills.Placed");
      }));
      const rows = await Promise.all(late.map((r) => settled(r.id)));
      check("beside: each row an earlier version writes is delivered, at once, and none parks",
        rows.every((r) => r.type === "Billing.Placed" && r.dispatched_at !== null && r.attempts === 0), rows.filter((r) => r.dead_at || r.attempts > 0).slice(0, 2));
      return row;
    });
    check("beside: the row it held is delivered after", (await settled(held.id)).dispatched_at !== null);

    const two = await store("Placed", "Sales/fold/Both.Placed");
    const parked = await settled(two.id);
    check("parked: nothing is delivered, and the row says why", parked.dead_at !== null && BOTH.test(parked.last_error) && (await both(two.ref)) === undefined, parked);
    const line = log().split("\n").find((l) => l.includes("event_dead_lettered") && l.includes(two.id));
    check("parked: the log line names the event and the two", line !== undefined && BOTH.test(line), log().slice(-1500));
    const list = job("dead-letters", "list");
    const listed = list.out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
    check("parked: the operator's list names them too, and no payload",
      list.status === 0 && listed.length === 1 && listed[0].id === two.id && listed[0].event === "Placed" && [...listed[0].one_of].sort().join() === "Billing.Placed,Sales.Placed" && !list.out.includes(two.ref), list);

    const blind = job("dead-letters", "retry", two.id, "--confirm");
    const wrong = job("dead-letters", "retry", two.id, "--as=Sales.Voided", "--confirm");
    check("retried: not without saying which", [blind, wrong].every((r) => r.status === 1 && BOTH.test(r.err)) && (await settled(two.id)).dead_at !== null, { blind, wrong });
    const said = job("dead-letters", "retry", two.id, "--as=Billing.Placed", "--confirm");
    const retried = await settled(two.id);
    const folded = await both(two.ref);
    check("retried: as the one named, whose listener gets it", said.status === 0 && retried.type === "Billing.Placed" && retried.dispatched_at !== null && folded?.bills === 1 && folded.sales === 0, { said, retried, folded });

    const three = await store("Placed", "Sales/fold/Both.Placed");
    await settled(three.id);
    const gone = job("dead-letters", "discard", three.id, "--confirm");
    check("discarded: the row is gone", gone.status === 0 && (await settled(three.id)) === undefined, gone);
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
