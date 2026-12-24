// The consumer inbox: the store that writes and prunes its claims
// (`platform/inbox.store.ts`) and the schedule that prunes
// (`platform/inbox-purge.ts`), started at boot wherever the deployable carries
// the inbox.
//
// A claim commits or rolls back with the effects it guards, so a consumer opens
// the store on the transaction it writes them in:
//
//   openInbox(tx, within).claim("Billing/on/Tab.Charged", event.eventId)

import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { inboxClaimSql, inboxPurgeSql } from "../../../ir/plan/index.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import {
  OUTBOX_PURGE_INTERVAL_SECONDS,
  OUTBOX_RETENTION_DEFAULT_DAYS,
  OUTBOX_RETENTION_ENV,
} from "../../../util/channels.js";
import { lines } from "../../../util/code-builder.js";

/** `platform/inbox.store.ts`: the claims are platform rows, of every tenant. */
export function renderInboxStore(usingMikro: boolean, tables: SystemTables): string {
  const store = usingMikro
    ? {
        handle: TT.EntityManager,
        claim: `conn.execute(${JSON.stringify(inboxClaimSql("?", "?", true, tables))}, [consumer, eventId])`,
        rows: "claimed",
        prune: `conn.execute(${JSON.stringify(inboxPurgeSql("?", tables))}, [cutoff])`,
      }
    : {
        handle: TT.NodePgDatabase,
        claim: `conn.execute(${T.sql}\`${inboxClaimSql("${consumer}", "${eventId}", true, tables)}\`)`,
        rows: "claimed.rows",
        prune: `conn.execute(${T.sql}\`${inboxPurgeSql("${cutoff}", tables)}\`)`,
      };
  const reaction = refType(tsNamed(NODE_MODULES.store, "ReactionScope"));
  return lines(
    "// Auto-generated — the consumer inbox's claims.",
    "",
    `export function openInbox(db: ${TT.Db}, _within: ${TT.SystemScope} | ${reaction}<unknown>) {`,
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
