# Handover: #8826, one database transaction per request on node (landing 2 of #8824)

Branch `claude/8826-request-transaction`, head `7c6295b58`, merged with `main` at `557d9128e`
(train S is in it).  No PR: a review comes first, then a train.

## State of the six points
1. **Merge**: done, with S and with `main` after the workflow split (#9005).
2. **Corpora** (on `05e3763a6`; the one commit after it only touches the sweeps' lists):
   - Drizzle (PGlite, so always one connection): 4,516 passed, 0 failed, 453 goldens, 0 divergences.
   - MikroORM, pool of one: 2,832 passed, 0 failed, 37 recorded expected failures, 407 goldens, 0 divergences.
   - MikroORM, default pool: the same numbers.
   - `keyed-isolation` and `late-store-calls`: pass on both pools.
3. **A save whose row left its tenant**: 409 and nothing written, for a row, an embedded, a document and a
   versioned aggregate, change and delete, both adapters (`test/behavioral/request-transaction.mjs`, 18
   checks; all 18 fail without the fix).
4. **List and total agree while others insert**: in the same script.  Load numbers below.
5. **`Work` for #8690**: below.
6. **Unit suite**: 61,934 tests pass in 8 shards on `05e3763a6`.  Two shards needed a second run, because another
   job of mine ran beside them: `openapi-reference` timed out (passes alone, on the head) and a worker ran
   out of memory (that shard passes whole when run alone).

Both leak sweeps have no undeclared finding.  They exited 1 only on stale lists; the lists are refreshed and
their three fixtures exit 0, but the whole sweeps were not run again.  Compile sweep: 24 of 24.

## Load run

16 clients, two rounds, requests per second.  Before = train S and `main` then; after = `9784cf797`.
A small run on a shared 4-core machine: read it as a direction, not as a measurement.

| | before | after |
|---|---|---|
| Drizzle, read by id | 1232 / 1723 | 1471 / 1443 |
| Drizzle, list | 1170 / 1442 | 1150 / 1055 |
| Drizzle, change | 768 / 973 | 1066 / 990 |
| MikroORM, read by id | 1459 / 1611 | 1058 / 884 |
| MikroORM, list | 1063 / 919 | 708 / 702 |
| MikroORM, change | 752 / 625 | 768 / 748 |

No wrong answers.  Reads on MikroORM lose about a third: each GET now opens a read-only snapshot
transaction.  Changes are level or faster.  Whether that price is right is a question for the review.

## Does the branch hold parts that only served row-level security?

No, and nothing was taken out.  There is no role, no second pool, no `set_config` and no policy code.  Two
things look like it and are not: the tenant in the root's UPDATE and DELETE is settled point 5 and holds for
every app; `em.fork({ keepTransactionContext: true })` in the org, membership and partner reads keeps a check
on the request's own connection, which a pool of one needs.

## What `Work` offers #8690 (slice 3)
- `keep(work, table, id, row)` and `kept(work, table, id)` in `kit/node/platform/work.ts`, for stores only.
  A savepoint reads through to its parent; on release its rows go up, on rollback they go.  Outside a
  transaction nothing is kept.  `undefined` forgets a row.
- No `wrote`: `hasStored` / `noteStored` (#8870) is that fact.  It also counts a savepoint that was rolled back.
- `mayWrite(work)`: whether the transaction may write.  A read may lock rows only then.

## Found and fixed on the way
- MikroORM's role and partner checks asked for a second connection, and hung with a pool of one.
- A GET that reads dead letters took a row lock in its read-only transaction and answered 500.

## Choices the review should look at
- A row without a version whose UPDATE matches nothing answers 409 `problem.concurrent-write`.
- Saving a tenant row another request deleted answers 409, it was 404.  The second of two simultaneous
  deletes answers 409, it was 204.

## Left
- ARCHC's review, then LEAK1's attack, then a train.
- #8996: with a pool of one a generated app never boots, because the boot lock holds a connection while the
  boot uses another.  It is on `main` too.  The runner drops the lock for that mode (`docs/tools.md`).
- #8988 (stale not-reached lists): `change-audited`, `principal-copy` and `row-read-twice` are right on this
  branch; the others it names are not reported any more.
- #8529: the reserved-name proof is broken on `main`; `LostRow` was proved by hand on both adapters.

## Traps
- `bin/cli.js` refuses to run when `src/` is newer than the build: `npx tsc -b` first.
- Run long jobs detached and in shards: background commands have a time limit, and `npm test` needs over
  two hours on 4 cores.
- A killed MikroORM run leaves apps that hold locks and ports, so the next run seems to hang.  Stop them first.
- A killed leak sweep leaves `test/behavioral/.leaks-*`: delete it.
- One connection: `LOOM_BH_MIKRO_POOL=1 node run-mikroorm.mjs` in `test/behavioral`.
