// What a platform store is opened on.  A deployable with several databases keeps the
// registry and the memberships in one of them, so a read or write outside any body names
// it; the app's own `db` is the first database, which need not be that one.

import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { NODE_MODULES } from "../layout.js";
import { T } from "../ts-symbols.js";

/** The connection of `database`; undefined on a deployable with one. */
export const connectionOf = (database: string | undefined): string =>
  database === undefined ? "db" : `${T.databaseHandle}(${JSON.stringify(database)})`;

/** A read of `read`, over `db`, on `work`, or on the part of it that is on `database`: in
 *  its transaction where one is open there, since a second connection would wait for the
 *  pool. */
export const readingOnWork = (database: string | undefined, read: string): string =>
  `work${database === undefined ? "" : `.on(${JSON.stringify(database)})`}.run((db) => ${read})`;

/** `work`, for statements that touch the rows of every tenant: an `ignoring tenantOwned`
 *  read, and a question about a row whoever it belongs to.  Without row-level security
 *  (`rowsSecured`) the database holds nothing back, and it is `work` itself. */
export const acrossTenants = (rowsSecured: boolean | undefined, work: string): string =>
  rowsSecured ? `${work}.across()` : work;

/** A use of a store where no `work` is at hand, for `caller` (the text of one).  `use` gets
 *  the store's first two arguments.  Under row-level security it runs in a transaction of
 *  its own, as that caller (`callAs`, kit/node/platform/work.ts). */
export function onConnection(
  rowsSecured: boolean | undefined,
  database: string | undefined,
  caller: string,
  use: (opened: string) => string,
): string {
  const db = connectionOf(database);
  return rowsSecured
    ? `${ref(tsNamed(NODE_MODULES.work, "callAs"))}(${db}, ${caller}, (db, caller) => ${use("db, caller")})`
    : use(`${db}, ${caller}`);
}

/** `onConnection` for the system: a store of platform rows. */
export const onPlatformRows = (
  rowsSecured: boolean | undefined,
  database: string | undefined,
  why: string,
  use: (opened: string) => string,
): string => onConnection(rowsSecured, database, `${T.systemScope}(${JSON.stringify(why)})`, use);
