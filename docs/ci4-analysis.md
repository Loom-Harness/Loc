# CI analysis (CI4), 26 December 2026

What CI catches, what it costs, and which changes would make it faster. Analysis only; nothing was changed.

## Data and limits

- **Job cost, logs and failure causes: 48 hours**, 24 Dec 10:20 to 26 Dec 10:20 UTC. GitHub keeps this repository's runs and logs for about two days, so nothing older could be read: 6,807 runs, 109 PR heads, 41 merge-queue groups.
- **PRs, queue times, ejections, landings and merge conflicts: three weeks**, 5 to 26 Dec (400 landings on `main`).
- **Census failures: 13 days**, from the store in #7454.
- **Nightly alarms: three weeks**, from the comments on #4498.
- The verdict on each failure is a reading of the log plus the next commits on the branch. It is a judgement, not a machine result.
- 48 hours is a small sample. "Found no bug" for a gate means "in 48 hours", not "never".

## 1. Waiting time

For the 32 PRs that landed inside the 48 hours:

| Step | Median | 90% under |
|---|---:|---:|
| Final push to all checks done | 27.0 min | 33.1 min |
| Checks done to queued | 2.2 min | 5.4 min |
| Queued to merged | 26.4 min | 32.1 min |

- Runner wait per job: median 0.1 min, 90% under 1.6 min on PRs and under 0.4 min in the queue. Peak: 76 jobs at once.
- A red run costs a median of 50 min until the next push. A landed PR takes a median of 2.5 full CI rounds (a branch reused for several PRs inflates this).
- Three weeks: queued to merged has a median of 36.5 min, 90% under 84.5. The worst day was 22 Dec, median 108 min. The runner data for that day is gone, so a runner shortage then is possible and not proven.

Jobs that finish last on a PR (79 full heads): pairwise `compile oracle (node)` 30, fast-suite shards 24, `corpus × tsc` 11, others 14.
In the queue (40 groups): fast-suite shards 24, `corpus × tsc` 13, behavioural shard 3.

Runner minutes: median 304 per full PR head (92 jobs) and 259 per queue group (45 jobs). On PRs 58% of the jobs run under a minute, and together they use 1.6% of the minutes. The frozen-scope check alone starts 29.5 jobs per PR head and uses 2.7 minutes in total.

## 2. What the failures were

35 PR heads went red in 48 hours:

| Cause | Heads |
|---|---:|
| At least one real product bug (11 heads carry 12 distinct bugs, one head repeats a bug) | 12 |
| Only a test, golden, census, lock or allowance that had to follow an intended change | 17 |
| Only frozen targets, or their expected-failure records | 3 |
| Only a test timeout | 2 |
| Not resolved yet when measured | 1 |

Not in that table: 11 job failures that turned green on a re-run (7 of them `validate-k8s`), and 11 runs of the pairwise compile oracle cancelled at its former 30-minute limit.

The 12 real bugs, by the gate that caught them:

| Gate | Real bugs | Caught by nothing else | Other reds |
|---|---:|---:|---|
| Fast suite (`tests passed`, incl. lint) | 5 | 5 | 11 heads record-only, 5 tests to follow, 3 timeouts |
| `corpus × tsc` | 3 | 1 | none |
| Behavioural (node) | 2 | 1 | golden count, 1 unclear |
| Pairwise compile oracle (node) | 2 | 1 | 2 stale lists, 1 test fixture, 1 out of memory, 11 timeouts |
| Conformance parity | 1 | 1 | 1 test race |
| Playground (no network) | 1 | 1 | 1 test to follow |

Two bugs were caught by more than one gate, so the first column adds up to more than 12.

- Red without a real bug: `behavioral-ui` 2, `build-generated-ts` 2 (string assertions on emitted code), migration evolution 1, lifecycle 1, React build 1, gateway 1 (cause unclear), `validate-k8s` 7 (each one a failed schema download, green on re-run).
- Never red in 48 hours: schema load, tenancy, OIDC, mailer, runtime role, timer (node), observability, channels. They protect tenant isolation, login, migrations and delivery. None of them decides the waiting time.
- The merge queue: 41 groups, 3 red, no product bug. One allowance entry, one test and one test fixture had to follow another PR.
- 13 days of census failures (#7454): 88 PR failures have a follow-up commit. 41 changed only tests or registers. 47 also changed code, but 16 of those were merges, so at most 31 were real catches.

## 3. Ejections, conflicts and bookkeeping (three weeks)

- 547 queue entries, 406 merged, 141 removed: 127 by the queue, 14 by hand.
- Of the 127: 69 were followed by a merge of `main`, 45 were re-queued with no new commit (or dropped), 13 were followed by a fix commit. Median time until re-queued: 83 min.
- 684 of 3,344 non-merge commits (20%) are bookkeeping by their title: census, allowance, golden, lock, ratchet, pin.
- Replaying 700 of the 2,703 merges: 277 conflict (40%). In 155 of them a register, lock, golden or generated file conflicts; in 68 nothing else does.
- Most frequent: `ir-types-budget.test.ts` 20, `unfreeze-debt.test.ts` 18, `typing-differential.allowance.json` 17, `src/language/generated/grammar.ts` 16, `node-api-unit-import-census.allowlist.txt` 15, `probe-census.test.ts` 13, `frozen-output/shard-*.lock.json` 33 in total. In source: `src/platform/hono/shared/emit.ts` 24, `src/util/post-freeze-constructs.ts` 23. **Three of these were already fixed on `main` on 23 and 24 December** and no longer conflict this way: the typing allowance (#5891) and the api-unit imports (#8208) keep one file per entry, and `unfreeze-debt.test.ts` has no total any more (#8033). Of the hand-edited registers at the top of this list, `ir-types-budget.test.ts` is the one that still held counts. So the 40% describes the three weeks, not today.
- `diagnostic-firing-census.test.ts` is edited by 120 of 400 landings.

## 4. Nightly runs are not a safety net today

"main is red" (#4498) has been open since 2 November. Nights or days with an alarm, 5 to 26 Dec:

| Workflow | Days red |
|---|---:|
| Pairwise combination corpus | 22 |
| Schemathesis | 20 |
| Kubernetes cluster e2e | 19 |
| Shell parity | 13 |
| Frontend full-stack | 13 |
| Generated React build (reference pair) | 9 |
| Generated a11y | 9 |

One issue collects frozen-target and reference-pair reds together, so a new reference-pair red is not visible.

## 5. Options, replayed

| Option | Waiting time | What would slip |
|---|---|---|
| Split the long jobs: fast suite 4 to 8 shards, behavioural 4 to 6, `corpus × tsc` and the oracle in 2 | PR 26 to about 15 min, queue 25 to about 14 min | nothing |
| Queue skips the repeated gates when its tree equals the tree the PR already tested; the four queue-only gates still run | queue 25 to about 6 min for those entries (74 of 400 landings in three weeks, 24 of the last 51) | nothing by construction, except a flake that would have shown on the second run |
| Pairwise compile oracle leaves the PR | 2 min alone, more once the other jobs are split | 1 real bug in 48 h (a compile error), found up to a day later. Not needed: split in two it fits the 15 minutes |
| Drop the full queue run entirely | 25 min | 3 of 41 groups would have made `main` red, none with a product bug |
| Move the never-red docker gates to nightly | 0 min | whatever they protect; no gain, so not worth it |
| Affected tests only | about 0 | nothing; the median landing still selects 98% of the suite's time |
| Package split | about 0 | see below |

The simulated times take the real start and end of every job and assume an even split with 2 min of repeated setup. A single long test file can hold a shard above that. The oracle's four sweep files take about 21 min each side by side, so two jobs with two whole files each would gain little; each job has to take half of every file.

**Path filters and package split.** A one-file edit in any backend generator reaches about 54% of the 2,802 test files by import, a core edit 65 to 76%. The cause is one file, `src/platform/registry.ts`, which imports every target. Loading targets on demand would cut "tests that reach the Java generator" from 1,531 to 22, but it would not help much: 284 of 400 landings touch the shared core, shared generator code or the system layer, only 22 stay inside the node backend and one each inside React and .NET. The text tests of all frozen targets together are 1% of the suite's time. In addition 443 test files scan `src/` by path and must always run.

**Where the fast suite's time goes.** 25 of 2,691 timed files use 50% of the time, 100 use 80%. The largest: `authz-emitted-census` 750 s, `emission-sink-corpus` 671 s, `generated-name-uniqueness` 607 s, `corpus-mutation-2of6` 557 s. The shard weight table is out of date (`authz-emitted-census` is listed at 235 s, 315 files are missing), and the slowest shard takes 22 min against 15 for the fastest.

## 6. The six outside suggestions

| Suggestion | Verdict | Evidence |
|---|---|---|
| Own runners for the queue | Not now | queue jobs wait 0.1 min; look again on a day like 22 Dec |
| Cancel superseded PR runs, not the queue | Already done | 517 PR jobs cancelled in 48 h; queue runs of dead groups are swept |
| Lint, typecheck and affected tests per push, full suite only in the queue; skip drafts | No; drafts are already skipped | affected tests are 98% of the time, and 35 of 109 PR heads were red: in the queue each becomes an ejection (83 min) |
| `./verify` before push, at most two CI rounds | Partly there | the push hook and `npm run prequeue` exist; 17 of 35 red heads were bookkeeping that a local run finds |
| Quarantine flaky tests | Fix them instead | the noise is a schema download and a few time limits |
| Merge tiny jobs | True, but it saves no waiting | 58% of jobs, 1.6% of minutes, no runner queue |

## 7. Checks that stay before the merge

`tests passed` with the authorization, mask and probe censuses; node behavioural tests (they contain the authorization ladder); `corpus × tsc`; tenancy; runtime role; migration evolution; schema load; both OIDC gates; conformance parity.

## 8. Exact workflow edits that would be proposed

Each needs the owner's approval first.

1. `test.yml`: job `test`, `shard: [1..8]` and `/4` to `/8`. With it: refresh `test/_helpers/shard-weights.json` and split `authz-emitted-census.test.ts`.
2. `behavioral-e2e.yml`: `shard: [0..5]`, `LOOM_BH_SHARD: …/6`, and the job name.
3. `corpus-build.yml`: a two-way matrix on `corpus-tsc`, plus a shard variable in `corpus-tsc-build.test.ts`.
4. `pairwise.yml`: remove the `pull_request` clause from the `if:` of `compile-node`; the nightly run stays.
5. New `scripts/queue-same-tree.mjs`, called by a first job in `test.yml`, `behavioral-e2e.yml`, `corpus-build.yml`, `conformance-parity.yml`, `migration-evolution-e2e.yml`, `hono-build.yml`, `generated-react-build.yml`, `schema-load.yml` and `pairwise.yml`. On `merge_group` it skips the rest when the group's tree equals a tree with a green `pr-gate`. The rollups, `tests passed` first, must accept that skip and nothing else. `tenancy-e2e`, `channels-e2e`, `api-call-e2e` and `auth-oidc-compose-e2e` always run.
6. `k8s-build.yml`: cache the kubeconform schemas and pass them with `-schema-location`.
7. `ci-red-alarm.yml`: two issues, reference pair and frozen targets.
8. Optional: replace the `frozen-scope` job by a label condition in each frozen workflow's `if:`. About 30 fewer jobs per push, no time saved.

Tests that pin these files and change with them: `merge-queue-readiness`, `frozen-scope`, `timeout-budgets`, `local-run-mapping`, `main-red-alarm-coverage`, `pr-gate`.

## 9. Every job, 48 hours

Red counts include first attempts that passed on a re-run. Cancelled jobs, rollups and scope jobs are left out.

| workflow / job | PR jobs (red) | queue jobs (red) | nightly jobs (red) | median min | runner-min, PR + queue |
|---|---:|---:|---:|---:|---:|
| Tests + coverage / test | 360 (29) | 161 (2) | 0 (0) | 17.8 | 9898 |
| Behavioral e2e (headless, no docker) / behavioral | 365 (6) | 162 (0) | 0 (0) | 14.7 | 7812 |
| Tests + coverage / test (corpus censuses ) | 379 (10) | 164 (4) | 0 (0) | 9.1 | 5112 |
| Corpus compile gates / corpus × tsc (Hono/node) | 89 (4) | 41 (0) | 2 (0) | 20.4 | 2703 |
| Pairwise combination corpus / compile oracle (node) | 83 (7) | 0 (0) | 2 (0) | 24.3 | 1930 |
| Conformance parity (per-PR) / parity | 94 (3) | 41 (0) | 0 (0) | 9.3 | 1225 |
| Migration evolution (runtime e2e) / migration-evolution-e2e (node) | 86 (1) | 41 (0) | 2 (0) | 9.7 | 1216 |
| Pairwise combination corpus / generation sweep (all crossings, 5 backends) | 102 (0) | 41 (0) | 2 (0) | 8.1 | 1183 |
| Behavioral UI e2e (headless, no docker) / behavioral-ui | 91 (2) | 0 (0) | 2 (0) | 11.3 | 1029 |
| TypeScript (Hono) build verification / build-generated-ts | 93 (2) | 41 (0) | 0 (0) | 5.9 | 815 |
| Playground e2e (no-network) / playground-e2e-no-network | 55 (2) | 0 (0) | 0 (0) | 12.6 | 705 |
| Gateway (runtime e2e) / gateway-e2e | 87 (1) | 0 (0) | 2 (0) | 7.4 | 629 |
| Schema load (emitted DDL) / schema-load | 97 (0) | 41 (0) | 0 (0) | 4.0 | 549 |
| Behavioral e2e — .NET (ASP.NET + EF Core) / behavioral-dotnet | 7 (3) | 0 (0) | 1 (0) | 74.7 | 533 |
| Deploy landing page + playground to GitHub Pages / build | 94 (0) | 0 (0) | 0 (0) | 4.6 | 432 |
| Lifecycle / chaos (runtime e2e) / lifecycle-e2e (node) | 89 (1) | 0 (0) | 2 (0) | 4.8 | 427 |
| Behavioral e2e — .NET (persistence: dapper) / behavioral-dapper | 6 (3) | 0 (0) | 2 (1) | 67.2 | 419 |
| Multi-backend store (runtime e2e) / multi-backend-e2e | 56 (2) | 0 (0) | 2 (0) | 6.9 | 388 |
| Tests + coverage / lint + web-tsc | 97 (1) | 41 (0) | 0 (0) | 2.6 | 367 |
| Behavioral e2e — Java (Spring Boot + JPA) / behavioral-java | 5 (2) | 0 (0) | 0 (0) | 61.9 | 331 |
| Generated React TSX build / react build (selected examples × packs) | 93 (1) | 41 (0) | 2 (0) | 2.3 | 322 |
| Behavioral e2e — Elixir (plain Ecto/Phoenix) / behavioral-elixir | 7 (3) | 0 (0) | 2 (1) | 42.8 | 311 |
| Corpus compile gate (Elixir) / corpus × elixir (Phoenix) | 7 (1) | 0 (0) | 2 (0) | 29.5 | 245 |
| Channels (broker runtime e2e) / channels-e2e (node) | 0 (0) | 41 (0) | 2 (0) | 5.1 | 205 |
| Timer single-fire (runtime e2e) / timer-e2e (node) | 87 (0) | 0 (0) | 2 (0) | 2.2 | 194 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (node / flat) | 89 (0) | 41 (0) | 2 (0) | 1.4 | 186 |
| Runtime role (runtime e2e) / runtime-role-e2e | 87 (0) | 0 (0) | 2 (0) | 1.9 | 171 |
| Hono OIDC auth (runtime e2e) / hono-oidc-e2e | 91 (0) | 0 (0) | 2 (0) | 1.8 | 169 |
| Mailer smtp (runtime e2e) / email-e2e (elixir) | 87 (0) | 0 (0) | 2 (0) | 1.8 | 162 |
| Behavioral e2e — Python (FastAPI) / behavioral-python | 5 (2) | 0 (0) | 2 (1) | 30.7 | 157 |
| Mailer smtp (runtime e2e) / email-e2e (java) | 87 (0) | 0 (0) | 2 (0) | 1.7 | 150 |
| Hono observability events (runtime e2e) / hono-obs-e2e | 91 (0) | 0 (0) | 2 (0) | 1.6 | 148 |
| Generated React e2e / showcase × shadcn@v4 | 89 (0) | 0 (0) | 2 (0) | 1.5 | 143 |
| Generated React e2e / showcase × mantine@v9 | 89 (0) | 0 (0) | 2 (0) | 1.6 | 141 |
| Mailer smtp (runtime e2e) / email-e2e (dotnet) | 87 (0) | 0 (0) | 2 (0) | 1.5 | 132 |
| Corpus compile gates / corpus × dotnet (.NET) | 3 (3) | 0 (0) | 2 (2) | 44.1 | 131 |
| Elixir / Vanilla build verification / elixir vanilla build (every fixture) | 7 (1) | 0 (0) | 2 (1) | 16.6 | 125 |
| Mailer smtp (runtime e2e) / email-e2e (node) | 87 (0) | 0 (0) | 2 (0) | 1.4 | 122 |
| OIDC auth (full-compose runtime e2e) / auth-gate-ui-e2e | 0 (0) | 41 (0) | 0 (0) | 2.7 | 112 |
| Corpus compile gates / corpus × dotnet (Dapper) | 3 (3) | 0 (0) | 2 (2) | 34.0 | 109 |
| Mailer smtp (runtime e2e) / email-e2e (python) | 87 (0) | 0 (0) | 2 (0) | 1.1 | 108 |
| Channels (broker runtime e2e) / channels-e2e (node-mikroorm) | 0 (0) | 41 (0) | 2 (0) | 2.5 | 104 |
| Kubernetes/Helm validation / validate-k8s | 98 (7) | 0 (0) | 2 (0) | 1.0 | 99 |
| OIDC auth (full-compose runtime e2e) / auth-oidc-compose-e2e | 0 (0) | 41 (0) | 0 (0) | 2.4 | 96 |
| Playground worker-realm check / playground-realm-check | 91 (0) | 0 (0) | 2 (0) | 1.0 | 96 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (node) | 0 (0) | 41 (0) | 2 (0) | 2.1 | 89 |
| Channels (broker runtime e2e) / channels-e2e-auth (node) | 0 (0) | 41 (0) | 2 (0) | 2.1 | 86 |
| API call (typed in-system call runtime e2e) / api-call-e2e (caller=node) | 0 (0) | 41 (1) | 2 (0) | 1.6 | 66 |
| .NET build verification / build-generated-dotnet | 7 (0) | 0 (0) | 2 (0) | 8.4 | 59 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (node-mikroorm) | 0 (0) | 41 (0) | 2 (0) | 1.4 | 57 |
| Generated Flutter build / flutter-build | 7 (0) | 0 (0) | 2 (0) | 7.2 | 52 |
| Corpus compile gates / corpus × python (FastAPI) | 3 (3) | 0 (0) | 2 (2) | 17.2 | 51 |
| Channels (broker runtime e2e) / channels-e2e (elixir) | 7 (0) | 0 (0) | 2 (0) | 7.5 | 50 |
| Corpus compile gates / corpus × java (Spring Boot) 1/3 | 3 (0) | 0 (0) | 2 (0) | 14.8 | 49 |
| Python build verification / build-generated-python | 7 (0) | 0 (0) | 2 (0) | 6.9 | 48 |
| Corpus compile gates / corpus × java (Spring Boot) 3/3 | 3 (0) | 0 (0) | 2 (0) | 15.5 | 47 |
| Java build verification / build-generated-java | 7 (0) | 0 (0) | 2 (0) | 5.9 | 41 |
| Corpus compile gates / corpus × java (Spring Boot) 2/3 | 3 (0) | 0 (0) | 2 (0) | 12.4 | 40 |
| PR gate / pr-gate-eval | 111 (0) | 41 (0) | 0 (0) | 0.2 | 35 |
| Channels (broker runtime e2e) / channels-e2e (java) | 7 (0) | 0 (0) | 2 (0) | 5.2 | 34 |
| Context integration (runtime e2e) / context-integration (elixir) | 20 (0) | 0 (0) | 2 (0) | 1.7 | 34 |
| Context integration (runtime e2e) / context-integration (java) | 20 (0) | 0 (0) | 2 (0) | 1.7 | 33 |
| Behavioral UI e2e — HEEx / LiveView / behavioral-heex-ui | 7 (0) | 0 (0) | 2 (0) | 4.4 | 32 |
| Langium generated files in sync / check | 39 (0) | 41 (0) | 0 (0) | 0.3 | 32 |
| Context integration (runtime e2e) / context-integration (dotnet) | 20 (0) | 0 (0) | 2 (0) | 1.6 | 30 |
| Channels (broker runtime e2e) / channels-e2e (dotnet) | 7 (0) | 0 (0) | 2 (0) | 4.2 | 28 |
| Context integration (runtime e2e) / context-integration (node) | 20 (0) | 0 (0) | 2 (0) | 1.4 | 28 |
| OIDC auth — Elixir/Phoenix (full-compose runtime e2e) / elixir-oidc-compose-e2e | 10 (0) | 0 (0) | 2 (0) | 2.2 | 24 |
| Context integration (runtime e2e) / context-integration (python) | 20 (0) | 0 (0) | 2 (0) | 1.2 | 24 |
| Phoenix / LiveView UI smoke (runtime e2e) / embed-react-runtime | 7 (0) | 0 (0) | 2 (0) | 3.2 | 22 |
| Generated Feliz build / feliz-build | 7 (0) | 0 (0) | 2 (0) | 3.2 | 22 |
| Generated Svelte build / svelte build (every example × pack) | 7 (0) | 0 (0) | 2 (0) | 2.9 | 22 |
| Behavioral e2e — Elixir (plain Ecto/Phoenix) / behavioral-elixir-shared | 7 (1) | 0 (0) | 2 (1) | 3.2 | 21 |
| Channels (broker runtime e2e) / channels-e2e (python) | 7 (0) | 0 (0) | 2 (0) | 3.0 | 21 |
| Phoenix / LiveView UI smoke (runtime e2e) / phoenix-ui-e2e | 7 (0) | 0 (0) | 2 (0) | 2.9 | 20 |
| API call (typed in-system call runtime e2e) / api-call-e2e (caller=java) | 7 (0) | 0 (0) | 2 (0) | 2.5 | 17 |
| Generated Angular build / angular build (selected cases × packs) | 7 (1) | 0 (0) | 2 (1) | 2.4 | 17 |
| Channels (broker runtime e2e) / channels-e2e (dotnet-dapper) | 7 (0) | 0 (0) | 2 (0) | 2.2 | 16 |
| Migration evolution (runtime e2e) / migration-evolution-e2e (elixir) | 3 (0) | 0 (0) | 2 (0) | 5.0 | 15 |
| API call (typed in-system call runtime e2e) / api-call-e2e (caller=elixir) | 7 (0) | 0 (0) | 2 (0) | 2.1 | 15 |
| Java OIDC auth (runtime e2e) / java-oidc-e2e | 7 (0) | 0 (0) | 2 (0) | 2.1 | 14 |
| .NET OIDC auth (runtime e2e) / dotnet-oidc-e2e | 7 (0) | 0 (0) | 2 (0) | 1.8 | 13 |
| Generated Vue build / vue build (selected cases × packs) | 7 (0) | 0 (0) | 2 (0) | 1.8 | 13 |
| Behavioral UI e2e — Vue (headless, no docker) / behavioral-ui-vue | 7 (1) | 0 (0) | 2 (0) | 1.7 | 13 |
| Generated Angular e2e / angular-scaffold × spartanNg@v1 | 7 (0) | 0 (0) | 2 (0) | 1.6 | 12 |
| Elixir / Vanilla VO wire round-trip (runtime e2e) / vanilla-vo-e2e | 7 (0) | 0 (0) | 2 (0) | 1.6 | 11 |
| Migration evolution (runtime e2e) / migration-evolution-e2e (java) | 3 (0) | 0 (0) | 2 (0) | 3.9 | 11 |
| API call (typed in-system call runtime e2e) / api-call-e2e (caller=dotnet) | 7 (0) | 0 (0) | 2 (0) | 1.5 | 11 |
| Generated Angular e2e / angular-scaffold × primeng@v1 | 7 (0) | 0 (0) | 2 (0) | 1.6 | 11 |
| Lint GitHub Actions workflows / workflow-lint | 6 (0) | 41 (0) | 0 (0) | 0.2 | 11 |
| API call (typed in-system call runtime e2e) / api-call-e2e (caller=python) | 7 (0) | 0 (0) | 2 (0) | 1.4 | 10 |
| Generated Angular e2e / angular-scaffold × angularMaterial@v1 | 7 (0) | 0 (0) | 2 (0) | 1.4 | 10 |
| Java observability e2e / java-obs-e2e | 7 (0) | 0 (0) | 2 (0) | 1.4 | 10 |
| Generated Vue e2e / vue-showcase × shadcnVue@v1 | 7 (0) | 0 (0) | 2 (0) | 1.2 | 10 |
| Elixir / Vanilla runtime e2e (observability) / vanilla-obs-e2e | 7 (0) | 0 (0) | 2 (0) | 1.3 | 10 |
| .NET observability events (runtime e2e) / dotnet-obs-e2e | 7 (0) | 0 (0) | 2 (0) | 1.4 | 10 |
| Python OIDC auth (runtime e2e) / python-oidc-e2e | 7 (0) | 0 (0) | 2 (0) | 1.3 | 9 |
| Generated Svelte e2e / svelte-shop × flowbite@v1 | 7 (0) | 0 (0) | 2 (0) | 1.3 | 9 |
| Generated Svelte e2e / svelte-shop × shadcnSvelte@v1 | 7 (0) | 0 (0) | 2 (0) | 1.1 | 9 |
| Timer single-fire (runtime e2e) / timer-e2e (java) | 3 (0) | 0 (0) | 2 (0) | 2.7 | 9 |
| Python observability e2e / python-obs-e2e | 7 (0) | 0 (0) | 2 (0) | 1.1 | 8 |
| Generated Vue e2e / vue-showcase × vuetify@v3 | 7 (0) | 0 (0) | 2 (0) | 1.2 | 8 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (elixir) | 3 (0) | 0 (0) | 2 (0) | 2.7 | 8 |
| Migration evolution (runtime e2e) / migration-evolution-e2e (dotnet) | 3 (0) | 0 (0) | 2 (0) | 2.4 | 7 |
| Timer single-fire (runtime e2e) / timer-e2e (elixir) | 3 (1) | 0 (0) | 2 (0) | 2.8 | 7 |
| Migration evolution (runtime e2e) / migration-evolution-e2e (dapper) | 3 (0) | 0 (0) | 2 (0) | 2.4 | 7 |
| Timer single-fire (runtime e2e) / timer-e2e (python) | 3 (0) | 0 (0) | 2 (0) | 2.1 | 6 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (java) | 3 (0) | 0 (0) | 2 (0) | 2.0 | 6 |
| Timer single-fire (runtime e2e) / timer-e2e (dotnet) | 3 (0) | 0 (0) | 2 (0) | 1.9 | 6 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (elixir / flat) | 3 (0) | 0 (0) | 2 (0) | 1.7 | 6 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (dotnet) | 3 (0) | 0 (0) | 2 (0) | 1.8 | 5 |
| Migration evolution (runtime e2e) / migration-evolution-e2e (python) | 3 (0) | 0 (0) | 2 (0) | 1.7 | 5 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (java / flat) | 3 (0) | 0 (0) | 2 (0) | 1.6 | 5 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (dotnet-dapper) | 3 (0) | 0 (0) | 2 (0) | 1.4 | 4 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (dotnet / flat) | 3 (0) | 0 (0) | 2 (0) | 1.4 | 4 |
| Kubernetes cluster e2e (kind) / k8s-smoke (java) | 1 (0) | 0 (0) | 2 (1) | 3.7 | 4 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (python) | 3 (0) | 0 (0) | 2 (0) | 1.2 | 4 |
| Tenancy isolation (runtime e2e) / tenancy-e2e (python / flat) | 3 (0) | 0 (0) | 2 (0) | 1.1 | 3 |
| Kubernetes cluster e2e (kind) / k8s-smoke (phoenix-vanilla) | 1 (0) | 0 (0) | 2 (1) | 3.1 | 3 |
| Kubernetes cluster e2e (kind) / k8s-smoke (hono) | 1 (0) | 0 (0) | 2 (0) | 2.4 | 2 |
| Kubernetes cluster e2e (kind) / k8s-smoke (python) | 1 (0) | 0 (0) | 2 (0) | 2.3 | 2 |
| Kubernetes cluster e2e (kind) / k8s-smoke (dotnet) | 1 (0) | 0 (0) | 2 (0) | 2.1 | 2 |
| SAST over generated auth + tenancy / sast | 0 (0) | 0 (0) | 3 (2) | - | 0 |
| Tests + coverage / coverage (nightly) | 0 (0) | 0 (0) | 2 (2) | - | 0 |
| Tests + coverage / coverage census (live issue state, nightly) | 0 (0) | 0 (0) | 3 (1) | - | 0 |
| Cleanup old workflow artifacts / cleanup | 0 (0) | 0 (0) | 3 (0) | - | 0 |
| PR gate watchdog / watchdog | 0 (0) | 0 (0) | 9 (0) | - | 0 |
| Lifecycle / chaos (runtime e2e) / lifecycle-e2e (dotnet) | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Lifecycle / chaos (runtime e2e) / lifecycle-e2e (java) | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Lifecycle / chaos (runtime e2e) / lifecycle-e2e (dotnet:dapper) | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Lifecycle / chaos (runtime e2e) / lifecycle-e2e (elixir) | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Lifecycle / chaos (runtime e2e) / lifecycle-e2e (node:mikroorm) | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Lifecycle / chaos (runtime e2e) / lifecycle-e2e (python) | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Conformance full (nightly) / full | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Schemathesis contract fuzzing / fuzz (java) | 0 (0) | 0 (0) | 2 (2) | - | 0 |
| Schemathesis contract fuzzing / fuzz (python) | 0 (0) | 0 (0) | 2 (2) | - | 0 |
| Schemathesis contract fuzzing / fuzz (elixir) | 0 (0) | 0 (0) | 2 (2) | - | 0 |
| Schemathesis contract fuzzing / fuzz (node) | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Schemathesis contract fuzzing / fuzz (dotnet) | 0 (0) | 0 (0) | 2 (2) | - | 0 |
| Cross-backend response differential (report-only) / differential | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated size + boot budget / budget × bundle:vue/vuetify | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated size + boot budget / budget × bundle:react/mantine | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated size + boot budget / budget × bundle:svelte/flowbite | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated size + boot budget / budget × boot:java | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated size + boot budget / budget × boot:node | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated size + boot budget / budget × boot:elixir | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated size + boot budget / budget × boot:dotnet | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated size + boot budget / budget × boot:python | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated size + boot budget / budget × bundle:angular/primeng | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Conformance gate and attack sweep (nightly) / conformance-attack | 0 (0) | 0 (0) | 2 (1) | - | 0 |
| Shell parity e2e / shell landmarks — feliz | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Shell parity e2e / shell landmarks — heex | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Shell parity e2e / shell landmarks — spa | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Shell parity e2e / shell landmarks — flutter | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × shadcn@v4 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × spartanNg@v1 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × mui@v7 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × angularMaterial@v1 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × feliz | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × shadcnSvelte@v1 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × vuetify@v3 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × flowbite@v1 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × mantine@v9 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × shadcnVue@v1 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × primeng@v1 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Generated a11y (axe-core) / axe × chakra@v3 | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Frontend full-stack e2e (nightly, no docker) / flutter → real Hono backend | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Frontend full-stack e2e (nightly, no docker) / angular → real Hono backend | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Frontend full-stack e2e (nightly, no docker) / svelte → real Hono backend | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Frontend full-stack e2e (nightly, no docker) / feliz → real Hono backend | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Frontend full-stack e2e (nightly, no docker) / vue → real Hono backend | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Frontend full-stack e2e (nightly, no docker) / feliz-auth → real Hono backend | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Frontend full-stack e2e (nightly, no docker) / flutter-auth → real Hono backend | 0 (0) | 0 (0) | 2 (2) | - | 0 |
| Playground e2e / e2e | 0 (0) | 0 (0) | 2 (2) | - | 0 |
| Flake budget (per-leg pass rates) / census-catches | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Flake budget (per-leg pass rates) / budget | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Cancel dead merge-queue runs / sweep | 0 (0) | 0 (0) | 9 (0) | - | 0 |
| PR gate / pr-gate-sweep | 0 (0) | 0 (0) | 8 (0) | - | 0 |
| Behavioral e2e — node/Hono (MikroORM) / behavioral-mikroorm | 0 (0) | 0 (0) | 8 (5) | - | 0 |
| Pairwise combination corpus / schema-load oracle (psql the emitted chain) | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Pairwise combination corpus / compile oracle (java) | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Pairwise combination corpus / compile oracle (dotnet) | 0 (0) | 0 (0) | 2 (0) | - | 0 |
| Pairwise combination corpus / compile oracle (python) | 0 (0) | 0 (0) | 2 (2) | - | 0 |
| Pairwise combination corpus / compile oracle (elixir) | 0 (0) | 0 (0) | 2 (2) | - | 0 |
| First user (runtime e2e) / first-user-e2e | 0 (0) | 0 (0) | 1 (0) | - | 0 |
