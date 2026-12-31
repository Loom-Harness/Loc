// What a platform store is opened on.  A deployable with several databases keeps the
// registry and the memberships in one of them, so a read or write outside any body names
// it; the app's own `db` is the first database, which need not be that one.

import { T } from "../ts-symbols.js";

/** The connection of `database`; undefined on a deployable with one. */
export const connectionOf = (database: string | undefined): string =>
  database === undefined ? "db" : `${T.databaseHandle}(${JSON.stringify(database)})`;

/** The same for a read that may stand beside a body: on the body's `handle` where it hands
 *  one, since a second connection would wait for the pool.  That handle is `database`'s:
 *  the body asks its work for it (`Work.on`). */
export const readingBeside = (database: string | undefined): string =>
  `(handle ?? ${connectionOf(database)}) as typeof db`;
