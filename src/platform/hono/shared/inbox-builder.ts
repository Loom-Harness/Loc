// The consumer inbox: the store that writes and prunes its claims
// (`platform/inbox.store.ts`), the one function that claims
// (`platform/claim-delivery.ts`), and the schedule that prunes
// (`platform/inbox-purge.ts`), started at boot wherever the deployable carries
// the inbox.
//
// A claim commits or rolls back with the effects it guards, so a consumer claims
// on the transaction it writes them in:
//
//   if (!(await claimDelivery(tx, "Billing/on/Tab.Charged", eventId))) return;
//
// `claimDelivery`, `sendOnce` and `countCall` have one shape: each makes its own
// system scope and hands its caller the answer, never the scope.

import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { inboxClaimSql, inboxPurgeSql } from "../../../ir/plan/index.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import {
  OUTBOX_PURGE_INTERVAL_SECONDS,
  OUTBOX_RETENTION_DEFAULT_DAYS,
  OUTBOX_RETENTION_ENV,
} from "../../../util/channels.js";
import { lines } from "../../../util/code-builder.js";

/** SQL inside a template literal: a backslash is written twice. */
export const inTsTemplate = (sql: string): string => sql.replaceAll("\\", "\\\\");

/** `platform/inbox.store.ts`: the claims are platform rows, of every tenant. */
export function renderInboxStore(
  usingMikro: boolean,
  tables: SystemTables,
  namesakes: boolean,
): string {
  const store = usingMikro
    ? {
        handle: TT.EntityManager,
        claim: `conn.execute(${JSON.stringify(inboxClaimSql("?", "?", true, tables, namesakes))}, [consumer, eventId])`,
        rows: "claimed",
        prune: `conn.execute(${JSON.stringify(inboxPurgeSql("?", tables))}, [cutoff])`,
      }
    : {
        handle: TT.NodePgDatabase,
        claim: `conn.execute(${T.sql}\`${inTsTemplate(inboxClaimSql("${consumer}", "${eventId}", true, tables, namesakes))}\`)`,
        rows: "claimed.rows",
        prune: `conn.execute(${T.sql}\`${inboxPurgeSql("${cutoff}", tables)}\`)`,
      };
  return lines(
    "// Auto-generated — the consumer inbox's claims.",
    "",
    `export function openInbox(db: ${TT.Db}, _within: ${TT.SystemScope}) {`,
    `  const conn = ${T.sqlOf}<${store.handle}>(db);`,
    "  return {",
    "    /** Claim one delivery for `consumer`, in the transaction its effects are written",
    "     *  in: false when it was applied before, here or on another replica.  A second",
    "     *  claim of one delivery waits for the first one's transaction to end. */",
    "    async claim(consumer: string, eventId: string): Promise<boolean> {",
    `      const claimed = await ${store.claim};`,
    `      return ${store.rows}.length > 0;`,
    "    },",
    "    /** Drop the claims received before `cutoff`. */",
    "    async prune(cutoff: Date): Promise<void> {",
    `      await ${store.prune};`,
    "    },",
    "  };",
    "}",
    "",
  );
}

/** `platform/claim-delivery.ts`. */
export function renderClaimDelivery(): string {
  return lines(
    "// Auto-generated — whether a delivered event is this consumer's to apply.",
    "",
    "/** Claim one delivery for `consumer`, in the transaction `tx` its effects are",
    " *  written in: false when it was applied before. */",
    `export function claimDelivery(tx: ${TT.Db}, consumer: string, eventId: string): Promise<boolean> {`,
    `  return ${T.openInbox}(tx, ${T.systemScope}("inbox claim")).claim(consumer, eventId);`,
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
