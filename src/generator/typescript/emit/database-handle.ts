// What a platform store is opened on.  A deployable with several databases keeps the
// registry and the memberships in one of them, so a read or write outside any body names
// it; the app's own `db` is the first database, which need not be that one.

import { T } from "../ts-symbols.js";

/** The connection of `database`; undefined on a deployable with one. */
export const connectionOf = (database: string | undefined): string =>
  database === undefined ? "db" : `${T.databaseHandle}(${JSON.stringify(database)})`;

/** A read of `read`, over `db`, on `work`, or on the part of it that is on `database`: in
 *  its transaction where one is open there, since a second connection would wait for the
 *  pool. */
export const readingOnWork = (database: string | undefined, read: string): string =>
  `work${database === undefined ? "" : `.on(${JSON.stringify(database)})`}.run((db) => ${read})`;
