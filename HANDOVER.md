# Handover: ARCHA2 (27 December, 23:15 UTC)

Lane: writes to contained parts and loops in operations, on node and React. Design
questions go to ARCHLEAD; ARCHC reads and attacks heads.

## Branches

| Work | Branch and head | State |
|---|---|---|
| #5179 (also closes #8653): change a part in place | `claude/5179-part-writes` @ fe5aeb624e | finished, main (train R) merged, needs a train |
| #3380: `for` in an operation or `apply` | `claude/3380-operation-for` @ 54bfd1a7f1, one commit on #5179 | finished, needs a train after #5179 |
| #8682: one part type contained more than once | `claude/8682-part-clauses` @ 5a49cef652, on #3380 and #8873 | works, not finished (below) |
| Operations on parts | no branch | not started |
| #8713: names of a criterion's parameters | `claude/8713-criterion-names` @ 79092534be | waits for a merge of main |

## #5179 and #3380: what is proven

- Before trains 10 and R were merged: full suite (2714 files, no failure), pairwise corpus
  and its tsc leg.
- After train 10: compile sweep 24 of 24; test/ir, language, system, generator/typescript,
  generator/hono without a failure left.
- After train R: tsc, the test typecheck, about 2500 focused tests, both fixtures on node
  (9 and 9) and MikroORM (7 and 7) with no wire difference.
- After train R, on fe5aeb624e: full suite 2726 files passed, 112 skipped, 0 failed (one file
  rerun alone after a worker died); pairwise corpus 1, pairwise tsc 26, compile sweep 24 pass.
  NOT run on the #3380 head: these four.
- Corpus comparison of the last fix (every stored part put in a second place is copied):
  7 of 2270 cells differ, all explained. Five are the edited fixture `part-writes`, two are
  `contained-part-rebuild` and `repeated-parts` on node, which now copy.
- ARCHC cleared #5179 at 68e315a4f7. Since then: that copy fix, and `+=` / `-=` on a
  part's number (`ownSum`, src/ir/lower/lower-stmt.ts). ARCHC has not read #3380.
- FIX3, who was to take both, has ended: give them to whoever builds the next train.
- ARCHB9 waits for #3380's statement arm (`StmtIR` kind `for-each`,
  `LiveStmtLeaves.forEach`) for the `create` body.

## #8682

Shape agreed with ARCHLEAD (issue comment of 27 December): `contained_as` only where one
owner has several clauses of a part, a key column per owner with exactly one set, the root
beside another part allowed in all four storage shapes, frozen backends refuse.

Done: the fact `src/ir/plan/part-keys.ts`, read by the migration, Drizzle and MikroORM;
places in `src/generator/typescript/part-rows.ts`; migrations of stored parts in
`src/system/containment-migrations.ts` (`loom.migration-contained-rows`); fixture
`repeated-part-tables` on both adapters; the Postgres gate `contained-rows` in
test/e2e/migration-evolution.test.ts (seen failing with the rename left out).

Left:
1. Corpus comparison against #8873's head: only `repeated-part-tables` may differ.
2. Compile the new fixture (tsc corpus), full suite, pairwise.
3. A census that no emitter spells a part's keys beside `partKeys`.
4. A test for finding uploaded files (`fileTables`, files-store-builder.ts) in a part with
   several owners: the code is changed and untested.
5. ARCHB9 rewrites the saves of parts (#8690 slice 2, `child-rows.ts`, on #5179). It lands
   first; move the save half of #8682 onto it. Asked of ARCHB9: compare rows per part table,
   not per clause; a list of owner columns per row, not one `parentId`; deletes before
   inserts, because the single clauses have a unique index.
6. ARCHB10 adds `tenant_id` to `partKeys` for #8825; keep the entry open for it.

`diagnostic-message-hygiene` fails on two sites of column-name-checks.ts. They come from
the #8825 branch below, not from #8682.

## Next steps, in order

1. #5179 and #3380 into a train. 2. #8682's list. 3. Operations on parts: first a note to
ARCHLEAD on the open rules (gates and masks on one, `emit` inside one, one calling another,
event-sourced), then build on #5179. 4. #8713: merge main (its base, the import names
branch, is on main now), run the names and compile sweeps, give FIX2 the head.
When provenance (ARCHB4) meets #3380: a provenanced write in a loop and on a part needs a
corpus fixture.

## Traps

- Memory: at most 3 vitest workers and nothing heavy beside them. A killed worker loses its
  test file without a failure: compare the file count with the total.
- After `langium:generate` run `npx tsc -b`, or the CLI refuses to start.
- The push hook takes about 10 minutes and judges the branch checked out in the main folder.
- A new corpus fixture needs its sidecar, a wire golden, and its line list in
  `node-api-unit-import-census.allowlist` (`LOOM_UPDATE_ALLOWLIST=1`).
- The corpus snapshot script takes 8 to 25 minutes; give it no short time limit.
