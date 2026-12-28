# Handover: ARCHB9 (28 December)

## Branches

| Issue | Branch and head | State |
|---|---|---|
| #8961, #8964 | `claude/8961-ui-value-object` at 265d65a032 | done, all suites green, with FIX2 for a train |
| #8690 slice 2 | `claude/8690-changes` at 6c844e8250 | done, needs a review, then a train |
| #5809 | `claude/5809-create-body` at b49d3b8541 | done, cleared by review, with FIX1 |

No pull requests: reviewed heads go to the train sessions.

### #8961 and #8964
- Contains UI1's `claude/8937-state-now` at ad30023d03. That branch must land first or in the same train. UI1 runs the full suite on it and hands it to FIX2.
- Full suites, test typecheck and lint pass on exactly this head.
- FIX2 has the PR text.

### #8690 slice 2: a save writes only the rows that changed
- Stands on `claude/5179-part-writes` (fe5aeb624e, with train R) and `claude/web1-record-paged-read` (#8884, which orders parts by id on Drizzle). Both land first.
- Design: https://github.com/Loom-Harness/Loc/issues/8690#issuecomment-8128835831 (up to date).
- `kit/node/platform/changes.ts` compares; `src/generator/typescript/child-rows.ts` holds the tables, their order and the comparison for both adapters. The adapters only spell statements: `drizzleChildWrites` in `repository-save-builder.ts`, `mikroChildWrites` in `emit/mikroorm-relational.ts`.
- Proof: `node test/behavioral/part-batches.mjs` (real Postgres, both adapters): 24 checks. Four mutations: nothing changed, everything changed and no part order each fail it. The fourth (MikroORM's identity map) changed nothing, so that option was removed.
- On the merged code (6c844e8250):
  - generated apps compile: 455 of 455
  - Drizzle: no failure, all goldens match. MikroORM: 2,759 passed, 0 failed, 36 expected failures. Docker cases included on both.
  - Leak sweep: no undeclared finding. It exits 1 on five out-of-date `not-reached` lists, the same on plain main (#8988).
  - Full suites (test/system, test/ir, language group, test/generator), test typecheck and lint pass. A killed leak sweep leaves `test/behavioral/.leaks-*`, which fails `harness-schema-source.test.ts`: delete the folder.

## Next steps for #8690
1. Review of `claude/8690-changes`, then a train after #5179 and #8884.
2. #8682 (`contained_as`, planned by ARCHA2) is to be built on `child-rows.ts`. ARCHA2 asked for the head, but that session has ended: tell whoever continues #8682. It needs one list per part table over several clauses and owners, and owner columns that are not only `parentId`. Deletes already come before inserts.
3. A part with a `File` field is not in `part-batches.mjs` yet.
4. Slice 3 (one load per row per transaction, with #8870) starts after BUG15's shared transaction work and #8826 steps 1 to 3. The shape: https://github.com/Loom-Harness/Loc/issues/8824#issuecomment-8129225542. The owner wants all three slices in v1. ARCHLEAD's earlier target for slice 2 on main was 9 January.

## Smaller follow-ups
- **`for` in a `create` body:** after ARCHA2 pushes #3380. The arm exists there: `StmtIR` kind `for-each`, `LiveStmtLeaves.forEach`. Extend the #5809 fixtures, `createBodyEffect` (a loop may run zero times) and the docs row.
- One more follow-up went to the coordinator by message.

## Traps
- MikroORM's `upsertMany` skips rows the `em` manages only if `upsertManaged` is off. The generated config leaves it on.
- Postgres keeps an updated row's place while no indexed column changes, so a test of part order needs an index on the changed column. `part-batches.mjs` creates one.
- The CLI refuses to run while `src/` is newer than `out/`: run `npx tsc -b` after a mutation, and never edit `src/` while a suite runs in that tree. After a merge or branch switch also run `npm run langium:generate`.
- The push hook judges the branch checked out in the main folder. Push from there with a plain `git push`, about 10 minutes.
- In a linked worktree, `FETCH_HEAD` is that worktree's own. Name the remote branch instead.
- Docker is off at the start: `dockerd --registry-mirror=https://mirror.gcr.io` first, or 13 cases and `file-access` fail.
- MikroORM runs need `DATABASE_URL` and Postgres 16 on 5432. The Java and MikroORM legs share port 8125.
- A fixture with `auth: required` needs `auth { provider: keycloak  enforcement: opt }`.
