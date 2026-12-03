// The row scope a body's by-id load (`let o = Repo.get(id)`) reads through.
//
// A body that may write loads a row through its aggregate's write-scope load,
// the load every op route uses: a row the caller may read but not write
// (`deny write on X`, a read-only row rule, a `when`-gated write level)
// answers not-found before anything changes.
//
// A query handler writes nothing, so its by-id load reads through the READ
// scope, exactly as the derived `GET /…/{id}` route does: a scaffolded
// `Get<Agg>ById` answers 200 for every row the caller may read, the row the
// caller just created included.  Loading a read through the write scope would
// answer 404 for a row the derived route serves.
//
// `test/system/load-scope-census.test.ts` keeps every Hono workflow-statement
// target taking its load scope from here.

import type { TransactionScope } from "./workflow-transaction.js";

/** The row scope a by-id load reads through. */
export type ByIdLoadScope = "read" | "write";

/** The scope a by-id load in a body of kind `body` reads through. */
export function byIdLoadScope(body: TransactionScope["kind"]): ByIdLoadScope {
  switch (body) {
    case "query-handler":
      return "read";
    case "workflow":
    case "reaction":
    case "command-handler":
      return "write";
    default: {
      const never: never = body;
      return never;
    }
  }
}
