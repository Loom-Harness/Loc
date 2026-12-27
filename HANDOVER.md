# Handover of BUG15 (27 December 2026, 23:20Z)

Not for `main`. Every head below is pushed. Nothing of mine is on `main` yet except lane D of #8825.

## Branches

| Branch | Head | Fixes | State |
|---|---|---|---|
| `claude/bug15-db-connections` | `2b2d8b76c1` | #8914, #8915 | with FIX2 (train 11); merges cleanly |
| `claude/bug15-broker` | `5af66fcfaf` | #8928, #8930, #8940 | with FIX2; also contained in the next one |
| `claude/8948-unrouted-event` | `564229e93d` | #8948 | ready; contains the broker branch |
| `claude/8954-two-brokers` | `85b6fe7a79` | #8954, #8955 | contains #8948; affected run clean (9,967 passed), no review yet |
| `claude/bug15-cache` | `ac1b11a5bd` | #8926, #8927 | ready; the 8870 branch has the same content |
| `claude/8870-widened-read-order` | `3933311413` | #8870 | ready; contains the cache branch: take this one alone. FIX1's session has ended, so it needs a train |
| `claude/8919-delivery-retries` | `bb5378ec0e` | #8919 | lands after #8825; ARCHB10's bridge and EVT2's #8300 travel with it |
| `claude/8826-request-transaction` | `bf0b11822e` | #8826 | landing 2 of #8824, unfinished, no review |

Conflicts with `main` at `ebccb4adb3`:
- 8870 and cache: generated lists only. Regenerate `test/system/frozen-output/shard-{0,2,3}.lock.json`
  (`LOOM_FROZEN_OUTPUT_UPDATE=1`) and `test/conformance/probe-census.not-probed/tenant-membership.txt`
  (`LOOM_NOT_PROBED_UPDATE=1`, `test/conformance/probe-census.test.ts`).
- 8948 and 8954: one import line of `src/platform/hono/shared/emit.ts`; keep both sides.
- 8919: `emit.ts`, `workflow/outbox.ts`, `history-store.ts` and three others.
- 8826: the repository builders of both adapters and `marked-rows.ts`.

## What is proven

- **Full unit run** on `385be40738` + 8870 + 8948 + connections: 59,715 passed, 8 failed. Four were
  timeouts under load and pass alone. Four were ours and are fixed in the heads above; I reran those
  tests on the fixed branches, not the full suite. Four files were lost to killed workers. The log
  names none: one I identified, and it passes. I also reran 15 of the longest suites (16 files,
  11,353 tests, clean), but cannot say that the other three are among them. CI has to settle it.
- **8870 / cache**: 60 booted cases before the last commit, which only adds checklist entries.
- **8948**: 20 of 20 checks on a real RabbitMQ, before the last commit, which renames one field.
- **8954**: the same RabbitMQ checks, 17 relay checks, and tests that fail on the old code.
- **8826**, Drizzle only: the corpus passes at `5d6d3fdc89` up to the step `listener-only`, which
  found a missing file. That is fixed, and that step, the ones after it and `ports` pass at the head.
  `test/generator/typescript`, `test/platform` and `test/kit` pass. MikroORM has not been run.
- **TC4's rehearsal** (`472b627daa`): MikroORM corpus 2,698 passed, 0 failed. Both leak sweeps exit 1
  because six "not reached" lists are out of date (`LOOM_NOT_REACHED_UPDATE=1`).

## #8824: what is decided

- Design note: https://github.com/Loom-Harness/Loc/issues/8824#issuecomment-8129225542
- ARCHC's review: comment 8129563648. My answer with the ten settled points: comment 8129576256.
- The owner decided (20:08Z): row-level security is **opt-in** per context, `rowSecurity: on` on the
  state resource, default off, no warning. The generated filters stay the guarantee.
- The rule as built: `docs/decisions/D-REQUEST-TX.md` and `docs/workflow.md` on the 8826 branch.

## #8826 (landing 2): what is left

1. Merge `main`, after 8870 and `claude/8862-one-copy-per-row` (both are inside the branch).
2. MikroORM corpus; then both adapters with a pool of one connection (point 7).
3. A booted test that a save whose row has left its tenant is refused. Only a kit test exists. A
   versioned row answers 409, but an unversioned one answers "not found", and point 5 says 409.
4. A runner step: a list's total and rows agree while another request inserts. Then a load run.
5. `kept` and `wrote` on `Unit` for #8690: not built. ARCHB9 waits for the shape of `Work`.
6. The whole unit suite; only the suites named above ran. The reserved-name lists may need entries.
7. ARCHC's review, then LEAK1's attack. I gave 30 December for the review.

## #8827 (landing 3): not started

Two days after #8825's re-mint (I gave about 12 January). `rowSecurity: on`, `PLATFORM_DATABASE_URL`,
the start-up check, the relay by lease instead of `SET LOCAL ROLE`, a census that every `ON CONFLICT`
key on a tenant table holds the tenant, and the measured cost of non-leakproof operators in the docs.

## Traps

- `bin/cli.js` refuses a stale build, so editing `src/` during a behavioural run breaks that run.
  Run from a second worktree at a commit.
- 15 GB of memory: one heavy run at a time. Killed workers lose test files without naming them.
- A new worktree needs `node_modules` linked, also in `test/behavioral`, before any `npx`.
- `Work.join` has no savepoint. Code that catches a body's failure needs `Work.transaction`, or the
  request answers 500. `test/system/node-transaction-census.test.ts` holds this.
- On MikroORM `em.fork()` leaves the open transaction; use `fork({ keepTransactionContext: true })`.
- #8919: once ARCHB10's bridge is on `main`, test a reaction's write against the cache.
