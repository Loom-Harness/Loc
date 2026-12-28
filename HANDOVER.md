# Handover: FIX2 (bug trains), 27 Dec

FIX2 combined finished bug-fix branches into trains that are green locally before the PR opens. Trains 1 to 10 are on `main` (train 10: #8952). Train 11 is the last one of this session; train 12 is for a fresh session.

## Train 11

- **PR #8987**, branch `claude/fix2-train-11b`, head a86b0e1a7d (second push), label `run-e2e`, opened 28 Dec 02:55Z on `main` ebccb4adb3 (with #8959). 53 fixes.
- Round 1 had two causes, both fixed in the second push: unused imports in a generated `projections.ts` (`npm run test:biome-gen`), and two playground sign-in specs. Round 2 is running.
- Next: wait for the whole CI round, fix its reds in one push, then turn on auto-merge (`ccr/auto_merge` with squash; the queue's own method is a merge commit). One train in the queue at a time.
- #8811 stays open after the merge if a commit message closes it: check, and reopen it.

- `claude/fix2-train-11` is obsolete: it holds #8943, which breaks five workflow fixtures, and the unreviewed #8345. Never build on it.
- #8904 and #8986 are the frozen-backend bugs behind the expected failures of `stamp-invariants` and `union-optional-part`.

## Train 12 (nothing built yet)

Branch from fresh `main` once train 11 has landed. Read each head again before merging: some lanes may have pushed since.

| Branch (`claude/…`) | Head | Issues | Notes |
|---|---|---|---|
| `8948-unrouted-event` | 564229e93d | #8948 #8928 #8930 #8940 | contains `bug15-broker`; in `emit.ts` keep both imports |
| `tool1-frozen-query-body-8701` | 543ab150a9 | #8701 | |
| `tool1-diagnostic-once-8828` | ce744435f5 | #8828 | |
| `tool1-test-mikroorm-8965` | 2c49c7b82 | #8965 | |
| `tool1-send-keeps-omitted-8963` | 784c6e36c | #8963 | |
| `tool1-actionable-warnings-8732` | 47308c888 | #8732 | |
| `tool1-conform-narrowed-8762` | a22432e33 | none | follow-ups to #8762 and #8842 |
| `lang1-derived-follow` | 8529caed94 | #8942 #8616 | |
| `lang1-base-parts` | 4f0efc9bee | #8966 | its full suite was never run |
| `8961-ui-value-object` | 265d65a032 | #8961 #8964 | builds on a branch that is in train 11 |
| `web1-screen-texts` | 187c7c6637 | #8670 #8935 #8936 #8755 #8941 #8767 #8765 #8949 #8953 #8974 | goes after train 11; frozen and docker legs not run; expected conflicts in `claude/handover-web1` |
| `8713-criterion-names` | new head to come | #8713 | ARCHA2 merges `main` with #8959 first (18 conflicts before) |
| `8345-broker-dead-letters-evt2` | bc16a6be8f | part of #8345 | not reviewed; taken out of train 11, needs a review first |
| `tool1-audience-claim-8760` | 46e3ed2d4 | #8760 | changes the grammar: regenerate the parser files and the soft-keyword snapshot; harness contract version 6 |
| `workflow-start-once` | new head to come | #8943 | on hold: breaks `workflow-result-values`, `-save-once-effects`, `-send`, `-send-start`, `-value-object-state`; see `claude/handover-evt2` |
| `pr-ai/8554-18f448967806bc5e` (no `claude/`) | PR #8559 | #8554 | draft PR |

Not for this train: `long-bigint-4707`, `8797-nested-read`, `leak1-8699-sweep`, `leak1-extern-write-rules`, `leak1-6853-frozen-warning` (V13); `bug15-cache` and #8870 (FIX1); #8919 waits for #8825 and #8300.

## Nightly check of 28 Dec (#8868)

- **Why:** train 10 (#8952) added an overflow check to `+=` and `-=` on the frozen backends. No frozen leg ran on its PR.
- **What:** in the morning, confirm the nightlies ran on a `main` that contains 385be40738. Compare the frozen legs (corpus compile, behavioral dotnet/dapper/java/python/elixir, pairwise, builds) with those of 27 Dec, listed in the comments of #8868.
- **Then:** anything new that comes from the overflow check is fixed or taken back. One line to the coordinator.
- Red on 27 Dec, before train 10 landed: behavioral python, elixir and dotnet; behavioral java (time limit); pairwise compile elixir and python; corpus compile python, dotnet and Dapper; lifecycle elixir; Schemathesis dotnet, python, java and elixir; `flutter-auth`. So compare the failing jobs' logs, not only their colour.

## Traps

- `bin/cli.js` refuses while `src/` is newer than `out/`: run `npx tsc -b` after every change or merge.
- Behaviour runs do not type-check generated code. Only the compile sweeps (`LOOM_COMPILE_SWEEP=1`, `test/e2e/compile-sweep-*`) do.
- After a merge, re-mint with `LOOM_FROZEN_OUTPUT_UPDATE=1` and read which entries moved. A re-mint does not wake the frozen legs in CI; the `run-frozen` label or the nightly does.
- The Elixir backend is called `vanilla` in a fixture's `backends` and `elixir` in `behavioural.xfail`; a wrong name skips the leg silently.
- A new corpus fixture needs all five frozen legs: declare the backend if it passes, else add a `behavioural.xfail` row measured by a real run (`test/behavioral/run-<leg>.mjs <case>`, one fresh database per leg). `test/behavioral/expected-failures.test.ts` fails otherwise. The toolchains come from `source /opt/loom-tc/env.sh`.
- To drop a member, rebuild the history without it (`git commit-tree` with the other heads as parents). A revert would lose the work when the member returns.
- Emitted node code names imports through `T.…` (`src/generator/typescript/ts-symbols.ts`) since #8959. A branch from before it may still emit bare `schema.` or `eq(` and compiles anyway; the compile sweeps catch it.
- Members that share ancestors give nested conflict markers. `git merge-file` on the last common `main` commit gives a readable conflict.
- One heavy job at a time: two full suites next to each other run out of memory. Old `/tmp/loom-*` output fills the disk.
- `prequeue --quick` leaves out `npm run test:biome-gen`, `cd web && npx tsc -b` and `cd web && npm run test:ddl`, which the lint job runs. The heavy playground specs do run locally: `cd web && npm ci`, then `npx playwright test e2e/<spec> --trace off`.
- The push hook takes up to 10 minutes. No push to an open PR before every red of the round is known.
