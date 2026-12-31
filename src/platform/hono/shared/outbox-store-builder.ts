// The transactional outbox's row store — `platform/outbox.store.ts`.
//
// The only module that reads or writes the rows a durable event owes:
//
//   recordOutbox(db, rows)                          // in the raising write's transaction
//   openOutbox(work).deliver(busy, relay)           // `work`: the relay's, for the system
//
// The store holds the statements and the transactions they run in; what a row
// holds, whom it is sent to and what a failure costs it are the caller's
// (`src/ir/plan/delivery.ts`, `OUTBOX_RELAY`).  A row is a platform row: its
// `tenant_id` says whose event it carries, and the relay delivers every tenant's.
//
// Each row is claimed, sent and settled in one transaction, so a listener's effects
// and the done mark commit together, and two relays never wait for each other's rows.
// The two persistence adapters differ in how they spell a statement (`Spelling`) and in
// nothing else.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { TS_RUNTIME } from "../../../generator/_symbols/plan.js";
import { MIKRO_OUTBOX_ROW_CLASS } from "../../../generator/typescript/emit/mikroorm.js";
import { camelizeSnake } from "../../../generator/typescript/emit/schema.js";
import { barrel, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import {
  DELIVERY_COLUMNS,
  type Deliverable,
  deliveryClaimByIdSql,
  deliveryPickSql,
  dropUnheardSql,
  expireLettersSql,
  parkedCountSql,
  parkUndeliverableSql,
} from "../../../ir/plan/delivery.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { lines } from "../../../util/code-builder.js";
import { RUNTIME_ROW_TENANT, TENANT_COLUMN } from "../../../util/tenant-names.js";

export interface OutboxStoreArgs {
  readonly usingMikro: boolean;
  readonly tables: SystemTables;
  /** A listener's workflow pins an isolation level (`relayIsolations`). */
  readonly pinned: boolean;
  /** What the app delivers (`deliverables`). */
  readonly known: readonly Deliverable[];
  /** Of these, the kept envelopes nobody here hears (`ReceivedChannel.unheard`). */
  readonly unheard?: readonly Deliverable[];
  /** `consumerDestinations`. */
  readonly together: ReadonlyMap<string, readonly string[]>;
}

const WORK = `${refType(tsNamed(NODE_MODULES.work, "Work"))}<${TT.SystemScope}>`;

/** How an adapter spells the store's statements, each an expression over `db`. */
interface Spelling {
  /** The type of a row to insert. */
  readonly rowType: string;
  /** Insert `rows`. */
  readonly insert: string;
  /** The rows `text` answers; `$1` in it is the expression `param`. */
  select(text: string, param?: string): string;
  /** Set `columns` (the lines of an object literal) on the row `message.id`. */
  update(columns: string): string;
  /** Delete the rows dispatched before `cutoff`. */
  readonly prune: string;
}

function drizzleSpelling(): Spelling {
  const outbox = ref(tsNamed(barrel("schema"), TS_RUNTIME.outboxTable));
  const on = `${T.sqlOf}<${TT.NodePgDatabase}>(db)`;
  const text = (sql: string, param = ""): string =>
    `${T.sql}\`${sql.replace("$1", () => `\${${param}}`)}\``;
  return {
    rowType: `typeof ${outbox}.$inferInsert`,
    insert: `${on}.insert(${outbox}).values(rows)`,
    select: (sql, param) => `${on}.execute(${text(sql, param)}).then(({ rows }) => rows)`,
    update: (columns) =>
      `${on}.update(${outbox}).set(${columns}).where(${T.eq}(${outbox}.id, message.id))`,
    prune: `${on}.delete(${outbox}).where(${ref(tsNamed("drizzle-orm", "lt"))}(${outbox}.dispatchedAt, cutoff))`,
  };
}

/** The delivery columns a captured row names, and those of a deployable that signs callers
 *  in; MikroORM wants a value for each of the others. */
const CAPTURED = ["messageId", "kind", "destination", "orderKey"];
const CAPTURED_WITH_ORIGIN = [RUNTIME_ROW_TENANT, "origin"];

function mikroSpelling(): Spelling {
  const row = ref(tsNamed(barrel("entities"), MIKRO_OUTBOX_ROW_CLASS));
  // A fork: a row of one delivery is not kept for the next, and nothing it reads is
  // written back.
  const on = `${T.sqlOf}<${TT.EntityManager}>(db).fork({ keepTransactionContext: true })`;
  const given = ["type", "payload", ...CAPTURED];
  const quoted = (name: string): string => JSON.stringify(name);
  const unset = [
    "dispatchedAt",
    "deadAt",
    ...DELIVERY_COLUMNS.filter((c) => c.nullable).map((c) => camelizeSnake(c.name)),
  ]
    .filter((name) => !given.includes(name))
    .map((name) => `${name}: null`)
    .join(", ");
  const execute = (sql: string, param?: string): string =>
    `${on}.execute(${JSON.stringify(sql.replace("$1", "?"))}${param === undefined ? "" : `, [${param}]`})`;
  return {
    rowType: `Pick<${row}, ${given.map(quoted).join(" | ")}> & Partial<Pick<${row}, ${CAPTURED_WITH_ORIGIN.map(quoted).join(" | ")}>>`,
    insert: `${on}.insertMany(${row}, rows.map((row) => ({ id: ${T.randomUUID}(), occurredAt: new Date(), attempts: 0, ${unset}, ...row })))`,
    select: execute,
    update: (columns) => `${on}.nativeUpdate(${row}, { id: message.id }, ${columns})`,
    prune: `${on}.nativeDelete(${row}, { dispatchedAt: { $lt: cutoff } })`,
  };
}

/** `platform/outbox.store.ts`, for a deployable whose outbox is mapped. */
export function renderOutboxStore({
  usingMikro,
  tables,
  pinned,
  known,
  unheard = [],
  together,
}: OutboxStoreArgs): string {
  const say = usingMikro ? mikroSpelling() : drizzleSpelling();
  return lines(
    "// Auto-generated — the events a commit owes, one row per delivery.",
    "",
    `export type OutboxRow = ${say.rowType};`,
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
    "export interface OutboxFailure {",
    "  readonly attempts: number;",
    "  /** What the row keeps, and its dead letter shows. */",
    "  readonly error: string;",
    "  /** What the log says of it. */",
    "  readonly said: string;",
    "  /** The places in the code it passed. */",
    "  readonly places: readonly string[];",
    "  /** Not before when to try again; null parks the message. */",
    "  readonly retryAt: Date | null;",
    "  /** The tenant that refused the delivery. */",
    "  readonly refusedTenant?: string | undefined;",
    "  /** Whose dead letter it is once parked, when the message has no tenant. */",
    "  readonly parksUnder?: string | undefined;",
    "}",
    "",
    ...(pinned
      ? [
          'export type OutboxIsolation = "read uncommitted" | "read committed" | "repeatable read" | "serializable";',
          "",
        ]
      : []),
    "export interface OutboxRelay {",
    "  /** A message is held: nobody else takes it until its transaction ends. */",
    "  picked(message: OutboxMessage): void;",
    "  /** Run the message's one listener in the transaction that settles the message, so",
    "   *  its effects and the done mark commit together. */",
    `  send(message: OutboxMessage, work: ${WORK}): Promise<void>;`,
    "  /** What a failed send costs the message, or undefined when it is not at fault",
    "   *  (the broker is down): the delivery ends with the error, and the row stays as it",
    "   *  was. */",
    "  failed(message: OutboxMessage, err: unknown): OutboxFailure | undefined;",
    "  /** The message spent its last attempt and is parked. */",
    "  parked(message: OutboxMessage, failure: OutboxFailure): void;",
    ...(pinned
      ? [
          "  /** The isolation level the listener's workflow pins, if it does. */",
          "  isolation(destination: string): OutboxIsolation | undefined;",
        ]
      : []),
    "}",
    "",
    "const messageOf = (rows: readonly unknown[]): OutboxMessage | undefined => {",
    `  const row = rows[0] as (Omit<OutboxMessage, "messageId" | "tenant"> & { message_id: string; ${TENANT_COLUMN}: string | null }) | undefined;`,
    "  return (",
    "    row && {",
    "      id: row.id,",
    "      type: row.type,",
    "      payload: row.payload,",
    "      messageId: row.message_id,",
    "      destination: row.destination,",
    `      tenant: row.${TENANT_COLUMN},`,
    "      attempts: row.attempts,",
    "    }",
    "  );",
    "};",
    "",
    "/** What became of a claimed message: delivered, unless it has a failure. */",
    "interface Settled {",
    "  readonly message: OutboxMessage;",
    "  readonly failure?: OutboxFailure;",
    "}",
    "",
    "/** Send a claimed message in a savepoint and settle it in the transaction of `work`. */",
    `async function settle(work: ${WORK}, message: OutboxMessage, relay: OutboxRelay): Promise<Settled> {`,
    "  try {",
    "    await work.transaction((work) => relay.send(message, work));",
    "  } catch (err) {",
    "    const failure = relay.failed(message, err);",
    "    if (failure === undefined) throw err;",
    "    const spent = {",
    "      attempts: failure.attempts,",
    "      lastError: failure.error,",
    "      nextAttemptAt: failure.retryAt,",
    "      deadAt: failure.retryAt === null ? new Date() : null,",
    "      ...(failure.retryAt === null && message.tenant === null && failure.parksUnder !== undefined",
    `        ? { ${RUNTIME_ROW_TENANT}: failure.parksUnder }`,
    "        : {}),",
    "    };",
    `    await work.run((db) => ${say.update("spent")});`,
    "    return { message, failure };",
    "  }",
    `  await work.run((db) => ${say.update("{ dispatchedAt: new Date() }")});`,
    "  return { message };",
    "}",
    "",
    "/** Record what events owe, on `db`: the transaction of the write that raised them. */",
    `export async function recordOutbox(db: ${TT.Db}, rows: OutboxRow[]): Promise<void> {`,
    "  if (rows.length === 0) return;",
    `  await ${say.insert};`,
    "}",
    "",
    `export function openOutbox(work: ${WORK}) {`,
    "  return {",
    unheard.length === 0
      ? "    /** Drop the messages delivered before `cutoff`; a parked one stays. */"
      : [
          "    /** Drop the messages delivered before `cutoff`, and the parked envelopes this version",
          "     *  knows and nothing here hears; any other parked one stays. */",
        ],
    "    async prune(cutoff: Date): Promise<void> {",
    `      await work.run((db) => ${say.prune});`,
    unheard.length === 0
      ? null
      : `      await work.run((db) => ${say.select(dropUnheardSql(tables, unheard))});`,
    "    },",
    "    /** Drop the messages parked before `cutoff`, whatever became of them, and answer how",
    "     *  many of each event.  The later ones of their keys go out, as after a discard. */",
    "    async expireLetters(cutoff: Date): Promise<{ type: string; count: number }[]> {",
    `      return (await work.run((db) => ${say.select(expireLettersSql(tables), "cutoff")})) as { type: string; count: number }[];`,
    "    },",
    "    /** Park the rows nobody delivers: those that name no destination, and those older",
    "     *  than `ms` that this version of the app has no listener or channel for.  Until",
    "     *  then another version beside it may have one. */",
    "    async parkUndeliverable(ms: number) {",
    `      return (await work.run((db) => ${say.select(parkUndeliverableSql(tables, known), "ms")})) as { id: string; type: string; destination: string | null; attempts: number; error: string }[];`,
    "    },",
    "    /** How many messages each destination has parked. */",
    "    async parkedCounts(): Promise<{ listener: string; count: number }[]> {",
    `      return (await work.run((db) => ${say.select(parkedCountSql(tables))})) as { listener: string; count: number }[];`,
    "    },",
    "    /** Deliver the oldest message that is due and goes to none of `busy`, in a",
    "     *  transaction of its own.  A keyed listener gets a key's messages in commit order:",
    "     *  one that waits, is on its way or is parked holds back the later ones. */",
    "    async deliver(busy: readonly string[], relay: OutboxRelay): Promise<void> {",
    `      ${pinned ? "let" : "const"} settled = await work.join(async (work)${pinned ? ": Promise<Settled | undefined>" : ""} => {`,
    `        const message = messageOf(await work.run((db) => ${say.select(deliveryPickSql(tables, known, together), "JSON.stringify(busy)")}));`,
    "        if (message === undefined) return undefined;",
    "        relay.picked(message);",
    ...(pinned
      ? [
          "        // A level is fixed when a transaction begins, so this one only finds the",
          "        // message; it is claimed again below.",
          "        if (relay.isolation(message.destination) !== undefined) return { message };",
        ]
      : []),
    "        return settle(work, message, relay);",
    "      });",
    "      if (settled === undefined) return;",
    ...(pinned
      ? [
          "      const { message } = settled;",
          "      const level = relay.isolation(message.destination);",
          "      if (level !== undefined) {",
          "        settled = await work.join(async (work) => {",
          `          const again = messageOf(await work.run((db) => ${say.select(deliveryClaimByIdSql(tables), "message.id")}));`,
          "          // Another relay has it meanwhile.",
          "          return again === undefined ? { message } : settle(work, again, relay);",
          "        }, level);",
          "      }",
        ]
      : []),
    "      const { failure } = settled;",
    "      if (failure?.retryAt === null) relay.parked(settled.message, failure);",
    "    },",
    "  };",
    "}",
    "",
  );
}
