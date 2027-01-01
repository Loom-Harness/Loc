# Handover: train conductor

For the session that drives train 11 home and builds train 12. This branch is never merged. The rules are in `CLAUDE.md`, the `steward` skill and `docs/agent-runbook.md` ("Trains", "Merge queue and conductor rules"); this file has what they do not say.

## State, 1 Jan 06:45Z

| Train | State |
|---|---|
| 10 (#9342) | closed, not merged. The queue refused it at 05:37Z: the channels suites run only there, and their models read a counter with no first value (#9335). All its commits are in #9354 |
| 10 + 11 (#9354) | head `0a50cacf`, base `main`, second CI run just started. Members #9332 #9310 #9313 #9327 #9335 #9308 #9338 #9340 #9343 #9311. Auto-merge is on. Closed: no further member |
| 12 | nothing built. So far #9349 (c4af8dcd, on #9311) and its point 5 follow-up; the coordinator names the rest |

Subscribe to #9354. When it lands, check that the ten member PRs close. Open: #9346 (`scripts/route-table.mjs`).

Watch the compile oracle's times in this run: it now checks apps in more groups. Its slowest sweep took 400 s before, and the limit is 900 s.

The coordinator switches on auto-merge; do not try it yourself.

## Building a train

1. Branch from the train before it: `git checkout --no-track -b claude/train-7877-N <last train>`. Without `--no-track`, a plain `git push` can go to the older train.
2. One merge commit per member: `git merge --no-ff -m "Merge #N into train N" origin/<branch>`. Take the exact head the author or the coordinator names, and fetch again just before pushing.
3. Do not merge while tests run in the same tree: they load `src/` late. Use a `git worktree` with `node_modules` linked in.
4. Open the PR ready, with `Fixes #n` per issue. The coordinator arms it.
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

Train 6's first push went out without `unsafe-cast-census`, `frontend-contract-layering` and the three page and form tests, and exactly those five turned red. `test/_helpers/shard-weights.json` has the measured cost of each file.

**What it costs on 4 cores.** The 138 files of `test/system/*{census,ratchet}*` and the frozen locks under 60 s of weight take 4.5 minutes in one vitest with 4 workers. The 21 heavier ones take 28 to 35 minutes, so give them a background limit of 2 hours (the default stops them at 30 minutes). Four `--shard` processes of one worker each are far slower than one process with four.

**One heavy thing at a time.** 4 workers use about 12 of the 15 GB. A second vitest beside them gets a worker killed: `Worker exited unexpectedly`, and the file it ran has no result. Compare the count of finished files with the list before you call a run green.

## What trains 7 and 8 missed

- The censuses outside `test/system`: `test/ir/authz-gate-census` and `test/conformance/probe-census` turned red on train 8. **A member that adds a corpus fixture** needs `test/behavioral/expected-failures`, `test/ir/{api-caller,authz-gate}-census`, `test/conformance/probe-census` and `test/system/unfreeze-debt`. A fixture with `"backends": ["node"]` says what each frozen backend does: `frozenRefused` if it refuses the model, else a `behavioural.xfail` entry per leg.
- `test/system/decision-gates`: a test a decision record names must name the decision in its first comment.
- **A member that ships less code** (#9288) breaks tests far from it, which read a file no page uses. Train 7 had three: `workflow-enum-state-schema`, `if-match-client-parity` and a case of `test/e2e/generated-build`. Give the test's model a page that uses the file, or read a frozen pack.
- `test/e2e/generated-build` with `LOOM_TS_BUILD=1` can end red on its 300 s setup hook while other tests run, with all 49 cases green.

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
| `module-global-state-census` | Pin the cache with its discipline (`keyed-cache` for a WeakMap keyed by an IR node) |
| Two members fixed the same bug | Keep the one already on `main`, drop the other's parameter, and run the other's case |

A web build takes longer than Playwright's 180 s server limit on this machine. Run `npm run build` and `npm run preview -- --port 4173 --strictPort` in `web/` first; the config reuses the server.

A check that guards a protection is not the conductor's to rewrite. Ask the coordinator, by message and not on the PR.

## Added by train 9's conductor

- **What the first push of train 9 missed**, all red in CI: `test/system/diagnostic-suggestion-parses`, `test/conformance/examples-zero-warnings`, `test/generator/_frontend/frontend-scope-equivalence`, `test/system/emission-sink-corpus-*`, `test/ir/authz-emitted-census-node`. Run the first three always; the last two when a member adds a fixture with pages or masks. The whole-corpus censuses may stay CI's (the coordinator agreed).
- **Lost test workers.** Write a JSON report (`--reporter=json --outputFile.json=…`) and compare its files with the list. The default output does not name the files that never reported.
- **One vitest with four workers.** 267 light files took 7 minutes that way; the same list in 45 small groups, three at a time, was on course for over an hour.
- **A changed model in a test re-keys its typing allowance** (`test/system/typing-differential.allowance/…#<sha1 of the text>.json`): rename the file when the counts are the same.
- **New `expect(settle)`** in a corpus model needs an `unknown{unresolved-name}` entry of 2 in its sidecar.
- **Authors go inactive.** `send_message` then fails; a few-line fix is yours, a check that guards a protection goes to the coordinator first.
- The push hook refuses a push that only merges `main`. Two trains with the same tree need no such merge.
- **Before the PR, also run every test that reads a changed fixture**: `git diff --name-only origin/main HEAD -- '*.ddd'`, then grep `test/` for the base names. For train 10 that found five breaks no census had.
- **A `settle` in a corpus model** is refused by the frozen backends. A test that fills in `__PLATFORM__` itself must use `corpusCopy` (`test/fixtures/corpus/backends.ts`).
- **A new corpus fixture needs a caller for each of its routes** (`test/ir/api-caller-census`). Re-record its golden with `cd test/behavioral && npm ci && LOOM_WIRE_UPDATE=1 node run.mjs <case>`, run it again without the variable, and read the golden's diff.
- Also run `test/system/diagnostic-message-hygiene` when a member adds a message, and `test/conformance/*` except `corpus-mutation-*`, which times out here under load.

## Added by train 10's and 11's conductor

- **A gate that reads emitted text breaks when a member changes how the text is spelled.** #9310 wrote constant gates differently, and `test/ir/authz-emitted-census-node` turned red with 268 cases. Run it (8 to 10 minutes alone, 4 GB) for any member that touches `src/generator/typescript` or `src/platform/hono`. To split it: `-t "× node$"` and `-t "× mikroorm$"` in two processes; its tallies need the whole file in one.
- **A stale waiver can mean lost coverage.** `generated-name-uniqueness` asked to delete a waiver; in truth the fixture was no longer generated, because a frozen backend refuses `settle`. Ask why the finding is gone before you delete the line. A census that fills in `__PLATFORM__` uses `corpusCopy`.
- **Always run, they are cheap:** `test/system/doc-fence-syntax`, `test/platform/assertion-free-tests`, `test/system/census-reach`, `test/system/rule-flow`. Each was red once in these two trains. A member that refuses more models also needs the inline models of `test/generator/<frozen>/`.
- **Memory.** Two of four workers were killed on the heaviest censuses (3.5 GB each). Use two workers for files over 200 s of weight, and read the JSON report: a killed file is listed as `passed` with its cases `pending`.
- **Corpus generate:** one process over node alone, in three parts, takes about 10 minutes for 504 models. `capture-corpus-snapshot.mjs` had not finished one side after 30.
- **Re-runs.** The steward rule does not cover a timeout on a slow runner. I asked; the coordinator allowed one re-run.
- `send_later` is refused in this session (lineage depth), so nothing wakes a conductor when the queue stalls without an event.
- **A member that refuses more models: check the suites CI does not run on a PR.** Channels, api-call, most of tenancy and the compose OIDC leg run in the queue only; others by label or nightly. Take every model out of them, inline ones too (TypeScript syntax tree, template literals with `system X {`), and validate on the train; then on `main` only what the train refuses. 680 models took 2 minutes in four processes. Put one known break back in as a control: the scan must name it.
- **Channels run here:** start `dockerd` with the mirror, pull `rabbitmq:4-management-alpine`, `apache/kafka:4.1.0`, `valkey/valkey:8-alpine`, `postgres:18-alpine`, then the `test:channels*` scripts. Three to four minutes each.
- **The compile oracle runs on a PR, about 25 minutes.** Locally: `LOOM_COMPILE_SHARD=3/8 npm run test:compile-sweep`, about 8 minutes. Run it when a member changes what a node app's `platform/` holds.
