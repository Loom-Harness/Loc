// What a platform store is opened on.  A deployable with several databases keeps the
// registry and the memberships in one of them, so a read or write outside any body names
// it; the app's own `db` is the first database, which need not be that one.

import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { authModule, NODE_MODULES } from "../layout.js";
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

/** The two members of `PartnerRows` for partner rows on `database`. */
export const partnerRowsOn = (database: string | undefined, isPartner: string): string[] => {
  const read =
    database === undefined
      ? "work.run(read)"
      : `work.on(${JSON.stringify(database)}).run((own) => read(new ${T.OpenHandles}([[${JSON.stringify(database)}, own]])))`;
  return [
    `names: (asking, from, handle) => ${isPartner}(${readingBeside(database)}, ${ref(tsNamed(authModule("callers"), "callerOf"))}(asking), from)`,
    `reading: (work, read) => ${read}`,
  ];
};
