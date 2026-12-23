// The consumer inbox's own maintenance: the store that prunes its claims
// (`platform/inbox.store.ts`) and the schedule that runs it
// (`platform/inbox-purge.ts`), started at boot wherever the deployable carries
// the inbox.  A claim is written beside the rows it guards, in their
// transaction, so the claims themselves are the consumers' statements.

import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { inboxPurgeSql } from "../../../ir/plan/index.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import {
  OUTBOX_PURGE_INTERVAL_SECONDS,
  OUTBOX_RETENTION_DEFAULT_DAYS,
  OUTBOX_RETENTION_ENV,
} from "../../../util/channels.js";
import { lines } from "../../../util/code-builder.js";

/** `platform/inbox.store.ts`: the claims are platform rows, of every tenant. */
export function renderInboxStore(usingMikro: boolean, tables: SystemTables): string {
  const [handle, prune] = usingMikro
    ? [
        TT.EntityManager,
        `conn.fork().getConnection().execute(${JSON.stringify(inboxPurgeSql("?", tables))}, [cutoff])`,
      ]
    : [TT.NodePgDatabase, `conn.execute(${T.sql}\`${inboxPurgeSql("${cutoff}", tables)}\`)`];
  return lines(
    "// Auto-generated — the consumer inbox's claims.",
    "",
    `export function openInbox(db: ${TT.Db}, _within: ${TT.SystemScope}) {`,
    `  const conn = ${T.sqlOf}<${handle}>(db);`,
    "  return {",
    "    /** Drop the claims received before `cutoff`. */",
    "    async prune(cutoff: Date): Promise<void> {",
    `      await ${prune};`,
    "    },",
    "  };",
    "}",
    "",
  );
}

/** `platform/inbox-purge.ts`: a claim is kept as long as the outbox keeps the
 *  message it answers. */
export function renderInboxPurge(): string {
  return lines(
    "// Auto-generated.",
    "",
    `export function startInboxPurge(db: ${TT.Db}): () => void {`,
    `  const inbox = ${T.openInbox}(db, ${T.systemScope}("inbox purge"));`,
    `  const days = Number(process.env.${OUTBOX_RETENTION_ENV});`,
    `  const retentionMs = (Number.isFinite(days) && days > 0 ? days : ${OUTBOX_RETENTION_DEFAULT_DAYS}) * 86_400_000;`,
    "  const purge = (): void => {",
    "    inbox.prune(new Date(Date.now() - retentionMs)).catch((err: unknown) => {",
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
