// The built-in `DeadLetter` aggregate on node, checked on the generated server against a
// real Postgres, with `persistence: mikroorm` or `drizzle`.
//
// The model is `dead-letters.ddd`, the drizzle checks' own (dead-letters.mjs).
// `Fulfil` fails while the order's gate is shut, so the relay parks its row;
// the checks then read, retry and discard that row over HTTP:
//
//   read        the parked row lists and reads by id, its payload without the
//               row's origin                  → the entity over the outbox table
//   handler     a queryHandler reads it through `DeadLetter.all()`
//   masks       the payload's masked event field is null unless the caller
//               passes its predicate          → eventPayloadMasks
//   scope       a parked row of an event the context does not declare, and a
//               pending row, are not dead letters        → the row filter
//   tenant      another tenant and a caller of no tenant list none and get 404,
//               and a row of no tenant is nobody's      → the tenant floor
//   retry       the row leaves the list with a fresh budget and is delivered
//   race        of six retries at the same time one is accepted
//   discard     the row is gone and its listener never ran
//
//   node dead-letters-mikroorm.mjs [drizzle]     (from test/behavioral, DATABASE_URL set)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { startMockIssuer } from "./oidc-mock.mjs";
import pg from "pg";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bearer } from "../support/bearer.mjs";
import { reportChecks, runOnMikroApp } from "./mikro-app.mjs";

const ACME = "00000000-0000-4000-8000-0000000000a1";
const GLOBEX = "00000000-0000-4000-8000-0000000000b1";

const MODEL = join(dirname(fileURLToPath(import.meta.url)), "dead-letters.ddd");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const claims = (tenantId, permissions) => bearer({ id: `u-${tenantId}`, tenantId, permissions });

export const runMikroDeadLetterChecks = (databaseUrl, port, persistence = "mikroorm") =>
  runOnMikroApp({ model: MODEL, databaseUrl, port, persistence }, async ({ check, q, send, ok }) => {
    const until = async (pred, ms = 60_000) => {
      const end = Date.now() + ms;
      while (!(await pred())) {
        if (Date.now() > end) throw new Error("timed out waiting for the relay");
        await sleep(100);
      }
    };
    const clerk = claims(ACME, ["ops.shop"]);
    const reader = claims(ACME, ["ops.opsRead"]);
    const operator = claims(ACME, ["ops.opsRead", "ops.opsRetry"]);
    const stranger = claims(GLOBEX, ["ops.opsRead", "ops.opsRetry"]);
    const homeless = bearer({ id: "u-none", permissions: ["ops.opsRead", "ops.opsRetry"] });

    /** Place an order at a shut gate and wait until its row parks. */
    const park = async () => {
      const gate = (await ok(clerk, "POST", "/api/gates", { open: false, passed: 0 })).id;
      const order = (await ok(clerk, "POST", "/api/orders", { gate })).id;
      await ok(clerk, "POST", `/api/orders/${order}/place`, {});
      const row = () => q("select id from d.__outbox where dead_at is not null and payload->>'order' = $1", [order]);
      await until(async () => (await row()).length === 1);
      const [{ id }] = await row();
      return { gate, order, id };
    };
    const first = await park();
    await q("insert into d.__outbox (id, occurred_at, type, payload, attempts, tenant_id, dead_at) values (gen_random_uuid(), now(), 'Elsewhere.OtherEvent', '{}', 5, '00000000-0000-4000-8000-0000000000a1', now())");
    await q("insert into d.__outbox (id, occurred_at, type, payload, attempts, tenant_id, dispatched_at) values (gen_random_uuid(), now(), 'Orders.OrderPlaced', '{}', 1, '00000000-0000-4000-8000-0000000000a1', now())");

    const [{ id: loose }] = await q("insert into d.__outbox (id, occurred_at, type, payload, attempts, tenant_id, dead_at) values (gen_random_uuid(), now(), 'Orders.OrderPlaced', '{}', 5, null, now()) returning id");

    const list = await send(reader, "GET", "/api/dead_letters/orders");
    const letter = list.body?.items?.[0];
    check("read: the parked row lists as a DeadLetter, its payload without the row's origin",
      list.status === 200 && letter?.id === first.id && letter.type === "Orders.OrderPlaced" && letter.destination === "Orders/create/Fulfil.Orders.OrderPlaced" &&
        letter.attempts === 1 && typeof letter.error === "string" && letter.payload?.order === first.order &&
        !("__origin" in letter.payload) && typeof letter.occurredAt === "string" && typeof letter.deadAt === "string", list);
    check("scope: another context's parked row and a delivered row are not listed", list.body?.total === 1, list);
    const byId = await send(operator, "GET", `/api/dead_letters/orders/${first.id}`);
    check("masks: the payload's masked field reaches only a caller its predicate admits",
      letter?.payload?.note === null && byId.status === 200 && byId.body.payload?.note === "confidential", { letter, byId });
    const stuck = await send(reader, "GET", "/api/ops/stuck");
    check("handler: a queryHandler reads it through DeadLetter.all()", stuck.status === 200 && stuck.body.items?.[0]?.id === first.id, stuck);

    const other = await send(stranger, "GET", "/api/dead_letters/orders");
    const otherRetry = await send(stranger, "POST", `/api/dead_letters/orders/${first.id}/retry`, {});
    check("tenant: another tenant lists none and cannot retry", other.status === 200 && other.body.total === 0 && otherRetry.status === 404, { other, otherRetry });

    const none = await send(homeless, "GET", "/api/dead_letters/orders");
    const noneRetry = await send(homeless, "POST", `/api/dead_letters/orders/${first.id}/retry`, {});
    const looseRetry = await send(homeless, "POST", `/api/dead_letters/orders/${loose}/retry`, {});
    check("tenant: a caller of no tenant lists none and cannot retry, a row of no tenant included",
      none.status === 200 && none.body.total === 0 && noneRetry.status === 404 && looseRetry.status === 404, { none, noneRetry, looseRetry });

    await ok(clerk, "POST", `/api/gates/${first.gate}/update`, { open: true });
    await q("update d.__outbox set next_attempt_at = now() + interval '1 day' where id = $1", [first.id]);
    const retried = await send(operator, "POST", `/api/dead_letters/orders/${first.id}/retry`, {});
    await until(async () => (await q("select 1 from d.__outbox where id = $1 and dispatched_at is not null", [first.id])).length === 1);
    const [row] = await q("select attempts, dead_at, next_attempt_at, payload->>'order' as order from d.__outbox where id = $1", [first.id]);
    check("retry: the row is delivered on a fresh budget and leaves the list",
      retried.status === 204 && row.attempts === 0 && row.dead_at === null && row.next_attempt_at === null && row.order === first.order &&
        (await ok(clerk, "GET", `/api/gates/${first.gate}`)).passed === 1 && (await ok(reader, "GET", "/api/dead_letters/orders")).total === 0,
      { retried, row });

    // Six callers load the letter, and each of them waits at the write of its retry until
    // the row is free.
    const raced = await park();
    const lock = new pg.Client({ connectionString: databaseUrl });
    await lock.connect();
    await lock.query("begin");
    await lock.query("select 1 from d.__outbox where id = $1 for update", [raced.id]);
    const racing = Array.from({ length: 6 }, () => send(operator, "POST", `/api/dead_letters/orders/${raced.id}/retry`, {}));
    await until(async () => (await q("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query ilike 'update%__outbox%'"))[0].n === 6);
    await lock.query("commit");
    await lock.end();
    const answers = (await Promise.all(racing)).map((r) => r.status).sort();
    check("race: of several retries of one letter at the same time one is accepted, and the others find none",
      JSON.stringify(answers) === JSON.stringify([204, 404, 404, 404, 404, 404]), answers);
    await until(async () => (await ok(reader, "GET", "/api/dead_letters/orders")).total === 1);
    await send(operator, "POST", `/api/dead_letters/orders/${raced.id}/discard`, {});

    const second = await park();
    const discarded = await send(operator, "POST", `/api/dead_letters/orders/${second.id}/discard`, {});
    check("discard: the row is gone and its listener never ran",
      discarded.status === 204 && (await q("select 1 from d.__outbox where id = $1", [second.id])).length === 0 &&
        (await send(reader, "GET", `/api/dead_letters/orders/${second.id}`)).status === 404 &&
        (await ok(clerk, "GET", `/api/gates/${second.gate}`)).passed === 0, { discarded });
  });

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit(reportChecks(await runMikroDeadLetterChecks(url, Number(process.env.PORT ?? 8125), process.argv[2])) ? 0 : 1);
}
