# Handover: train conductor

For the session that builds train 7. This branch is never merged. The rules are in `CLAUDE.md`, the `steward` skill and `docs/agent-runbook.md` ("Trains", "Merge queue and conductor rules"); this file has what they do not say.

## State, 31 Dec 15:45Z

| Train | State |
|---|---|
| 5 (#9269) | on `main` |
| 6 (#9286) | head `e1c829f2`, in CI, auto-merge armed, label `run-tenancy`. Members #9258 #9264 #9275 #9285. TRAIN-2 sees it onto `main`; do not touch it |
| 7 | nothing built. The local `claude/train-7877-7` went into train 6 and was never pushed |

Waiting for train 7:
- #9272, #9273, #9274 (#7753), stacked: #9274 contains #9273, which contains #9272. Reviewed. The author still names the final heads. At 14:15Z `90f1f3b3` merged into train 6 without a conflict.
- #9268: a second review runs on `32fe361b`. Take it only after the coordinator's LAND.

`claude/train-7877-5-next` is a leftover backup whose commits are all in train 6. A session cannot delete branches (403).

## Building a train

1. Branch from the train before it: `git checkout --no-track -b claude/train-7877-N <last train>`. Without `--no-track`, a plain `git push` can go to the older train.
2. One merge commit per member: `git merge --no-ff -m "Merge #N into train N" origin/<branch>`. Take the exact head the author or the coordinator names, and fetch again just before pushing.
3. Do not merge while tests run in the same tree: they load `src/` late. Use a `git worktree` with `node_modules` linked in.
4. Open the PR ready, with `Fixes #n` per issue. Arm: `gh api -X PUT repos/loom-harness/loc/pulls/N/ccr/auto_merge -f merge_method=squash`. It answers `merge`; that is expected.
5. `auto_merge` turns to null when the PR enters the queue. The PR timeline shows `added_to_merge_queue`.
6. On red, wait until the whole run has finished, then fix everything in one push. Read **every** `FAIL` line of every red shard (`grep '^ FAIL'`); I once cut a log short and missed the seventh of seven.
7. A member whose last commit is not in the train does not close itself.

The Stop hook asks for a push of every local commit. A push to the open train restarts about 100 checks, so I pushed such commits to a side branch without a PR.

## Before the push

- `npx tsc -b`, `node scripts/test-typecheck.mjs`, `npm run lint`.
- Every test file a member changes (`git diff --name-only <base> HEAD -- 'test/**/*.test.ts'`).
- In `test/system`: `frozen-output-lock-*`, `derived-surface-census`, `validator-body-census`, `ir-walk-census`, `unsafe-cast-census`, `openapi-rules`, `diagnostic-catalog`, `diagnostic-firing-census`, `decision-gates`, `unfreeze-debt`, `typing-differential`, `tenant-compare-census`, `frontend-contract-layering`.
- Elsewhere: `test/ir/{api-caller,authz-gate}-census`, `test/e2e/migration-evolution`, `test/generator/typescript/hand-written-check`, `test/platform/pipeline-layering`.
- When a member touches pages or forms: `test/generator/_walker/{page-emitter-equivalence,walker-model-equivalence}` and `test/generator/pack-chrome-i18n`. The model comparison takes about 7 minutes here.
- When a member touches node's stores, ports or masks: `cd test/behavioral && npm ci && node run.mjs <case>` and `node masked-readers.mjs`.

Train 6's first push went out without `unsafe-cast-census`, `frontend-contract-layering` and the three page and form tests, and exactly those five turned red. The long whole-corpus censuses take over an hour here; leave them to CI. `test/_helpers/shard-weights.json` has the measured cost of each file.

## Usual breaks

| What breaks | Fix |
|---|---|
| Two members changed the same frozen-output hash | Take one side, `npx tsc -b`, `LOOM_FROZEN_OUTPUT_UPDATE=1 npx vitest run test/system/frozen-output-lock`. Then check that only hashes both sides changed are new |
| `page-emitter-equivalence`: baseline differs | `node scripts/capture-baseline-fixture.mjs` after `tsc -b`, and read the diff: it must be what the member says |
| `ir-walk-census` | A waiver with a real reason, if the function is no traversal |
| `unsafe-cast-census` | Write it without the cast before pinning it |
| `frontend-contract-layering` | A frontend imports a plan file that reaches a build pass. Move the pure function to a file of its own (`src/ir/plan/created-id.ts`) |
| A new rule refuses inline models in `web/e2e/*.spec.ts` | Generate never finishes, so the test waits for `pipeline-count-generate`. Correct the model |
| `corpus.json`, `run-ui.mjs`: two new cases in one place | Keep both |
| Two members fixed the same bug | Keep the one already on `main`, drop the other's parameter, and run the other's case |

A web build takes longer than Playwright's 180 s server limit on this machine. Run `npm run build` and `npm run preview -- --port 4173 --strictPort` in `web/` first; the config reuses the server.

A check that guards a protection is not the conductor's to rewrite. Ask the coordinator, by message and not on the PR.
