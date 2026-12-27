// A store opened on a `work`, whose members each make one call to the database.
//
//   export function openTotals(work: Work<StoreCaller>) {
//     const on = <R>(call: (conn: Handle) => Promise<R>): Promise<R> =>
//       work.run(async (db) => call(sqlOf<Handle>(db)));
//     return {
//       all(): Promise<TotalsRow[]> {
//         return on(async (conn) => { … });
//       },
//     };
//   }

import { T } from "../../../generator/typescript/ts-symbols.js";

/** The opened store's `on`: one call to the database, on `database` in an app with
 *  several.  An `EntityManager` answers a row it has loaded before from memory: on a
 *  fork of its own a call reads what is stored, still in the caller's transaction. */
export function onLines(
  database: string | undefined,
  handle: string,
  usingMikro: boolean,
): string[] {
  const there = database === undefined ? "work" : `work.on(${JSON.stringify(database)})`;
  const conn = `${T.sqlOf}<${handle}>(db)${usingMikro ? ".fork({ keepTransactionContext: true })" : ""}`;
  return [
    `  const on = <R>(call: (conn: ${handle}) => Promise<R>): Promise<R> =>`,
    `    ${there}.run(async (db) => call(${conn}));`,
  ];
}

/** A rendered store whose members run on `conn`, each in a call of its own. */
export function eachOn(store: readonly string[]): string[] {
  const out: string[] = [];
  let member = false;
  for (const line of store.flatMap((l) => l.split("\n"))) {
    if (/^ {4}(?:async )?\w+\(.*\{$/.test(line)) {
      member = true;
      out.push(line.replace(/^ {4}async /, "    "), "      return on(async (conn) => {");
    } else if (member && line === "    },") {
      member = false;
      out.push("      });", line);
    } else out.push(member && line !== "" ? `  ${line}` : line);
  }
  return out;
}
