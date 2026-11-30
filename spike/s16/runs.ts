// SPIKE S16 — hand-written durable run rows for workflow `Transfer` (not generated).
// What a plan fact `workflowRunShape` would drive: steps by ordinal, saved values,
// compensation per step, and the run row advanced IN THE STEP'S OWN TRANSACTION.
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { deferredDispatcher, type DomainEventDispatcher } from "../domain/events";
import { DomainError } from "../domain/errors";
import * as Ids from "../domain/ids";
import { dispatchCredit, dispatchDebit } from "./ledger-dispatch";

type Db = NodePgDatabase<any>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Saved = { acct: string; n: number; fee: number };
interface StepDef {
  name: string;
  comp: "undo" | "final" | "none";
  run(tx: Tx, ev: DomainEventDispatcher, s: Saved): Promise<unknown>;
  undo?(tx: Tx, ev: DomainEventDispatcher, s: Saved): Promise<unknown>;
}
// workflowRunShape("Transfer").create — ordinal = index.
const TRANSFER: StepDef[] = [
  { name: "first", comp: "undo",
    run: (tx, ev, s) => dispatchCredit(tx as any, ev, { acct: Ids.AccountId(s.acct), n: s.n }),
    undo: (tx, ev, s) => dispatchDebit(tx as any, ev, { acct: Ids.AccountId(s.acct), n: s.n }) },
  { name: "second", comp: "undo",
    run: (tx, ev, s) => dispatchCredit(tx as any, ev, { acct: Ids.AccountId(s.acct), n: 100 }),
    undo: (tx, ev, s) => dispatchDebit(tx as any, ev, { acct: Ids.AccountId(s.acct), n: 100 }) },
  { name: "third", comp: "final",
    run: (tx, ev, s) => dispatchCredit(tx as any, ev, { acct: Ids.AccountId(s.acct), n: s.fee }) },
];

export const OWNER = `${process.pid}-${randomUUID().slice(0, 8)}`;
const LEASE_MS = Number(process.env.RUN_LEASE_MS ?? 2000);
const MAX_ATTEMPTS = 5; // the one retry policy (row 195)
class LeaseLost extends Error {}

export async function ensureRunTable(db: Db) {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS ledger._workflow_run (
    id uuid PRIMARY KEY,                 -- run id: the effectKey / sent-command-id base (row 403)
    workflow text NOT NULL,
    handler text NOT NULL,               -- 'create' | 'on:<Event>'
    instance_id uuid,                    -- null for a stateless reaction (row 445)
    tenant text,                         -- null for a crossTenant-started run (row 398)
    origin jsonb,                        -- short principal copy (row 365)
    start_message_id uuid UNIQUE,        -- inbox message that started it: a redelivery is a no-op
    status text NOT NULL,                -- running|waiting|undoing|done|failed|failed-to-undo
    direction text NOT NULL,             -- forward|backward
    position int NOT NULL,               -- ordinal of the newest committed (forward) / not-yet-undone (backward) step; -1 = none
    saved jsonb NOT NULL,                -- inputs + lets live across a step boundary (undoInputs ∪ resume inputs)
    steps jsonb NOT NULL DEFAULT '[]',   -- [{ordinal,name,state:committed|undone|failed,attempt,at}] for W.instance(id)
    failure jsonb,                       -- {step, problem} -> the problem+json "step" member (row 590)
    waiting_on uuid,                     -- outbox message id of a cross-db send awaiting Done/Rejected/Exhausted
    attempt int NOT NULL DEFAULT 1,
    lease_owner text, lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
}

const lease = () => new Date(Date.now() + LEASE_MS).toISOString();
const crashIf = (point: string) => {
  if (process.env.CRASH_AFTER === point) { console.error(`SPIKE: SIGKILL after ${point}`); process.kill(process.pid, "SIGKILL"); }
};

/** CAS on (position, direction, lease owner) inside the step's transaction: a stale worker's commit fails. */
async function advance(tx: Tx, id: string, from: number, to: number, dir: string, entry: object, extra = sql``) {
  const r: any = await tx.execute(sql`UPDATE ledger._workflow_run
     SET position = ${to}, steps = steps || ${JSON.stringify([entry])}::jsonb, lease_until = ${lease()}, updated_at = now() ${extra}
     WHERE id = ${id} AND position = ${from} AND direction = ${dir} AND lease_owner = ${OWNER}`);
  if (r.rowCount !== 1) throw new LeaseLost(`run ${id}: lost the lease at ${from}`);
}

async function load(db: Db, id: string) {
  const r: any = await db.execute(sql`SELECT * FROM ledger._workflow_run WHERE id = ${id}`);
  return r.rows[0];
}

export async function startRun(db: Db, handler: string, saved: Saved, startMessageId?: string) {
  const id = randomUUID();
  await db.execute(sql`INSERT INTO ledger._workflow_run (id, workflow, handler, instance_id, status, direction, position, saved, start_message_id, lease_owner, lease_until)
    VALUES (${id}, 'Transfer', ${handler}, ${id}, 'running', 'forward', -1, ${JSON.stringify(saved)}::jsonb, ${startMessageId ?? null}, ${OWNER}, ${lease()})`);
  return id;
}

/** Drive a leased run to an end state from wherever its row says it is. */
export async function drive(db: Db, events: DomainEventDispatcher, id: string): Promise<any> {
  let run = await load(db, id);
  const s: Saved = run.saved;
  if (run.direction === "forward") {
    for (let k = run.position + 1; k < TRANSFER.length; k++) {
      const st = TRANSFER[k]!;
      const ev = deferredDispatcher(events);
      try {
        await db.transaction(async (tx) => {
          await st.run(tx, ev, s);
          await advance(tx, id, k - 1, k, "forward", { ordinal: k, name: st.name, state: "committed", attempt: run.attempt, at: new Date().toISOString() });
        });
      } catch (err) {
        if (err instanceof LeaseLost) throw err;
        // A failure after a committed step starts the undos (row 224); a domain
        // failure is not retried.  (Transient errors: retry by policy first — not shown.)
        const problem = { message: (err as Error).message, domain: err instanceof DomainError };
        await db.execute(sql`UPDATE ledger._workflow_run SET direction = 'backward', status = 'undoing',
            failure = ${JSON.stringify({ step: st.name, problem })}::jsonb,
            steps = steps || ${JSON.stringify([{ ordinal: k, name: st.name, state: "failed", attempt: run.attempt }])}::jsonb
          WHERE id = ${id} AND lease_owner = ${OWNER} AND direction = 'forward'`);
        return drive(db, events, id);
      }
      await ev.flush();
      crashIf(st.name);
    }
    await db.execute(sql`UPDATE ledger._workflow_run SET status = 'done', lease_owner = NULL WHERE id = ${id} AND lease_owner = ${OWNER}`);
    return load(db, id);
  }
  // backward: newest first (row 227); `final` and lone sends are skipped, never undone.
  for (let k = run.position; k >= 0; k--) {
    const st = TRANSFER[k]!;
    const ev = deferredDispatcher(events);
    try {
      await db.transaction(async (tx) => {
        if (st.comp === "undo") await st.undo!(tx, ev, s);
        await advance(tx, id, k, k - 1, "backward",
          { ordinal: k, name: st.name, state: st.comp === "undo" ? "undone" : "kept", attempt: run.attempt, at: new Date().toISOString() });
      });
    } catch (err) {
      if (err instanceof LeaseLost) throw err;
      // a failing undo: retried by the policy, then parked; older undos wait (row 227)
      run = await load(db, id);
      if (run.attempt >= MAX_ATTEMPTS)
        await db.execute(sql`UPDATE ledger._workflow_run SET status = 'failed-to-undo', lease_owner = NULL WHERE id = ${id}`);
      else
        await db.execute(sql`UPDATE ledger._workflow_run SET attempt = attempt + 1, lease_until = now() WHERE id = ${id}`);
      return load(db, id);
    }
    await ev.flush();
    crashIf(`undo:${st.name}`);
  }
  await db.execute(sql`UPDATE ledger._workflow_run SET status = 'failed', lease_owner = NULL WHERE id = ${id} AND lease_owner = ${OWNER}`);
  return load(db, id);
}

/** The recovery sweep: take expired leases, bump attempt; a crashed `create` turns backward (row 406),
 *  a crashed `on` run continues in its direction (row 223). */
export async function recover(db: Db, events: DomainEventDispatcher) {
  const r: any = await db.execute(sql`UPDATE ledger._workflow_run w
      SET lease_owner = ${OWNER}, lease_until = ${lease()}, attempt = attempt + 1,
          direction = CASE WHEN w.handler = 'create' THEN 'backward' ELSE w.direction END,
          status = CASE WHEN w.handler = 'create' OR w.direction = 'backward' THEN 'undoing' ELSE w.status END,
          failure = CASE WHEN w.handler = 'create' AND w.direction = 'forward' THEN '{"step":null,"problem":{"message":"crashed during create"}}'::jsonb ELSE w.failure END
    WHERE id IN (SELECT id FROM ledger._workflow_run
                 WHERE status IN ('running','undoing') AND lease_until < now()
                 ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 10)
    RETURNING id, handler, direction, position, attempt`);
  for (const row of r.rows) {
    console.error(`SPIKE: recovered run ${row.id} handler=${row.handler} dir=${row.direction} position=${row.position} attempt=${row.attempt}`);
    await drive(db, events, row.id).catch((e) => console.error("SPIKE: drive failed", e.message));
  }
}

export async function readInstance(db: Db, id: string) {
  const r: any = await db.execute(sql`SELECT id, workflow, handler, status, direction, position, steps, failure, attempt FROM ledger._workflow_run WHERE instance_id = ${id} ORDER BY created_at`);
  return r.rows[0] ? { id, workflow: r.rows[0].workflow, runs: r.rows } : undefined;
}
