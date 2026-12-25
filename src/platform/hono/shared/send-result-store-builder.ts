// The store of what sends to another database answered —
// `platform/send-results.store.ts`, on a deployable that keeps `sendResult`
// (`keepsSendResults`); `platform/send-once.ts`, the one function that writes one; and
// `platform/send-results-purge.ts`, the schedule that prunes them, started at boot on
// every database.
//
//   sendOnce(databaseHandle("ledger"), key, (tx) => dispatchOpenBill(tx, …))
//
// Such a send is one transaction in the target's database.  It claims its effect
// key there first, so a re-run of the sender's body answers the stored result and
// runs nothing.  A row is found by its key alone, which names the handler and the
// caller it belongs to (`effectKeyBase`).  Sends run in workflow bodies, which may not
// make a system caller (`restricted-imports.ts`): `sendOnce` makes its own and
// hands the body the transaction only.
// `sendOnce`, `claimDelivery` and `countCall` have one shape: each makes its own system
// scope and hands its caller the answer, never the scope.
// Drizzle only: on MikroORM such a send is refused
// (`loom.datasource-several-databases-unsupported`).

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { SEND_RESULT_RETENTION, sendResultPurgeSql } from "../../../ir/plan/effect-key.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { OUTBOX_PURGE_INTERVAL_SECONDS } from "../../../util/channels.js";
import { lines } from "../../../util/code-builder.js";

/** `platform/send-results.store.ts`. */
export function renderSendResultStore(tables: SystemTables): string {
  const t = tables.ref("sendResult");
  return lines(
    "// Auto-generated — what the sends to another database answered.",
    "",
    `export function openSendResults(db: ${TT.Db}, _within: ${TT.SystemScope}) {`,
    `  const conn = ${T.sqlOf}<${TT.NodePgDatabase}>(db);`,
    "  return {",
    "    /** Run `send` once under its effect key, in one transaction of this database",
    "     *  that also stores its result.  A key already there answers the stored result",
    "     *  and runs nothing (`ran: false`); a send that throws stores nothing. */",
    `    async once<R>(key: string, send: (tx: ${TT.Db}) => Promise<R>): Promise<{ ran: boolean; result: R }> {`,
    "      return conn.transaction(async (tx) => {",
    `        const claimed = await tx.execute(${T.sql}\`insert into ${t} (key) values (\${key}) on conflict do nothing returning key\`);`,
    "        if (claimed.rows.length === 0) {",
    `          const stored = await tx.execute(${T.sql}\`select result from ${t} where key = \${key}\`);`,
    "          return { ran: false, result: (stored.rows[0]?.result ?? undefined) as R };",
    "        }",
    "        const result = await send(tx);",
    `        await tx.execute(${T.sql}\`update ${t} set result = \${JSON.stringify(result ?? null)}::jsonb where key = \${key}\`);`,
    "        return { ran: true, result };",
    "      });",
    "    },",
    "    /** Drop the results stored before `message` under a message's id, and before",
    "     *  `other` under anything else. */",
    "    async prune(message: Date, other: Date): Promise<void> {",
    `      await conn.execute(${T.sql}\`${sendResultPurgeSql("${message}::timestamptz", "${other}::timestamptz", tables)}\`);`,
    "    },",
    "  };",
    "}",
    "",
  );
}

/** `platform/send-once.ts`. */
export function renderSendOnce(): string {
  const open = ref(tsNamed(NODE_MODULES.sendResultStore, "openSendResults"));
  return lines(
    "// Auto-generated — a send to another database, run once.",
    "",
    "/** Run `send` once under its effect key, in one transaction of `db`, or answer",
    " *  what the run under that key stored (`ran: false`). */",
    `export function sendOnce<R>(db: ${TT.Db}, key: string, send: (tx: ${TT.Db}) => Promise<R>): Promise<{ ran: boolean; result: R }> {`,
    `  return ${open}(db, ${T.systemScope}("send results")).once(key, send);`,
    "}",
    "",
  );
}

/** `platform/send-results-purge.ts` (`SEND_RESULT_RETENTION`). */
export function renderSendResultPurge(): string {
  const { message, otherwiseHours } = SEND_RESULT_RETENTION;
  return lines(
    "// Auto-generated.",
    "",
    `export function startSendResultPurge(db: ${TT.Db}): () => void {`,
    `  const results = ${T.openSendResults}(db, ${T.systemScope}("send result purge"));`,
    `  // As long as a repeated request key is answered.`,
    `  const otherMs = ${otherwiseHours} * 3_600_000;`,
    `  // As long as the outbox keeps the message, and never less.`,
    `  const days = Number(process.env.${message.env});`,
    `  const messageMs = Math.max((Number.isFinite(days) && days > 0 ? days : ${message.defaultDays}) * 86_400_000, otherMs);`,
    "  const purge = (): void => {",
    "    const now = Date.now();",
    "    results.prune(new Date(now - messageMs), new Date(now - otherMs)).catch((err: unknown) => {",
    `      ${T.baseLogger}.warn({ event: "outbox_relay_error", error: err instanceof Error ? err.message : String(err) });`,
    "    });",
    "  };",
    "  // A start prunes at once, so a restart never waits a whole interval.",
    "  purge();",
    `  const timer = setInterval(purge, ${OUTBOX_PURGE_INTERVAL_SECONDS * 1000});`,
    "  timer.unref();",
    "  return () => clearInterval(timer);",
    "}",
    "",
  );
}
