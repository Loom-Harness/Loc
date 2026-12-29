# Handover: #8826, one database transaction per request on node (landing 2 of #8824)

Branch `claude/8826-request-transaction`, head `62b695108`, merged with `main` at `62e2a2f67`
(trains S and U are in it).  No PR: a review comes first, then a train.

## State (all on `62b695108` unless it says otherwise)
- **Drizzle corpus** (PGlite, so always one connection): 4,590 passed, 0 failed, 456 goldens, 0 divergences.
- **MikroORM corpus**, pool of one and default pool, the same: 2,899 passed, 0 failed, 37 recorded expected
  failures, 410 goldens, 0 divergences.
- `request-transaction` and `part-batches` ran with both MikroORM runs, `keyed-isolation` and
  `late-store-calls` beside them on both pools: all pass.
- **Both leak sweeps**: exit 0, no undeclared finding.
- **Unit tests**: `test/generator/typescript`, `test/kit`, `test/platform`, `error-code-parity` and
  `outbox-write-atomicity`: 2,687 pass.  Typecheck and `biome ci` clean.
- **Only on the head before train U** (`05e3763a6`): the full unit suite (61,934 pass) and the compile sweep
  (24 of 24).  Neither was run again after the merge.

## Train U's saves in the request's transaction
Nothing had to change.  On both adapters the root's UPDATE or DELETE, with the tenant in it, runs first and in
the request's transaction; when it matches no row, `LostRow` (409) stops the save before any child row is
written.  Child tables have no tenant column: their ids are read under that locked root or made by the server.
`test/behavioral/request-transaction.mjs` now has 24 checks, 12 per adapter, with removed, changed and new
child rows, reference lists and value lists.  With `LostRow` taken out, 18 of the 24 fail.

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
**No simple fix, kept as it is:** opening the transaction on the connection with one fork won 11% on reads by
id, but needs MikroORM internals.  Possible later: no transaction for a GET that sends exactly one statement;
the emitter would have to decide that per route.  Count and rows of a list need the snapshot.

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
