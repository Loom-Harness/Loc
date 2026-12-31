# Attacks on the unit of work

What else to try after a change to `work.ts`, `callers.ts` or the entries, and where it
is checked. A row without a check is run by hand.

| Attack | A wrong build shows | Checked by |
|---|---|---|
| More keyed requests at once than the pool has connections, over two databases | none of them answers | `keyed-isolation.mjs` (`pool`) |
| A block creates a row, then sends to a context in another database that names it | 422, the row "does not exist" | `keyed-isolation.mjs` (`block`) |
| The same inside `with currentTenant`, keyed | no answer | `keyed-isolation.mjs` (`with`) |
| A handler on a `serializable` data source, routed and then sent from a body whose transaction is open | another isolation level than the docs name | `keyed-isolation.mjs` (`alone`, `sent`) |
| A hand-written handler keeps `ctx.repositories.x` in a module variable; three more requests use it, with a pool of 3 | a request that never answers; rows of `pg_stat_activity` left `idle in transaction` | by hand |
| A hand-written handler calls a store without `await`, or from a timer after it returned | a row stored for the wrong caller, or the process ends | `test/kit/node-work.test.ts`; in an app by hand |
| A write apart (`Work.apart`) after its entry ended | the record is written | `test/kit/node-work.test.ts` |
| `with currentUser = X` around an event with a listener that runs `with currentUser = cause` | the cause is `X`'s caller for one kind of delivery and `X` for another | by hand |
