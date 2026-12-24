// The store of what sends to another database answered —
// `platform/send-results.store.ts`, on a deployable that keeps `sendResult`
// (`keepsSendResults`).
//
//   openSendResults(databaseHandle("ledger")).once(key, (tx) => dispatchOpenBill(tx, …))
//
// Such a send is one transaction in the target's database.  It claims its effect
// key there first, so a re-run of the sender's body answers the stored result and
// runs nothing.  The rows belong to no tenant and are found by their key alone.
// Drizzle only: on MikroORM such a send is refused
// (`loom.datasource-several-databases-unsupported`).

import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { lines } from "../../../util/code-builder.js";

/** `platform/send-results.store.ts`. */
export function renderSendResultStore(tables: SystemTables): string {
  const t = tables.ref("sendResult");
  return lines(
    "// Auto-generated — what the sends to another database answered.",
    "",
    `export function openSendResults(db: ${TT.Db}) {`,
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
    "  };",
    "}",
    "",
  );
}
