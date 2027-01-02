# Handover: train conductor

For the session that conducts the trains. This branch is never merged. The rules are in `CLAUDE.md`, the `steward` skill and `docs/agent-runbook.md` ("Trains", "Merge queue and conductor rules"); this file has what they do not say.

## State, 2 Jan, 19:25Z

| Train | State |
|---|---|
| 18 (#9552) | on `main` since 14:21Z (`e3d3eab5`) |
| 19 (#9566) | armed at `27b422fa`, CI running |

**Train 19** has fifteen members: #9531 #9534 #9535 #9536 #9538 #9539 #9540 #9541 #9542 #9543 #9544 #9545 #9551 #9555 #9556. Open after it: #9211, #6237, #9473, #7830; the three paths of #9536 in `.claude/skills/dependency-upgrade`; #9560 (custom pack without the union field's template).

Leftover branches that can go: `claude/train-7877-12-fixes`, `claude/train-7877-14-draft`, `claude/train-7877-14-fixes`, `claude/train-7877-17-fixes`, `claude/resource-names-script`, `claude/train-7877-18-fixes`, `claude/train-7877-19-fixes`. The coordinator switches on auto-merge; do not try it yourself.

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

## Added by train 12's conductor

- **The first push of train 12 was red on five causes, all from two members that only changed how node code is spelled** (#9349, #9362). My list left out most of `test/generator` outside `typescript/`. For a member that touches the node emitters or `kit/`, also run:
  - all of `test/generator/hono` and `test/generator/*.test.ts`; `lifecycle-guard-render` and `hono-stamping` broke there;
  - `test/system/emitted-unbound-symbols` and `test/system/reserved-type-names`;
  - the sweep of an author's names: `LOOM_COMPILE_SWEEP=1 npx vitest run --maxWorkers=4 test/e2e/compile-sweep- -t "an author's names"`, both halves, up to 25 minutes. It found the one real bug: a module function built from a model name needs its suffix in `TS_EMITTER_BUILT` (`src/generator/_symbols/plan.ts`).
- **A new type name in the kit** goes to `ADMITTED.node` or the reserved list. Prove it: `LOOM_RESERVED_NAMES_PROOF=1 LOOM_RESERVED_NAMES_TARGETS=node LOOM_RESERVED_NAMES_CASE=<Name> npx vitest run test/e2e/reserved-type-names-proof.test.ts`.
- **The queue-only suites run here in six minutes**, two lanes at once beside other tests: `test:tenancy`, `test:tenancy-hierarchy` and its `-mikroorm`, `test:tenancy-org-context`, `test:api-call`, `test:channels` and its `-mikroorm`, `-rabbit`, `-kafka`, `-auth`, `-tenant`.
- `rule-flow` needs 170 to 190 s of its 240 s limit. With three runs on the machine it times out; run it again with less beside it before you look for a cause.
- **The split of `authz-emitted-census-node` by `-t` covers 1,064 of its 3,554 cases.** Run the whole file, about 13 minutes.
- Commits that wait for the rest of a red run go to a side branch, so the open train restarts once.
- **Scripts** in `handover-scripts/` on this branch. Their paths name a session's scratchpad: replace them first.
  - `run.sh <name> <workers> <list>`: vitest with a JSON report; names files that never reported.
  - `extract.mjs`, `sel.mjs`, `scan.mjs <tree> <k> <n> <out>`, `hits.mjs`: every inline and fixture model against the refusals of a member. Change the codes in `hits.mjs`, and the control model in `sel.mjs`.
  - `gen.mjs <k> <n>`: generate every corpus and example model on node, 6 minutes in each of two processes. The 16 parts of multi-file examples and one repro it reports are expected.
  - `checks.sh <sha>`: the checks of a head that are not green.

## Added by train 13's conductor

- **The MikroORM leg is no check of a PR.** It runs on `main` every two hours and nightly. Run it by hand for a member that touches node's stores, `kit/node` or the runner: `DATABASE_URL=… node run-mikroorm.mjs` in `test/behavioral`, 35 minutes on 4 lanes here.
- **`optional-default` and `tenant-with` swap the order of a list** on that leg, under load: 6 of 12 runs on `main`, 5 of 12 on the train. Train 14 fixes the two fixtures. For such a question run the same cases many times on both trees at once: `handover-scripts/rep.sh`. Without load they passed 15 of 16 times, which proves nothing.
- **A new word of the language** needs, beside its own tests: a model in `test/language-corpus/surface/` (`language-version`), a row in `repeated-clause`, its member in `test/system/ir-types-optional/`, and its decision's gates in both directions (`decision-gates`). Once a model of the corpus uses it, `tool-name-census` reads its output for the first time: run that one again (13 minutes).
- **What the corpus does not switch on, CI does not typecheck.** Generate the fixtures with the switch on and typecheck them in one program (`test/sweeps/harness.ts`: `generate`, `projectOf`, `typeErrors`). Write the counts to a file, vitest hides the log of a passing test, and seed one error as a control.
- **Names that reach a database** are settled before the train lands. A later rename has to clean up in applied databases.
- `run.sh` with an empty list runs the whole suite. Its list must hold at least one file.
- Light and heavy lists at once overload the machine: 71 heavy files were not through after 95 minutes. Once CI has passed the same files, stop the local run.
- `fails.sh <job id>` prints the failing tests of a CI job with their messages.

## Added by train 14's conductor

- **`test/behavioral/node_modules` hides a red.** The fast suite has no such folder. A test under `test/conformance` that loads a `.mjs` of the behavioural tier fails in CI when that file imports `pg`, and passes here after `npm ci` there. Run the changed tests in a worktree without that folder.
- **A new fixture with routes of its own** (`route GET "/everywhere"`): in `authzGate` such a handler is `tenancyProvenByFixture`, not `sharedTenancyIdentity`. The latter must name an aggregate's route. `authz-gate-census` passes with the wrong one; `authz-emitted-census-{node,dotnet,others}` turn red. Cheap check: each of them with `-t "corpus/<fixture>"`, two minutes.
- **The same fixture also needs** a file in `test/conformance/probe-census.not-probed/` (`LOOM_NOT_PROBED_UPDATE=1`, then read its reasons) and its `typing` entries. A new inline model that imports another file needs an allowance under `typing-differential.allowance/`.
- **Read the diff of a census before you look for a cause.** `declaration-home-census` was red because a count had *shrunk*; I wrote a fix for a growth that was not there.
- **The PR can open before the queue-only suites and the MikroORM leg.** They fit into the CI run (8 and 33 minutes here). The coordinator arms after both.
- **Lists that listeners write** have no order `settle` can give, when one request starts two listeners. Read them sorted (`sortKey:`, `sortDir:`); ties break on the id.
- **Times on 4 cores:** 2,452 light files 39 minutes with 4 workers; 39 heavy ones 34 minutes with 3; corpus generate 3 minutes in four processes; the model scan 70 seconds in four. With `rowSecurity` on: sweep 11 (Drizzle) and 9 minutes (MikroORM), corpus gate 25, exit check 15, the corpus 4 and 5.
- **A database for these runs:** `docker run -p 56789:5432 postgres:18-alpine -c max_connections=400`. Port 55432 belongs to a suite of `test:channels` or `test:tenancy`.
- `handover-scripts/queue.sh` runs the queue-only node suites in two lanes, `on.sh` the runs with the switch on.

## Added by train 15's conductor

- **Fail early.** Before the long lists, in under two minutes side by side: the members' behavioural cases, `masked-readers.mjs` and the model scan (three processes). `sel.mjs` takes its control from a firing fixture; set the one of the member's new code.
- **Two vitest processes with 2 workers each** fit into the memory and lost no file. `lists.py` writes the lists from the changed tests, the tests that read a changed fixture, the patterns of this file and the weights; `lane.sh <list>...` runs lists in turn. 1,785 light files took 26 and 31 minutes in two lanes, the 44 heavy ones 54 and 59. Most heavy files read the whole corpus.
- `rule-flow` ran into its 240 s limit beside the other lane. Alone it takes 194 s. Leave it out of the lists and run it at the end.
- **The behavioural tier ran in a worktree** with `node_modules` linked and `out/` copied in, so the main tree never had `test/behavioral/node_modules`.
- **Times:** the 11 queue-only suites about 9 minutes, the first ten of them beside a heavy lane; MikroORM 29 minutes on 4 lanes, alone; PR checks 30 minutes, the queue 10.
- After the merge, members based on `main` whose exact head is in the train show as merged by themselves.

## Added by train 16's conductor

- **Do not run the whole node corpus** (`node run.mjs` without a case) before the PR: it runs its cases in turn and took 87 minutes. CI has it in shards. Run the cases whose golden or fixture changed.
- **The MikroORM leg goes beside the PR's CI** (27 minutes on 4 lanes), not before it. The coordinator wants the PR as soon as the queue-only suites and the censuses are green. Waiting for more cost this train over an hour.
- **Nothing beside the heavy lanes.** With the queue-only suites next to them, three cases of `generated-output-sentinels` and the 900 s hook of `frontend-contract-corpus` timed out. To tell load from a regression, run the file on the train and on `main` side by side: 164 s and 211 s.
- **Give a chain of runs one background task each.** The limit of 2 hours counts for the whole chain and stopped MikroORM near its end.
- **Keep the scan of the last train** (`s0..s2.json`, `models-sel.json`): `scandiff.py` then names each model whose errors changed, for all codes at once.
- `tenant-statement-census` counts an upsert as an overwrite unless it says `onConflictAction: "ignore"`. It does not check plain inserts for the tenant; the coordinator knows.
- A guard that turns red: send the coordinator the statement, your reading and the mutation that will prove the change. The answer came in under a minute. Mutate in a second worktree while tests run in the first.

## Added by train 17's conductor

- **`queue.sh` does not hold every queue-only suite.** `auth-oidc-compose-e2e` runs in the queue only as well, and was red: #9419 renamed the Keycloak realm, and nobody had run that test. Its image does not build behind the sandbox proxy. Apply `handover-scripts/oidc-sandbox.patch` in a side worktree, never in the train, put `/root/.ccr/ca-bundle.crt` as `proxy.crt` in a directory, and run `LOOM_E2E_CA_DIR=<that directory> npm run test:auth-e2e-compose`: 100 seconds. Read the queue's list in `test/system/merge-queue-required-checks.ts`, not a script.
- **A member that changes a generated spelling:** `stale.mjs` lists the old underscore names of deployables, storages and systems in tests, scripts and docs. Databases, roles, broker users, broker addresses and package paths keep the underscore, so read the list.
- **The order that worked:** censuses and all changed tests first (709 files, 62 minutes in two lanes), then the queue-only suites, then the PR. CI runs the rest of the fast suite in under 25 minutes, so a local run of it gains nothing.
- **Killed workers show as `passed` with pending cases:** four files in 709. `run.sh` names them as `BAD`; run them again. `generated-react-build` and `generated-vue-build` are named too, but they only wait for their switch.
- **The push hook loads the machine.** Three channel suites hit the 60 s limit of their clean-up beside it.
- **A red you find while CI runs:** commit, push it to a side branch without a PR, tell the coordinator not to arm, and push to the train when CI has finished.
- **`web/e2e` runs here in 20 minutes:** `npm ci` and `npm run build` in `web/` (100 s), `npm run preview -- --port 4173 --strictPort`, then `npx playwright test --trace off --workers=3`. 177 passed. Do not set the label `run-e2e` while its nightly is red on `main`: `pr-gate` counts it.
- The rename of #9417 is on `main`. A branch from before it can still bring the old names: run `0-grammar.mjs` and `1-identifiers.mjs` of `claude/resource-names-script` on the merged tree. The other two steps stop, since their work is done.

## Added by train 18's conductor

- **`lists.py` covers `test/system` and the censuses, not `test/generator` and `test/ir`.** Two of this train's three red CI jobs came from there: `test/generator/pack-declared-chrome` (a member changed a `.hbs` template) and `test/ir/diagnostic-advice` (a member accepts more models). Run both always; they take under a minute.
- **The model scan over tests shows what a member newly refuses. It does not show what a member newly accepts** where the model is inline in `test/ir`: those files are not in `sel.mjs`. Ask of each newly accepted model whether `main` refused it to protect something.
- **`behavioral-ui` stops at the first red step.** `run-ui.mjs` was red, so `paged-ui`, `can-ui`, `route-read-ui`, `membership-form-ui`, `dropdown-ui` and `i18n-ui` never ran. Run the later steps here before the next push. Two browser scripts at once fight over the apt lock.
- **Before the PR, run all of `run-ui.mjs`** when a member changes what a page shows. `shared-names-ui` expected the old text of an `EnumBadge`.
- **A commit taken over from an unreviewed PR needs its own test.** The sort-column fix of #9541 gave api A the other context's columns when two apis route the same path; the test written for it found that.
- **Is a red run the train's?** Generate the app the check boots on `main` and on the train, and compare with `diff -rq`. Identical output settles it in a minute. For a browser spec, repeat it on both trees with 4 workers (`--repeat-each=28`); with 8 workers it fails earlier, on both, and proves nothing.
- **Read the whole end of `run-mikroorm.mjs`.** "3403 passed, 0 failed" counts cases only. The line `run-level check(s) failed:` stands above it. `parallel-appends` (#9553) and `ops-jobs` (#9554) are red now and then, on `main` too.
- **After new commits in a side worktree run `npx tsc -b` there.** A copied `out/` is older than `src/`, the CLI refuses to start, and every case errors.
- **Create the database** for the MikroORM leg: `docker exec <container> createdb -U postgres app`.
- **Times on 4 cores:** 520 light files 26 minutes in two lanes, 51 heavy ones 75 to 82; the 12 queue-only suites 11 minutes; MikroORM 42 minutes beside other work; `web/e2e` 25; PR checks 25; `rule-flow` 585 s alone beside one heavy lane.
- The Stop hook asks for a push of commits that wait. They are safe on a side branch.

## Added by train 19's conductor

- **Most `test/behavioral/*-ui.mjs` start nothing by themselves.** They are probes of `run-ui.mjs`; `node <probe>.mjs` exits 0 without a check, and I first reported 39 green cases that were none. `handover-scripts/ui.sh` runs `run-ui.mjs` (67 cases, 20 to 30 minutes) and the eight that are scripts.
- **The first push was red on nine jobs.** Five causes were in reach before it: run `test/behavioral/expected-failures`, `test/conformance/corpus-storage-names`, `test/playground/page-builder`, the tests that import a fixture of `test/behavioral` (`test/generator/typescript/history-store`), and `cron-tick.mjs`. Also typecheck each new fixture: `LOOM_TS_BUILD=1 LOOM_CORPUS_TSC_CASE=<fixture> npx vitest run test/e2e/corpus-tsc-build.test.ts`. `run.mjs` strips types and sees no type error.
- **MikroORM found a real bug** that no check of a PR sees (`restore`, 404). For a member that changes a load or a filter, run its fixtures with `node run-mikroorm.mjs <case>...` right after the merge: a minute.
- **A node-only fixture** needs `frozenRefused` or an xfail row per frozen leg, and one with `observe` an xfail row for `mikroorm`. `validate()` from `out/api` with `__PLATFORM__` filled in says which.
- **Two members fixed one bug twice** (#9545, #9555). Keep one, and add a case neither had.
- **Work in side worktrees**: one for vitest, one for `test/behavioral`, one for OIDC with its patch. After each checkout run `npx tsc -b` there; a copied `out/` is older than `src/`.
- **Nothing beside two lanes of two workers.** A third vitest killed a worker twice. Split the lists so that the light censuses report first (20 minutes), then the heavy ones (50).
- **The Stop hook compares the local branch with its own remote name.** While an open train waits, check out the side branch with its upstream.
- The attack sweep over every model takes 32 minutes with `LOOM_SWEEP_JOBS=3`. Its `not-reached` lists want an update for each new fixture, on both adapters.
- `fails.py <report.json>` prints the failures of a local run, `ck.sh <sha>` the checks that are not green.
