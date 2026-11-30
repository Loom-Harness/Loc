// Spike S12 prototype: ONE delivery table (outbox + relay + inbox) for the node backend.
// Replaces out/<dep>/http/workflows.ts createOutboxDispatcher/startOutboxRelay and the
// channels.ts consumer loop. Plain pg, hand-written; not generated.
import pg from "pg";

export const DDL = `
CREATE TABLE IF NOT EXISTS _delivery (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigserial NOT NULL,             -- commit-order tiebreak for the per-key pick
  message_id    uuid NOT NULL,                  -- envelope id; shared by every row of one message
  kind          text NOT NULL CHECK (kind IN ('listener','handler','channel')),
  destination   text NOT NULL,                  -- consumer key / handler / channel address
  type          text NOT NULL,
  payload       jsonb NOT NULL,
  order_key     text NULL,                      -- listenerOrderKey; NULL = unordered
  tenant        text NULL,                      -- eventTenant (row 358 + channel tenant: arm)
  origin        jsonb NULL,                     -- {id,role,homeOrg,operatingOrg,isSystem,causedBy}
  correlation_id text NULL, causation_id text NULL,
  reply_to_run  uuid NULL,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts      int NOT NULL DEFAULT 0,
  last_error    text NULL,
  done_at       timestamptz NULL,
  dead_at       timestamptz NULL,
  UNIQUE (message_id, destination)              -- = the inbox: a redelivery writes nothing
);
CREATE INDEX IF NOT EXISTS _delivery_pending_idx ON _delivery (next_attempt_at, seq) WHERE done_at IS NULL AND dead_at IS NULL;
CREATE INDEX IF NOT EXISTS _delivery_key_idx ON _delivery (destination, order_key, seq) WHERE done_at IS NULL;
`;

export const POLICY = { maxAttempts: 3, backoffMs: (n) => Math.min(20 * 2 ** n, 200) };

// deliveryRows(message): one row per local listener + one per listed channel.
export async function writeRows(tx, msg, plan) {
  const rows = [
    ...plan.listeners.filter((l) => l.event === msg.type).map((l) => ({ kind: "listener", destination: l.name, order_key: l.orderKey ? String(msg.payload[l.orderKey]) : null })),
    ...plan.channels.filter((c) => c.carries.includes(msg.type)).map((c) => ({ kind: "channel", destination: c.address, order_key: c.key ? String(msg.payload[c.key]) : null })),
  ];
  for (const r of rows) {
    await tx.query(
      `INSERT INTO _delivery (message_id,kind,destination,type,payload,order_key,tenant,origin,correlation_id,causation_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (message_id,destination) DO NOTHING`,
      [msg.id, r.kind, r.destination, msg.type, msg.payload, r.order_key, msg.tenant, msg.origin ?? null, msg.correlationId ?? null, msg.causationId ?? null],
    );
  }
  return rows.length;
}

// The shared relay-pick SQL (listenerOrderKey): the oldest undone row of its key only.
export const PICK = `
SELECT d.* FROM _delivery d
 WHERE d.done_at IS NULL AND d.dead_at IS NULL AND d.next_attempt_at <= now()
   AND (d.order_key IS NULL OR NOT EXISTS (
        SELECT 1 FROM _delivery e
         WHERE e.destination = d.destination AND e.order_key = d.order_key
           AND e.done_at IS NULL AND e.seq < d.seq))
 ORDER BY d.seq LIMIT 1 FOR UPDATE SKIP LOCKED`;

// One row per transaction: claim, run with its effects, mark done — or spend an attempt.
export async function relayOnce(pool, handlers, log = () => {}) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const { rows } = await c.query(PICK);
    if (rows.length === 0) { await c.query("COMMIT"); return false; }
    const row = rows[0];
    await c.query("SAVEPOINT h");
    try {
      await handlers[row.destination](c, row);
      await c.query("UPDATE _delivery SET done_at = now() WHERE id = $1", [row.id]);
    } catch (err) {
      await c.query("ROLLBACK TO SAVEPOINT h");
      const attempts = row.attempts + 1;
      const dead = attempts >= POLICY.maxAttempts;
      await c.query(
        `UPDATE _delivery SET attempts=$2, last_error=$3, next_attempt_at = now() + ($4 || ' milliseconds')::interval,
                dead_at = CASE WHEN $5 THEN now() END WHERE id=$1`,
        [row.id, attempts, String(err.message), String(POLICY.backoffMs(attempts)), dead],
      );
      if (dead) log({ event: "delivery_dead_lettered", id: row.id, destination: row.destination, tenant: row.tenant });
    }
    await c.query("COMMIT");
    return true;
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; }
  finally { c.release(); }
}

export async function drain(pool, handlers, log, maxIdle = 30) {
  let idle = 0;
  while (idle < maxIdle) { if (await relayOnce(pool, handlers, log)) idle = 0; else { idle++; await new Promise((r) => setTimeout(r, 15)); } }
}

// DeadLetter built-in aggregate operations (#6657): tenant-scoped by the row's tenant column.
export const deadLetters = {
  list: (db, tenant) => db.query("SELECT id,type,destination,attempts,last_error FROM _delivery WHERE dead_at IS NOT NULL AND done_at IS NULL AND tenant = $1", [tenant]),
  retry: (db, tenant, id) => db.query("UPDATE _delivery SET dead_at=NULL, attempts=0, next_attempt_at=now() WHERE id=$1 AND tenant=$2 AND dead_at IS NOT NULL", [id, tenant]),
  discard: (db, tenant, id) => db.query("UPDATE _delivery SET done_at=now(), last_error='discarded' WHERE id=$1 AND tenant=$2 AND dead_at IS NOT NULL", [id, tenant]),
};

// In-memory broker with a retained log + per-group offsets (Streams/Kafka shape; new group starts at 0 = EARLIEST).
export function memoryBroker() {
  const log = new Map(); const offsets = new Map();
  return {
    publish(addr, env) { (log.get(addr) ?? log.set(addr, []).get(addr)).push(env); },
    async poll(addr, group, fn) {
      const k = addr + "|" + group; const off = offsets.get(k) ?? 0; const msgs = log.get(addr) ?? [];
      for (let i = off; i < msgs.length; i++) { await fn(msgs[i]); offsets.set(k, i + 1); } // ack after fn
    },
    rewind(addr, group, to) { offsets.set(addr + "|" + group, to); }, // simulates a redelivery
  };
}

export const newPool = (db) => new pg.Pool({ connectionString: `postgres://postgres:pw@localhost:55432/${db}`, max: 4 });
