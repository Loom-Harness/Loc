// The handle a context's code runs on.  On a deployable that keeps state in
// several databases, every entry into a context's code takes the handle it was
// given through `onDatabase(<the context's database>, handle)`
// (`platform/databases.ts`), so it runs on its own database whatever handle
// the caller held; on a deployable with one database the handle is used as
// given and nothing is imported.

import { T } from "./ts-symbols.js";

/** `handle`, or `onDatabase("<database>", handle)` when the context keeps its
 *  state in `database` of a deployable with several. */
export function ownHandle(database: string | undefined, handle = "db"): string {
  return database === undefined
    ? handle
    : `${T.onDatabase}(${JSON.stringify(database)}, ${handle})`;
}
