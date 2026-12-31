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

/** The same for a read that may stand beside a body: on the body's `handle` where that is
 *  open on `database`, since a second connection would wait for the pool. */
export const readingBeside = (database: string | undefined): string =>
  database === undefined
    ? "(handle ?? db) as typeof db"
    : `${ref(tsNamed(NODE_MODULES.databases, "readingOn"))}(${JSON.stringify(database)}, handle)`;
