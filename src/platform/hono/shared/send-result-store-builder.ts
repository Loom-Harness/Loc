// The stored results of the sends to another database, on a deployable that
// keeps `sendResult` (`keepsSendResults`): the store that prunes them
// (`platform/send-results.store.ts`) and the schedule that runs it
// (`platform/send-results-purge.ts`), started at boot on every database.
// Drizzle only: on MikroORM such a send is refused
// (`loom.datasource-several-databases-unsupported`).

import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { SEND_RESULT_RETENTION, sendResultPurgeSql } from "../../../ir/plan/effect-key.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { OUTBOX_PURGE_INTERVAL_SECONDS } from "../../../util/channels.js";
import { lines } from "../../../util/code-builder.js";

/** `platform/send-results.store.ts`: the results are platform rows. */
export function renderSendResultStore(tables: SystemTables): string {
  return lines(
    "// Auto-generated — what the sends to another database answered.",
    "",
    `export function openSendResults(db: ${TT.Db}, _within: ${TT.SystemScope}) {`,
    `  const conn = ${T.sqlOf}<${TT.NodePgDatabase}>(db);`,
    "  return {",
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
