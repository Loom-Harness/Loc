// What becomes of an event stored while it was the only one of its name, once the
// deployable holds a second one, and of one stored beside a second once that is gone,
// checked on the generated server against a real
// Postgres, on either adapter.  The model is `namesake-rows.ddd`.
//
//   moved     a row whose listener hears one event of the name is delivered as it
//   parked    a row that may be either event parks; the log line, the operator's
//             list and his refused retry name the event and the two
//   retried   the operator says which one it is, and that listener gets it
//   claimed   a delivery its listener took before is not applied again
//   returned  a row named with its context is delivered as the event, its namesake
//             gone, and a parked one has the name a list and a retry look for
//
//   node namesake-rows.mjs      (from test/behavioral, DATABASE_URL set)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { reportChecks, runOnMikroApp } from "./mikro-app.mjs";

const MODEL = join(dirname(fileURLToPath(import.meta.url)), "namesake-rows.ddd");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOTH = /'Placed' is one of (Billing|Sales)\.Placed, (Billing|Sales)\.Placed/;

export const runNamesakeRowChecks = (databaseUrl, port, persistence) =>
  runOnMikroApp({ model: MODEL, databaseUrl, port, persistence }, async ({ check, q, job, log }) => {
    const drizzle = persistence === "drizzle";
    const settled = async (id) => {
      for (let i = 0; i < 300; i++) {
        const [row] = await q("select * from d.__outbox where id = $1", [id]);
        if (!row || row.dispatched_at || row.dead_at) return row;
        await sleep(100);
      }
      throw new Error(`row ${id} never settled`);
    };
    /** A row as the app stored it before the second declaration: the bare name. */
    const store = async (event, listener, messageId = randomUUID()) => {
      // A MikroORM row's id is its message id.
      const [id, ref] = [drizzle ? randomUUID() : messageId, randomUUID()];
      await q("insert into billing.bill (id, n, row_version) values ($1, 0, 1)", [ref]);
      const payload = JSON.stringify({ type: event, ref });
      await (drizzle
        ? q(
            "insert into d.__outbox (id, occurred_at, type, payload, attempts, message_id, kind, destination) values ($1, now(), $2, $3, 0, $4, 'listener', $5)",
            [id, event, payload, messageId, listener],
          )
        : q("insert into d.__outbox (id, occurred_at, type, payload, attempts) values ($1, now(), $2, $3, 0)", [id, event, payload]));
      return { id, ref };
    };
    const bills = async (ref) => (await q("select placed, voided, settled from billing.bills where ref = $1", [ref]))[0];
    const both = async (ref) => (await q("select sales, bills from sales.both where ref = $1", [ref]))[0];

    // `Voided` on MikroORM, whose rows name no listener: only `Billing.Voided` is
    // ever stored here.
    const [event, column] = drizzle ? ["Placed", "placed"] : ["Voided", "voided"];
    const one = await store(event, `Billing/fold/Bills.${event}`);
    const moved = await settled(one.id);
    check("moved: the row is delivered as the one event it can be",
      moved.type === `Billing.${event}` && moved.payload.type === moved.type && moved.dispatched_at !== null && (await bills(one.ref))?.[column] === 1,
      { moved, bills: await bills(one.ref) });

    const messageId = randomUUID();
    await q("insert into d.__inbox (consumer, event_id, received_at) values ($1, $2, now())", [`Billing/fold/Bills.${event}`, messageId]);
    const again = await store(event, `Billing/fold/Bills.${event}`, messageId);
    const row = await settled(again.id);
    check("claimed: a claim made before still counts", row.dispatched_at !== null && (await bills(again.ref)) === undefined, { row, bills: await bills(again.ref) });

    const back = await store("Billing.Settled", "Billing/fold/Bills.Settled");
    const returned = await settled(back.id);
    check("returned: the row is delivered as the one event of the name",
      returned.type === "Settled" && returned.payload.type === "Settled" && returned.dispatched_at !== null && (await bills(back.ref))?.settled === 1,
      { returned, bills: await bills(back.ref) });
    const [dead] = await q(
      "insert into d.__outbox (id, occurred_at, type, payload, attempts, dead_at) values ($1, now(), 'Billing.Settled', '{\"type\":\"Billing.Settled\"}', 5, now()) returning id",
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
      const { id, ref } = await store("Voided", "Billing/create/Marks.Voided", messageId);
      const done = await settled(id);
      return { type: done.type, dispatched: done.dispatched_at !== null, n: (await q("select n from billing.bill where id = $1", [ref]))[0].n };
    };
    const [fresh, taken] = [await marks(false), await marks(true)];
    check("claimed: a workflow's claim too",
      JSON.stringify([fresh, taken]) === JSON.stringify([{ type: "Billing.Voided", dispatched: true, n: 1 }, { type: "Billing.Voided", dispatched: true, n: 0 }]), { fresh, taken });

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
  let good = true;
  for (const [i, persistence] of ["drizzle", "mikroorm"].entries()) {
    process.stdout.write(`\n▶ namesake-rows  [${persistence}]\n`);
    good = reportChecks(await runNamesakeRowChecks(url, 8125 + i, persistence)) && good;
  }
  process.exit(good ? 0 : 1);
}
