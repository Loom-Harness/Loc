# Handover: architecture trains (FIX1), 27 December 2026, 22:35Z

Train R is PR #8959, branch `claude/train-arch-r` @ 857f57fb33. CI is green; TR6 queues it.
FIX1 only comes back if the queue ejects it. Train S is yours.

## Train S: `claude/train-arch-s` @ 6f9a3f152e (no PR yet)
It contains all of R, and main up to bug train 10 (#8952). It compiles; it is NOT green yet.

| Member | Head in S | For the PR | Waits for |
|---|---|---|---|
| `claude/8866-rule-closure` (ARCHB4) | 98f37d5018 | Fixes #8866 | nothing. ARCHLEAD cleared 999ad92ad7; the later `+=` merge is ARCHB4's own |
| `claude/5809-create-body` (ARCHB9) | b49d3b8541 | Fixes #5809 | nothing (ARCHC cleared) |
| `claude/8825-column-names` (ARCHB10) | bad6e4ca8c | Part of #8825 | nothing (ARCHC cleared) |
| `claude/archc-context-labels` (ARCHC) | 315f65b62a | no issue; neutral text below | nothing (LEAK1 cleared). In S only, FIX3 leaves it out of V13 |
| `claude/8862-one-copy-per-row` (ARCHC) | bf5e43e0fd | Fixes #8862 | **a new head**: 48 failures, see below |
| `claude/8870-widened-read-order` (BUG15) | 9e75e84c82 (old) | Fixes #8870 #8926 #8927 | **merge the new head** (5152f733ed or later; the branch was at 3933311413) after BUG15 reports a clean full unit run |

After S's members are final: V13 (FIX3) lands before S. Merge main, then run both scripts of
TC4's #5826 over S's new models (commands are on #5826), and `node scripts/codemod-auth-block.mjs`.

## What is proven on S (head 1bd3b23ad9, before the last four commits)
- type checks; `test/system` 8,028 passed, 3 failed (fixed since); generator, adapters, kit,
  platform 10,773 passed; `test/ir`, cli, behavioral 16,382 passed, 48 failed; the rest 13,014
  passed, 1 failed.
- The 48: `test/ir/authz-emitted-census-*`, all from #8862. The unscoped-read check expects
  `this.#stored(` but the save now emits `new XRepository(readingAside(this.#work)).#stored(`, and
  the routes of `row-read-twice` map to no aggregate. ARCHC was asked for a fix at 21:53Z.
- The 1: `probe-census.not-probed/tenant-membership.txt`. Regenerate it with
  `LOOM_NOT_PROBED_UPDATE=1` on `test/conformance/probe-census.test.ts` when you merge BUG15's head.
- Not run on S: corpus, boots, UI cases, compile sweep, generated builds, the docker cases.

## Merge decisions already in S
- `kit/node/platform/gate.ts`, `assertPassed`: `if (again) return false;` comes first, then
  `noteStored(work)` and `takenOn`. Keep that order when BUG15's new head arrives.
- `by-id-cache.ts`: `randomUUID` is a `ref(...)`; a conditional import line fails
  `import-predicate-census`. BUG15's new head may bring the old line back.
- `n += v` and `n := n + v` share one snapshot id (ARCHB4's decision; stored ids can't change later).

## PR text for S
- #8866, #5809, #8870, #8926, #8927, #8862: ask each author, or take it from their branch's docs.
- context labels, exactly: "Field access is carried through stored results and across contexts".
- No "Upgrading" heading (no upgrade lines before the v1 cut). End with the Claude Code footer.
- #5809: the 12 booted cases that need docker and the frozen boots were not run by its author.
- #8866 changes frozen output by snapshot ids only. Leave the `run-frozen` label off: main's own
  Python, .NET and Dapper failures (#8950, #8442, #8448) would turn the PR red. Run those legs
  locally and compare with the base instead.

## How a train gets green
1. Merge one member at a time with `--no-ff`; `npx tsc -b` after each (the CLI refuses a stale build).
2. Frozen lock conflicts: take one side, mint with `LOOM_FROZEN_OUTPUT_UPDATE=1`, then check that the
   changed inputs are exactly the ones the member's own branch changes, none extra.
3. Full local round, one heavy thing at a time (15 GB; two at once get killed for memory):
   `node scripts/test-typecheck.mjs`; `npm run test:biome-gen`; vitest `--project unit` per folder,
   including `test/ir` and `test/conformance`; `--project corpus`; `LOOM_COMPILE_SWEEP=1` on
   `test/e2e/compile-sweep-{1..4}of4`; `npm run test:tsc`.
4. Boots in `test/behavioral` with a local Postgres: `run.mjs <cases>` and `run-mikroorm.mjs <cases>`
   for the changed fixtures, `run-ui.mjs`, and the standalone checks. **Run those too:** both CI
   reds of train R were standalone checks (`ops-jobs.mjs`, `route-match.mjs`), not corpus cases.
5. A missing import in generated code: `tsc -p <project> --noEmit`, look for TS2304. No `--types ""`,
   which makes tsc stop with an error and look clean. Always include a known-bad control.
6. One push per train, with all fixes in it. Collect every red of a CI run before pushing again.
   `LOOM_ALLOW_SYNC=1` when the push includes a merge of main. Check the remote head afterwards.
7. Then tell TR6. When it is on main, tell the coordinator, ARCHLEAD, FIX3 and the members.

## Standing rules
- Never weaken, skip or quarantine a test, or widen a waiver to get green. A stale allowance goes.
- No force-push, no empty commit, no edits to `.github/workflows` or `.claude/hooks`.
- The owner approved opening and queueing architecture and bug trains once local checks pass (25 and
  26 December), in FIX1's session. Confirm that this holds for yours.
- Messages: a landed train, a blocker, a decision or a finished handover only; three short sentences.
- Not in any train: #6568 `claude/bug15-queries`, held.
