// The transactional outbox's row store — `platform/outbox.store.ts`.
//
// The only module that reads or writes the rows a durable event owes:
//
//   openOutbox(tx, systemScope("outbox capture")).record(rows)
//   openOutbox(db, systemScope("outbox relay")).deliver(batch, relay)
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
import { tsNamed } from "../../../generator/_imports/ts.js";
import { TS_RUNTIME } from "../../../generator/_symbols/plan.js";
import { MIKRO_OUTBOX_ROW_CLASS } from "../../../generator/typescript/emit/mikroorm.js";
import { barrel } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import {
  deliveryClaimByIdSql,
  deliveryPickSql,
  parkUndestinedSql,
} from "../../../ir/plan/delivery.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { lines } from "../../../util/code-builder.js";

/** Where the store lives. */
export const OUTBOX_STORE = {
  file: "platform/outbox.store.ts",
  module: "~/platform/outbox.store",
} as const;

/** `openOutbox(db, systemScope(<why>))`. */
export const openOutboxStore = (db: string, why: string): string =>
  `${ref(tsNamed(OUTBOX_STORE.module, "openOutbox"))}(${db}, ${T.systemScope}(${JSON.stringify(why)}))`;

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

const HEAD = "// Auto-generated — the events a commit owes, one row per delivery.";

const FAILURE = [
  "export interface OutboxFailure {",
  "  readonly attempts: number;",
  "  readonly error: string;",
  "  /** Not before when to try again; null parks the message. */",
  "  readonly retryAt: Date | null;",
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

const opener = (handle: string): string[] => [
  `export function openOutbox(db: ${TT.Db}, _within: ${TT.SystemScope}) {`,
  `  const conn = ${T.sqlOf}<${handle}>(db);`,
  "  return {",
];

const RECORD_DOC =
  "    /** Record what an event owes, in the transaction of the write that raised it. */";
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
    "  /** Run the message's one listener over `handle`: the transaction that settles",
    "   *  the message, so its effects and the done mark commit together. */",
    `  send(message: OutboxMessage, handle: ${TT.Db}): Promise<void>;`,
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
    "      attempts: row.attempts,",
    "    }",
    "  );",
    "};",
    "",
    "/** Send a claimed message in a savepoint and settle it in `tx`; the failure it",
    " *  was charged with, if any. */",
    `async function settle(tx: ${tx}, message: OutboxMessage, relay: OutboxRelay): Promise<OutboxFailure | undefined> {`,
    "  try {",
    "    await tx.transaction((sp) => relay.send(message, sp));",
    `    await tx.update(${outbox}).set({ dispatchedAt: new Date() }).where(${T.eq}(${outbox}.id, message.id));`,
    "    return undefined;",
    "  } catch (err) {",
    "    const failure = relay.failed(message, err);",
    "    if (failure === undefined) throw err;",
    `    await tx.update(${outbox}).set({`,
    "      attempts: failure.attempts,",
    "      lastError: failure.error,",
    "      nextAttemptAt: failure.retryAt,",
    "      deadAt: failure.retryAt === null ? new Date() : null,",
    `    }).where(${T.eq}(${outbox}.id, message.id));`,
    "    return failure;",
    "  }",
    "}",
    "",
    ...opener(tx),
    RECORD_DOC,
    "    async record(rows: OutboxRow[]): Promise<void> {",
    `      if (rows.length > 0) await conn.insert(${outbox}).values(rows);`,
    "    },",
    PRUNE_DOC,
    "    async prune(cutoff: Date): Promise<void> {",
    `      await conn.delete(${outbox}).where(${ref(tsNamed("drizzle-orm", "lt"))}(${outbox}.dispatchedAt, cutoff));`,
    "    },",
    "    /** Park the rows that name no destination: no relay can deliver them. */",
    "    async parkUndestined(): Promise<void> {",
    `      await conn.execute(${T.sql}\`${parkUndestinedSql(tables)}\`);`,
    "    },",
    "    /** Deliver up to `limit` messages, each in a transaction of its own.  A keyed",
    "     *  listener gets a key's messages in commit order: one that waits or is parked",
    "     *  holds back the later ones. */",
    "    async deliver(limit: number, relay: OutboxRelay): Promise<void> {",
    "      for (let taken = 0; taken < limit; taken++) {",
    "        const claimed = await conn.transaction(async (tx) => {",
    `          const message = messageOf((await tx.execute(${T.sql}\`${deliveryPickSql("1", tables)}\`)).rows);`,
    "          if (message === undefined) return undefined;",
    ...(pinned
      ? [
          "          // A level is fixed when a transaction begins, so this one only finds the",
          "          // message; it is claimed again below.",
          "          if (relay.isolation(message.destination) !== undefined) return { message };",
        ]
      : []),
    "          return { message, failure: await settle(tx, message, relay) };",
    "        });",
    "        if (claimed === undefined) return;",
    pinned
      ? "        let { message, failure } = claimed;"
      : "        const { message, failure } = claimed;",
    ...(pinned
      ? [
          "        const isolationLevel = relay.isolation(message.destination);",
          "        if (isolationLevel !== undefined) {",
          "          failure = await conn.transaction(async (tx) => {",
          `            const again = messageOf((await tx.execute(${T.sql}\`${claimHead}\${message.id}${claimTail}\`)).rows);`,
          "            if (again === undefined) return undefined;",
          "            message = again;",
          "            return settle(tx, again, relay);",
          "          }, { isolationLevel });",
          "        }",
        ]
      : []),
    "        if (failure?.retryAt === null) relay.parked(message, failure);",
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
    ...opener(TT.EntityManager),
    RECORD_DOC,
    "    async record(rows: readonly OutboxRow[]): Promise<void> {",
    "      const em = conn.fork({ keepTransactionContext: true });",
    "      for (const { type, payload } of rows) {",
    `        await em.insert(${row}, { id: ${T.randomUUID}(), occurredAt: new Date(), type, payload, dispatchedAt: null, attempts: 0, deadAt: null });`,
    "      }",
    "    },",
    PRUNE_DOC,
    "    async prune(cutoff: Date): Promise<void> {",
    `      await conn.fork().nativeDelete(${row}, { dispatchedAt: { $lt: cutoff } });`,
    "    },",
    "    /** Deliver up to `limit` messages, oldest first.  No other relay takes one of",
    "     *  them meanwhile. */",
    "    async deliver(limit: number, relay: OutboxRelay): Promise<void> {",
    "      const parked: [OutboxMessage, OutboxFailure][] = [];",
    "      const halted = await conn.fork().transactional(async (tx) => {",
    "        const rows = await tx.find(",
    `          ${row},`,
    "          { dispatchedAt: null, deadAt: null },",
    `          { orderBy: { occurredAt: "asc" }, limit, lockMode: ${ref(tsNamed("@mikro-orm/postgresql", "LockMode"))}.PESSIMISTIC_PARTIAL_WRITE },`,
    "        );",
    "        for (const { id, type, payload, attempts } of rows) {",
    "          const message: OutboxMessage = { id, type, payload: payload as Record<string, unknown>, attempts };",
    "          try {",
    "            await relay.send(message);",
    `            await tx.nativeUpdate(${row}, { id }, { dispatchedAt: new Date() });`,
    "          } catch (err) {",
    "            const failure = relay.failed(message, err);",
    "            // What the pass delivered so far stays marked.",
    "            if (failure === undefined) return { err };",
    `            await tx.nativeUpdate(${row}, { id }, { attempts: failure.attempts, deadAt: failure.retryAt === null ? new Date() : null });`,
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
