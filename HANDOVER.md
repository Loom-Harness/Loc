# Handover: #8826, one database transaction per request on node (landing 2 of #8824)

Branch `claude/8826-request-transaction`, head `c64a9d8b3`, merged with `main` at `443142602` (train 13).
No PR: the reviewer looks once more, then a train.

## State (each result names the head it ran on)
The heads: `396229cd7` the changes after the review, `08f13e14e` a refused record answers 500 and the harness fix,
`ae5d1f4b3` the app's own 500 carries `params.requestId`, `c64a9d8b3` two test files only.
- **Drizzle corpus** (PGlite, one connection), parts 0 and 1 on `396229cd7`, part 2 on `08f13e14e`: 4,610 passed,
  0 failed, 457 goldens.  One golden differed (`read-audit`); it matches on `ae5d1f4b3`.
- **MikroORM corpus**, default pool on `396229cd7`: 2,917 passed, 0 failed, 37 recorded expected failures,
  411 goldens, 0 divergences.  Pool of one: the same counts (part 1 on `08f13e14e`).
- `request-transaction` (46 checks), `keyed-isolation`, `late-store-calls`: pass on both pools.
- **Both leak sweeps**: exit 0 (MikroORM on `396229cd7`, Drizzle on `08f13e14e`).  **Compile sweep**: 24 of 24
  on `396229cd7`.
- **Full unit suite** on `ae5d1f4b3`: 62,544 passed, 2 failed; both pass on `c64a9d8b3` (41 of 41 in their files).
- The whole corpora did not run again after `ae5d1f4b3`; `read-audit` and `extern-caller` did, 0 divergences.

## What changed after the review
- The file routes and hand-written queries declare `callsOutside` and open no request transaction.
  `test/system/node-outside-call-census.test.ts` asks that of every route that reads or is mounted by hand.
  A command keeps its transaction (D-REQUEST-TX).
- The record of an audited read is stored when the read transaction has ended; if that fails, the answer is 500.
- A database error that a hatch catches, and a returned 5xx, undo the request as a throw does.
- A connection that ends inside a MikroORM transaction goes back to the pool.

## Train U's saves in the request's transaction
Nothing had to change.  On both adapters the root's UPDATE or DELETE, with the tenant in it, runs first and in
the request's transaction; when it matches no row, `LostRow` (409) stops the save before any child row is
written.  Child tables have no tenant column: their ids are read under that locked root or made by the server.
`test/behavioral/request-transaction.mjs` covers this with changed child rows and lists.

## Load run
16 clients, mean of three alternating rounds, requests per second, `main` `62e2a2f67` against `62b695108`.
A shared 4-core machine: read it as a direction.  No wrong answers.

| | Drizzle | statements | MikroORM | statements |
|---|---|---|---|---|
| read by id | 1912 → 1757 (-8%) | 3 → 3 | 1651 → 1062 (-36%) | 1 → 3 |
| list | 1710 → 1291 (-25%) | 2 → 4 | 1092 → 785 (-28%) | 2 → 4 |
| change | 1021 → 1189 (+16%) | | 686 → 808 (+18%) | |

**Cause:** BEGIN and COMMIT around a read that had none; Drizzle's read by id already had them.  MikroORM adds
its own transaction wrapping.  The price is about 0.34 ms per read by id.
No simple fix.  No transaction for a GET of exactly one statement is possible later; the coordinator files it.

## Does the branch hold parts that only served row-level security?
No.  The tenant in the root's UPDATE and DELETE is settled point 5 and holds for every app;
`em.fork({ keepTransactionContext: true })` keeps a check on the request's own connection.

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
- The reviewer's last look, then a train.
- #8996: with a pool of one a generated app never boots, because the boot lock holds a connection while the
  boot uses another.  It is on `main` too.  The runner drops the lock for that mode (`docs/tools.md`).
- #8529: the reserved-name proof is broken on `main`; `LostRow` and `UndoneWork` were proved by hand.

## Traps
- `bin/cli.js` refuses to run when `src/` is newer than the build: `npx tsc -b` first.
- Run long jobs detached and in shards: background commands have a time limit, and `npm test` needs over
  two hours on 4 cores.
- A killed MikroORM run leaves apps that hold locks and ports, so the next run seems to hang.  Stop them first.
- A killed leak sweep leaves `test/behavioral/.leaks-*`: delete it.
- One connection: `LOOM_BH_MIKRO_POOL=1 node run-mikroorm.mjs` in `test/behavioral`.
- In a behavioral script never use a synchronous child process: it stops the other adapter's requests.
