// The transactional outbox's row store — `platform/outbox.store.ts`.
//
// The only module that reads or writes the rows a durable event owes:
//
//   recordOutbox(db, rows)                          // in the raising write's transaction
//   openOutbox(work).deliver(batch, relay)          // `work`: the relay's, for the system
//
// The store holds the statements and the transactions they run in; what a row
// holds, whom it is sent to and what a failure costs it are the caller's
// (`src/ir/plan/delivery.ts`, `OUTBOX_RELAY`).  A row is a platform row: its
// `tenant` says whose event it carries, and the relay delivers every tenant's.
//
// On drizzle each row is claimed, sent and settled in one transaction, so a
// listener's effects and the done mark commit together.  On MikroORM a pass
// claims its batch in one transaction and the listeners write beside it.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { TS_RUNTIME } from "../../../generator/_symbols/plan.js";
import { MIKRO_OUTBOX_ROW_CLASS } from "../../../generator/typescript/emit/mikroorm.js";
import { barrel, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import {
  deliveryClaimByIdSql,
  deliveryPickSql,
  parkedCountSql,
  parkUndestinedSql,
} from "../../../ir/plan/delivery.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { lines } from "../../../util/code-builder.js";

export interface OutboxStoreArgs {
  readonly usingMikro: boolean;
  readonly tables: SystemTables;
  /** A listener's workflow pins an isolation level (`relayIsolations`). */
  readonly pinned: boolean;
}

/** `platform/outbox.store.ts`, for a deployable whose outbox is mapped. */
export function renderOutboxStore(args: OutboxStoreArgs): string {
  return args.usingMikro ? mikroStore() : drizzleStore(args);
}

const WORK = `${refType(tsNamed(NODE_MODULES.work, "Work"))}<${TT.SystemScope}>`;

const HEAD = "// Auto-generated — the events a commit owes, one row per delivery.";

const FAILURE = [
  "export interface OutboxFailure {",
  "  readonly attempts: number;",
  "  readonly error: string;",
  "  /** Not before when to try again; null parks the message. */",
  "  readonly retryAt: Date | null;",
  "  /** The tenant that refused the delivery. */",
  "  readonly refusedTenant?: string | undefined;",
  "  /** Whose dead letter it is once parked, when the message has no tenant. */",
  "  readonly parksUnder?: string | undefined;",
  "}",
  "",
];

/** The members of `OutboxRelay` both adapters have. */
const relayMembers = [
  "  /** What a failed send costs the message, or undefined when it is not at fault",
  "   *  (the broker is down): the pass ends there with the error, and the message",
  "   *  keeps its attempts. */",
  "  failed(message: OutboxMessage, err: unknown): OutboxFailure | undefined;",
  "  /** The message spent its last attempt and is parked. */",
  "  parked(message: OutboxMessage, failure: OutboxFailure): void;",
];

const OPENER = [`export function openOutbox(work: ${WORK}) {`, "  return {"];

/** `recordOutbox`: `insert` writes `rows` on `conn`. */
const recorder = (handle: string, rows: string, insert: readonly string[]): string[] => [
  "/** Record what events owe, on `db`: the transaction of the write that raised them. */",
  `export async function recordOutbox(db: ${TT.Db}, rows: ${rows}): Promise<void> {`,
  "  if (rows.length === 0) return;",
  `  const conn = ${T.sqlOf}<${handle}>(db);`,
  ...insert,
  "}",
  "",
];

const PRUNE_DOC = "    /** Drop the messages delivered before `cutoff`; a parked one stays. */";

function drizzleStore({ tables, pinned }: OutboxStoreArgs): string {
  const outbox = ref(tsNamed(barrel("schema"), TS_RUNTIME.outboxTable));
  const [claimHead, claimTail] = deliveryClaimByIdSql(tables).split("$1") as [string, string];
  const tx = `${TT.NodePgDatabase}`;
  return lines(
    HEAD,
    "",
    `export type OutboxRow = typeof ${outbox}.$inferInsert;`,
    "",
    "/** One claimed row: one event for one listener or channel. */",
    "export interface OutboxMessage {",
    "  readonly id: string;",
    "  readonly type: string;",
    "  readonly payload: Record<string, unknown>;",
    "  /** Shared by every row of one raise: what a listener's inbox claims. */",
    "  readonly messageId: string;",
    "  readonly destination: string;",
    "  /** Whose event it carries; null for one of no tenant. */",
    "  readonly tenant: string | null;",
    "  readonly attempts: number;",
    "}",
    "",
    ...FAILURE,
    ...(pinned
      ? [
          'export type OutboxIsolation = "read uncommitted" | "read committed" | "repeatable read" | "serializable";',
          "",
        ]
      : []),
    "export interface OutboxRelay {",
    "  /** Run the message's one listener in the transaction that settles the message, so",
    "   *  its effects and the done mark commit together. */",
    `  send(message: OutboxMessage, work: ${WORK}): Promise<void>;`,
    ...relayMembers,
    ...(pinned
      ? [
          "  /** The isolation level the listener's workflow pins, if it does. */",
          "  isolation(destination: string): OutboxIsolation | undefined;",
        ]
      : []),
    "}",
    "",
    "const messageOf = (rows: readonly unknown[]): OutboxMessage | undefined => {",
    '  const row = rows[0] as (Omit<OutboxMessage, "messageId"> & { message_id: string }) | undefined;',
    "  return (",
    "    row && {",
    "      id: row.id,",
    "      type: row.type,",
    "      payload: row.payload,",
    "      messageId: row.message_id,",
    "      destination: row.destination,",
    "      tenant: row.tenant,",
    "      attempts: row.attempts,",
    "    }",
    "  );",
    "};",
    "",
    "/** What a pass did with a claimed message.  `halted` is the error that ends the pass:",
    " *  the message is not at fault, and its row stays as it was. */",
    "interface Settled {",
    "  readonly message: OutboxMessage;",
    "  readonly failure?: OutboxFailure;",
    "  readonly halted?: { readonly err: unknown };",
    "}",
    "",
    "/** Send a claimed message in a savepoint and settle it in the transaction of `work`. */",
    `async function settle(work: ${WORK}, message: OutboxMessage, relay: OutboxRelay): Promise<Settled> {`,
    "  try {",
    "    await work.transaction((work) => relay.send(message, work));",
    "  } catch (err) {",
    "    const failure = relay.failed(message, err);",
    "    if (failure === undefined) return { message, halted: { err } };",
    `    await work.run((db) => ${T.sqlOf}<${tx}>(db).update(${outbox}).set({`,
    "      attempts: failure.attempts,",
    "      lastError: failure.error,",
    "      nextAttemptAt: failure.retryAt,",
    "      deadAt: failure.retryAt === null ? new Date() : null,",
    "      ...(failure.retryAt === null && message.tenant === null && failure.parksUnder !== undefined",
    "        ? { tenant: failure.parksUnder }",
    "        : {}),",
    `    }).where(${T.eq}(${outbox}.id, message.id)));`,
    "    return { message, failure };",
    "  }",
    `  await work.run((db) => ${T.sqlOf}<${tx}>(db).update(${outbox}).set({ dispatchedAt: new Date() }).where(${T.eq}(${outbox}.id, message.id)));`,
    "  return { message };",
    "}",
    "",
    ...recorder(tx, "OutboxRow[]", [`  await conn.insert(${outbox}).values(rows);`]),
    ...OPENER,
    PRUNE_DOC,
    "    async prune(cutoff: Date): Promise<void> {",
    `      await work.run((db) => ${T.sqlOf}<${tx}>(db).delete(${outbox}).where(${ref(tsNamed("drizzle-orm", "lt"))}(${outbox}.dispatchedAt, cutoff)));`,
    "    },",
    "    /** Park the rows that name no destination: no relay can deliver them. */",
    "    async parkUndestined(): Promise<void> {",
    `      await work.run((db) => ${T.sqlOf}<${tx}>(db).execute(${T.sql}\`${parkUndestinedSql(tables)}\`));`,
    "    },",
    "    /** How many messages each destination has parked. */",
    "    async parkedCounts(): Promise<{ listener: string; count: number }[]> {",
    `      const { rows } = await work.run((db) => ${T.sqlOf}<${tx}>(db).execute(${T.sql}\`${parkedCountSql(tables)}\`));`,
    "      return rows as { listener: string; count: number }[];",
    "    },",
    "    /** Deliver up to `limit` messages, each in a transaction of its own.  A keyed",
    "     *  listener gets a key's messages in commit order: one that waits or is parked",
    "     *  holds back the later ones. */",
    "    async deliver(limit: number, relay: OutboxRelay): Promise<void> {",
    "      for (let taken = 0; taken < limit; taken++) {",
    `        ${pinned ? "let" : "const"} settled = await work.transaction(async (work)${pinned ? ": Promise<Settled | undefined>" : ""} => {`,
    `          const message = messageOf((await work.run((db) => ${T.sqlOf}<${tx}>(db).execute(${T.sql}\`${deliveryPickSql("1", tables)}\`))).rows);`,
    "          if (message === undefined) return undefined;",
    ...(pinned
      ? [
          "          // A level is fixed when a transaction begins, so this one only finds the",
          "          // message; it is claimed again below.",
          "          if (relay.isolation(message.destination) !== undefined) return { message };",
        ]
      : []),
    "          return settle(work, message, relay);",
    "        });",
    "        if (settled === undefined) return;",
    ...(pinned
      ? [
          "        const { message } = settled;",
          "        const level = relay.isolation(message.destination);",
          "        if (level !== undefined) {",
          "          settled = await work.transaction(async (work) => {",
          `            const again = messageOf((await work.run((db) => ${T.sqlOf}<${tx}>(db).execute(${T.sql}\`${claimHead}\${message.id}${claimTail}\`))).rows);`,
          "            // Another relay has it meanwhile.",
          "            return again === undefined ? { message } : settle(work, again, relay);",
          "          }, level);",
          "        }",
        ]
      : []),
    "        const { failure, halted } = settled;",
    "        if (halted) throw halted.err;",
    "        if (failure?.retryAt === null) relay.parked(settled.message, failure);",
    "      }",
    "    },",
    "  };",
    "}",
    "",
  );
}

function mikroStore(): string {
  const row = ref(tsNamed(barrel("entities"), MIKRO_OUTBOX_ROW_CLASS));
  return lines(
    HEAD,
    "",
    "/** One event for every listener of its type. */",
    "export interface OutboxRow {",
    "  readonly type: string;",
    "  readonly payload: object;",
    "}",
    "",
    "export interface OutboxMessage {",
    "  readonly id: string;",
    "  readonly type: string;",
    "  readonly payload: Record<string, unknown>;",
    "  readonly attempts: number;",
    "}",
    "",
    ...FAILURE,
    "export interface OutboxRelay {",
    "  send(message: OutboxMessage): Promise<void>;",
    ...relayMembers,
    "}",
    "",
    ...recorder(TT.EntityManager, "readonly OutboxRow[]", [
      "  const em = conn.fork({ keepTransactionContext: true });",
      "  for (const { type, payload } of rows) {",
      `    await em.insert(${row}, { id: ${T.randomUUID}(), occurredAt: new Date(), type, payload, dispatchedAt: null, attempts: 0, deadAt: null });`,
      "  }",
    ]),
    ...OPENER,
    PRUNE_DOC,
    "    async prune(cutoff: Date): Promise<void> {",
    `      await work.run((db) => ${T.sqlOf}<${TT.EntityManager}>(db).fork().nativeDelete(${row}, { dispatchedAt: { $lt: cutoff } }));`,
    "    },",
    "    /** Deliver up to `limit` messages, oldest first.  No other relay takes one of",
    "     *  them meanwhile. */",
    "    async deliver(limit: number, relay: OutboxRelay): Promise<void> {",
    "      const parked: [OutboxMessage, OutboxFailure][] = [];",
    "      const halted = await work.transaction(async (work) => {",
    `        const rows = await work.run((db) => ${T.sqlOf}<${TT.EntityManager}>(db).find(`,
    `          ${row},`,
    "          { dispatchedAt: null, deadAt: null },",
    `          { orderBy: { occurredAt: "asc" }, limit, lockMode: ${ref(tsNamed("@mikro-orm/postgresql", "LockMode"))}.PESSIMISTIC_PARTIAL_WRITE },`,
    "        ));",
    "        const mark = (id: string, now: object) =>",
    `          work.run((db) => ${T.sqlOf}<${TT.EntityManager}>(db).nativeUpdate(${row}, { id }, now));`,
    "        for (const { id, type, payload, attempts } of rows) {",
    "          const message: OutboxMessage = { id, type, payload: payload as Record<string, unknown>, attempts };",
    "          try {",
    "            await relay.send(message);",
    "            await mark(id, { dispatchedAt: new Date() });",
    "          } catch (err) {",
    "            const failure = relay.failed(message, err);",
    "            // What the pass delivered so far stays marked.",
    "            if (failure === undefined) return { err };",
    "            await mark(id, { attempts: failure.attempts, lastError: failure.error, deadAt: failure.retryAt === null ? new Date() : null });",
    "            if (failure.retryAt === null) parked.push([message, failure]);",
    "          }",
    "        }",
    "        return undefined;",
    "      });",
    "      for (const [message, failure] of parked) relay.parked(message, failure);",
    "      if (halted) throw halted.err;",
    "    },",
    "  };",
    "}",
    "",
  );
}
