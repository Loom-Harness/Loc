# Whose answer is it: the ambient caller run

A request's caller travels on its `work` (`kit/node/platform/work.ts`). The request
frame (`platform/obs/als.ts`) still holds a principal as well. Code that takes the
caller from the frame is right only while the two agree.

`run-ambient-caller.mjs` makes them disagree. It generates each corpus case somebody
signs in to, puts a stranger into the frame at the moment the request's `work` is
handed to its route (`holdWork`), and runs the case as `run.mjs` does: its
`test e2e` blocks, the authorization ladder and the wire golden. The stranger is in no
tenant and has no role, so a reader of the frame refuses, stamps another id, or leaves a
value out.

```bash
npx tsc -b && cd test/behavioral
node run-ambient-caller.mjs                  # every case somebody signs in to
node run-ambient-caller.mjs mask-rule-params # by name
```

`ambient-readers.txt` names the cases that still answer differently. It may only
shrink. **The frame's principal can be removed when the list is empty.**

What the run cannot see:

- an app nobody signs in to (`not replaced`);
- the principal of a reaction, of a timer and of a `with` block: the generated runtime
  puts it into the frame itself, after the swap;
- a reader that needs only to know that somebody is signed in, and a log line;
- the MikroORM apps.

## Attacks on the unit of work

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
| A hand-written handler assigns `ctx.currentUser.operatingTenant` | the row lands in that tenant | by hand |
