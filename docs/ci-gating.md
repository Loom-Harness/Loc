# CI gating — what runs where, and how `main` stays green

Why this exists: agents landed several breakages on `main` that no PR check
could have caught, because the gates that *would* have caught them don't gate
PRs. This documents the tiers and the merge queue that closes it without
making every push slower.

> **Status (2026-09-07): the merge queue is LIVE.** The repo is public and
> organization-owned (`Loom-Harness/Loc`), which is what GitHub gates merge
> queues on — public tenant repos qualify on every plan, Free included — and the
> queue is switched on for `main`. `merge_group` runs now fire the heavy tier
> against the rebased candidate. **What changed on this date was the repo
> SETTING, not the ownership:** the oldest `merge_group` runs the Actions API
> will page to are all one burst created `2026-09-07T11:59:41Z` (#2786's first
> group), with nothing older — measure it again with
> `list_workflow_runs --event merge_group` and walk to the last page. When the repo became
> tenant-owned is NOT established here.  A transfer demonstrably happened at some
> point — `git push` still prints `remote: This repository moved` and redirects
> `lemmit/Loc` → `Loom-Harness/Loc` — but that redirect is permanent and
> carries no date, and `created_at` survives a transfer, so neither "it moved
> on 2026-09-07" nor "it was tenant-owned all along" is supportable from here.
> An earlier draft of this doc asserted the former; it is withdrawn rather
> than restated in the opposite direction. The sections below that were written while
> the queue was off are kept as the design record and marked **[historical]**.

## The failure mode

This section is the **original problem statement** — the shape of the hole the
tiers, `pr-gate` and the merge queue were built to close. It is kept because
the reasoning still explains why each mechanism exists; see the per-point notes
for where it stands today.

Branch protection required only **`tests-passed`** (the fast vitest rollup).
Every heavy gate — the runtime/boot e2e suites, the deploy build — was a
*non-required* check. Three consequences:

1. **Some heavy gates did not run on a PR by default.** `tenancy-e2e`,
   `channels-e2e`, `api-call-e2e`, `migration-evolution-e2e`,
   `phoenix-ui-e2e`, and the two *compose* OIDC legs (`elixir-oidc-e2e`,
   `auth-oidc-compose-e2e`) triggered on `push: [main]` only. Whatever they
   caught, they caught *after* merge — on `main`, where it sat red. (Each
   also accepted a per-PR **label** trigger as a manual escape hatch, but
   that is opt-in, so the default was still post-merge.)

   **As of 2026-10-05 every one of them gates before the merge** — per-PR, in
   the merge queue, or both; see "The never-gating legs, re-measured
   (2026-10-05)" below. Since 2026-10-20 nothing re-tests on `push: main` at
   all — see "Post-merge net" below.

   This bucket used to be much larger. Promoted out of it, each now carrying a
   `pull_request:` trigger with a narrow `paths:` block, the literal draft
   guard and PR-aware concurrency: the cross-backend `behavioral-e2e-*` legs
   and the `pages` build (earlier), then wave G1 of
   [`docs/new-plan/verification-waves-2026-09.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/verification-waves-2026-09.md)
   — the five `*-obs-e2e`, the four *native* `*-oidc-e2e`
   (`hono`/`python`/`java`/`dotnet`), the four `generated-{react,vue,svelte,angular}-e2e`
   SPA smokes (their first `pull_request:` trigger ever), and
   `elixir-vanilla-vo-e2e`. A promotion is nothing more than that trigger:
   `scripts/pr-gate.mjs` fails `pr-gate` on any non-passing check run on the
   head SHA, so a gate becomes binding the moment it can produce one. Read the
   trigger block in the workflow file for the exact paths — this doc does not
   restate them, and it does not restate job counts.

   **Closed by the queue, for this bucket:** every one of them also fires
   on `merge_group`, so they gate the rebased candidate *before* it lands
   rather than reporting on a `main` that is already red. What remains is
   that they stay invisible on the PR itself — you find out at the queue,
   not at the push.
2. **A red heavy gate doesn't block anything.** A gate can be broken (even
   unparseable) and still merge green. `behavioral-e2e-dapper.yml` had an
   unquoted colon in its `name:`, was a permanent `startup_failure`, and stayed
   red across 100% of recent `main` pushes — unnoticed, because it was *never*
   green, so there was no red-transition to alert on.
3. **A gate's `paths:` filter is a third, quieter switch.** Every heavy gate
   narrows itself to the files it thinks can break it. That list is written
   once, against whatever the test imported that day, and the test's
   dependencies then grow without it. The gate stays green and stays listed —
   and for a change confined to an unwatched dir it *never runs at all*, which
   is worse than a vacuous assertion because there is no assertion to inspect.

   Measured in #2397: **all 27 path-filtered gates omitted `src/macros/**` and
   `src/util/**`**; 26 omitted `src/language/**`, 23 `src/system/**`, 19
   `src/ir/**`. So a change to `src/macros/prelude.ts` — where the `timestamped`,
   `tenantOwned`, `optimisticallyConcurrent` and `tenantRegistry` capabilities are defined —
   triggered none of them, as did a change to `src/util/naming.ts` or
   `src/util/code-builder.ts`, both imported by every emitter on every backend.

   The rule now: **a workflow that runs a test which generates a project must
   watch every phase on the generation path** — `src/language/**` (parse),
   `src/macros/**` (expand), `src/ir/**` (lower/enrich/validate),
   `src/system/**` (compose) and `src/util/**` (the naming / code-builder /
   platform-axes leaves every emitter imports). Those five run for *every*
   backend, so no per-backend argument excuses one.
   `test/system/workflow-path-coverage.test.ts` derives "runs a test that
   generates a project" from the test's own transitive import closure (a
   workflow cannot fall out of scope by rearranging imports) and fails the fast
   suite on drift. The generator's shared seams (`_walker`, `_expr`,
   `_frontend`) are deliberately *not* required — they are genuinely
   per-target, and requiring them would produce the false positives that get a
   gate like this weakened into theatre.

`cancel-in-progress: true` on the `push:main` gates made it worse: a rapid
follow-up merge cancels the previous commit's heavy jobs, so a real failure
gets attributed to a later, innocent commit.

> **Every gate in every tier runs locally.** The workflow → local-command
> reverse index is [`docs/testing.md`](testing.md) → "Running any CI gate
> locally"; pushing a commit just to see a check's verdict burns the shared
> runner pool and is never necessary.

## The tiers

| Lane | What | Rule |
|---|---|---|
| **Per-PR, every push** (required) | `test.yml` (fast vitest ×8 shards + the corpus-census job; coverage is nightly-only) + lint + web-tsc → `tests-passed` (unfiltered on PRs); `langium-generated`; `workflow-lint`; the typecheck/compile gates for the reference pair (`hono-build`, `generated-react-build`, `corpus-build`'s node cell); `behavioral-e2e` (Hono on PGlite, daemonless) as the runtime canary; `pr-gate` (the aggregate verdict over everything that triggered) | Cheap, parallel, no docker/db. Catches most regressions with fast feedback. |
| **Per-PR, path-scoped** (binding via `pr-gate`) | The node runtime legs `behavioral-e2e-mikroorm` + `behavioral-ui-e2e` (`behavioral-e2e-mikroorm` fires only on `src/generator/typescript/emit/mikroorm.ts` and otherwise runs every 2 hours and nightly on `main`; `behavioral-ui-e2e` fires on `web/**`, the walker and the react emitters); `hono-obs-e2e`; `hono-oidc-e2e`; `generated-react-e2e`; `migration-evolution-e2e` (also in the queue); `tenancy-e2e`'s five `flat` cells; `pairwise`'s generation sweep and node compile cell (`compile-node`, kept out of the queue); the `pages` build (docs/web/src) | Docker/boot cost paid only by the PRs that can break them; when they fire, `pr-gate` makes them blocking. Each file's `paths:` block is the authority on *when*; their nightly run covers the rest (see "Post-merge net"). Every leg that exercises only a frozen target is in the next lane instead. |
| **Frozen-target legs** (per-PR only with `run-frozen`; nightly; never in the queue) | The .NET / Java / Python / Elixir build, corpus and behavioral legs (`{dotnet,java,python,elixir-vanilla}-build`, `corpus-elixir-build`, the frozen cells of `corpus-build`, `behavioral-e2e-{dotnet,java,python,elixir,dapper}`), the Vue / Svelte / Angular / Feliz / Flutter builds and SPA smokes, `behavioral-ui-vue-e2e`, `behavioral-heex-ui-e2e`, `phoenix-ui-e2e`, `elixir-vanilla-vo-e2e`, the `{dotnet,java,python,elixir-vanilla}-obs-e2e` and `{dotnet,java,python}-oidc-e2e` legs, `elixir-oidc-e2e` | A frozen target's output is locked in the fast suite, so these can fail only after a declared re-mint, which the nightly run checks. See "Frozen-target legs". |
| **Merge queue** (`merge_group`, runs once on the final candidate — **LIVE since 2026-09-07**) | The 13 wired gates (branch protection itself requires only `tests passed` + `pr-gate`): the cheap broad set over the combined tree (`tests passed`, langium drift, `build-generated-ts`, `corpus-build` (its node cell; the frozen cells skip), `generated-react-build`, `parity`, headless `behavioral-passed`), `migration-evolution-e2e` (its full-tree run; its per-PR block is path-scoped), plus the four gates the queue is the ONLY pre-merge run for unless a `run-*` label asks earlier (`tenancy-e2e` beyond its `flat` cells, `channels-e2e`, `api-call-e2e`, `auth-oidc-compose-e2e`) | Catches what per-PR CI structurally cannot: two PRs green apart, red together. Everything already binding per-PR is deliberately NOT required here — see "What the queue requires, and what it does not". |
| **Nightly / label** (unchanged) | `conformance-full`, `generated-a11y`, `frontend-fullstack-e2e`, `k8s-e2e`, and `conformance-attack-nightly` (no label; its `row-security` job is the tenant tests with `rowSecurity: on`) | Broad, slow, low churn — post-hoc is fine. |

Note: `generated-react-build` runs a **slice** on PRs and in the merge queue, and
the **full** example × pack Cartesian nightly on `main` (and on
`workflow_dispatch`); the frozen `generated-vue-build` and
`generated-angular-build` run the slice with `run-frozen` and the full sweep nightly. The queue exists to catch two PRs green apart and red
together; per-example or per-pack drift from an unrelated PR is rare and
cheap to fix the next morning, and the full React sweep alone was ~50
runner-minutes of every queue entry.

The playground suite is split the same way. `playground-e2e` (the whole
Playwright suite, including the network-gated bundle/boot specs) stays
nightly / `run-e2e`-label; `playground-e2e-no-network` runs the
network-free subset (workspace, history, builder, requirements, editor) on
every PR touching `web/**` or `src/**`, so file-management and builder
regressions are caught before merge.

## Post-merge net

Nothing re-tests on `push: main`. A merge-queue entry tests exactly the tree
that lands on `main` (squash merges, each group built on the ones ahead of
it), so a `push: main` run of a queue leg repeats a verdict already in hand.
At ~300 jobs a merge that repeat was the largest single consumer of the runner pool (2026-10-20:
49 workflow runs for one merged commit).

- **Queue legs** (`merge_group:`): gated in the queue; no post-merge run.
- **Per-PR legs outside the queue** (the docker/boot legs in the
  path-scoped tier above): a nightly `schedule:` run on `main`, staggered
  01:00–04:59 UTC. It carries no `paths:` filter, so it checks every such
  leg against the combined tree once a day. This is also what covers the
  `behavioral-e2e-mikroorm` and `multi-backend-e2e`, whose PR blocks are
  deliberately narrower than the generation path (`PR_TIER_DECLARED` in
  `workflow-path-coverage.test.ts`), and every frozen-target leg (next
  section).
- **`pages.yml`** keeps `push: main`, because that run *is* the deploy.
- **Live issue state** (test.yml `census-online`, nightly only): every issue a
  census or register leans on — the live fences, one
  `test/_helpers/live-fences/<NNNN>.txt` per issue, which the unsupported
  register's `mission`, the fakes coverage census's pending rows and every
  census waiver's `blockedBy` must name — is asked of GitHub. Per PR and in
  the queue the same references are checked offline against those files, so a queue
  verdict never depends on the network or on an unrelated issue closing.

The cost is detection latency for one class of break: two PRs that are green
apart and red together, in a leg the queue does not run, now surfaces at the
next nightly instead of about an hour after the second merge. Either way it
surfaces on `main`; `ci-red-alarm` opens the issue (one for the reference pair, one for frozen targets), and `flake-budget` reads
both the nightly runs and each queue leg's `merge_group` runs.

`merge-queue-readiness.test.ts` → "post-merge net" pins it: `push: main`
only on the deploy allowlist, and every per-PR leg outside the queue carries a
`schedule:` (or a reasoned `NO_NIGHTLY` entry).

## Frozen-target legs

A frozen target (`frozen` in `src/platform/target-facts.ts`) takes no new rendering,
and `test/system/frozen-output-lock-<k>.test.ts` hashes every frozen deployable's
generated tree in the fast suite. A leg that compiles or boots only frozen targets
can therefore go red only after a declared re-mint (`LOOM_FROZEN_OUTPUT_UPDATE=1`).
Those legs run

- on a PR carrying the `run-frozen` label (a re-mint of the lock does not wake them);
- nightly on `main`, and on `workflow_dispatch`.

They never run in the merge queue, so the nightly run is what checks a re-mint. A frozen leg that the PR does not trigger is a
skipped job, which `pr-gate` treats as passing.

Mechanism: each frozen workflow's first job, `frozen-scope`, calls the reusable
`frozen-scope.yml`, which runs `scripts/frozen-scope.mjs` (`decide()`); every other
job `needs: frozen-scope` and runs only on `needs.frozen-scope.outputs.run == 'true'`.
The scope job keeps the draft gate, so drafts still run nothing. A mixed workflow
(`corpus-build`) scopes only its frozen cells and keeps its node cell on the normal
per-PR and queue path. `test/system/frozen-scope.test.ts` pins the decision and that
every frozen workflow carries the scope job; add a new frozen leg to its list.

**Mixed matrices.** A workflow whose matrix spans every backend (`api-call-e2e`,
`channels-e2e`, `tenancy-e2e`, `migration-evolution-e2e`, `timer-e2e`) cannot be
skipped whole, so its `cells` job runs `scripts/ci-cells.mjs`: the node cells keep the
workflow's own tier (queue, per-PR paths or `run-*` label) and every frozen-backend
cell (`"frozen": true` in the job's `CELLS` list) is selected only when `decide()`
says so. The matrix jobs read the result with `fromJSON(needs.cells.outputs.…)`, and
the `-passed` rollup needs `cells`. These workflows carry a nightly `schedule:`. A frozen cell in a queue workflow's matrix is refused by
`test/system/frozen-scope.test.ts`. `conformance-parity` stays in the queue with its
Java image: it compares all five backends in one job, so it cannot drop one cell.

## Java builds resolve through a Central mirror

Maven Central answers `429` under load, and the plugin portal redirects plugin
artifacts back to it; a rate-limited build fails a Java leg for a cause unrelated to
the change. Every CI leg that builds a generated Java project resolves through
Google's Central mirror (`scripts/gradle-central-mirror.init.gradle.kts`): the mirror
is the first repository and the build's own repositories stay behind it, so a mirror
outage degrades to Central instead of failing the build.

- **Host Gradle** — the composite action `.github/actions/gradle-mirror` installs the
  init script into `~/.gradle/init.d/` and caches `~/.gradle/caches`, keyed on
  `src/generator/java/emit/program.ts` (the file that emits the build files); a job
  that already caches Gradle passes `cache: 'false'`.
- **Docker builds** — the emitted Dockerfile's `gradle --no-daemon` runs inside the
  image, so the action exports `LOOM_E2E_GRADLE_INIT` and the harness that builds the
  image calls `applyGradleMirror(dir)` (`scripts/gradle-mirror.mjs`): the init script
  travels in the existing `certs/` build-context directory and each gradle call gets
  `-I`. The generated output is unchanged. The `gradle:9-jdk25` container of
  `api-call-e2e` reads it from the `init.d` of its mounted Gradle home.

`test/system/gradle-mirror.test.ts` pins that the rewrite reaches every gradle call
the emitter writes. A new workflow that builds Java adds the action after its Gradle
setup step.

## The never-gating legs, re-measured (2026-10-05)

Wave C3 packet 3e's row: every runtime leg runs before the merge — per-PR, in
the merge queue, or both — or carries a dated reason for staying out. Every
number below came from the Actions REST API on 2026-10-05; the method is
stated so the next re-measure can repeat it rather than trust it.

**Method.** Flake budget: `scripts/flake-budget.mjs` (first-attempt pass rate
over the last 20 completed `main` runs, budget 80 %, retry-masked at 2
re-run greens). Runner cost: for each workflow, its last 10 completed
non-skipped runs (`push` on `main`, or `merge_group`), every non-skipped job's
`completed_at − started_at`, summed per run (median reported). Queue entry
cost: every workflow run on each of the last 10 `merge_group` head SHAs, jobs
and runner-minutes summed, wall = first run created → last job completed.

| leg | flake budget (1st try, last 20 `main`) | cost a firing (median) | decision |
|---|---|---|---|
| `phoenix-ui-e2e` | **30/30** first-attempt (#2718 closed 2026-09-09) | 2 jobs, 4.4 runner-min, ~2.2 min each | **per-PR, path-scoped** — same blast radius as `behavioral-heex-ui-e2e` (elixir tree, shared seams, the two HEEx packs); not in the queue (a per-PR-binding leg's queue run is a re-run) |
| `channels-e2e` | 20/20 | 18 jobs, 34.4 runner-min, 1.3–3.3 min each | **merge queue** for its node cells (`merge_group:` + `channels-e2e-passed`); the python/.NET/Java/Elixir cells run on `run-frozen` and nightly ("Frozen-target legs"). A per-PR block carrying the generation path would fire all 18 cells on every `src/ir/**` push; in the queue it adds ~7 % to an entry's cost and nothing to its wall time |
| `api-call-e2e` | 20/20 | 5 jobs, 9.0 runner-min, 1.4–2.4 min each | **merge queue** for the node cell (`merge_group:` + `api-call-e2e-passed`), same argument at a quarter of the size; the four frozen caller cells follow "Frozen-target legs" |
| `tenancy-e2e` `flat` cells | 20/20 (workflow) | 5 jobs, ~7 runner-min, 1.0–1.9 min each | **per-PR, path-scoped** (job `tenancy-e2e-flat`, draft guard); the other cells stay label + queue (job `tenancy-e2e`), one rollup over both |
| `migration-evolution-e2e` | 20/20 | 5 cells + rollup, 9.8 runner-min, 1.2–3.0 min each | **per-PR, path-scoped AND still in the queue** — the 35-minute figure the deferral cited is the job's cap, not its cost; the queue run stays as the full-tree net behind a path-scoped PR block |
| `playground-e2e` | 20/20 | — | **stays out (dated waiver, 2026-10-05)**: its bundle/boot specs ride esm.sh / jsdelivr / npm availability, so a CDN outage would eject queue entries or red unrelated PRs; the network-free half (`playground-e2e-no-network`) gates every PR |

A merge-queue entry today: **~309 jobs, ~514 runner-minutes, wall median 22.6
min (p90 26.4)**, its critical path the corpus compile gates (~22 min). Adding
`channels-e2e` and `api-call-e2e` puts 23 jobs / ~43 runner-minutes (+8 %) on
an entry; every added job is shorter than that critical path.

**The exit metric is enforced, not asserted.** No runtime leg is
post-merge-only: every one runs per-PR, in the queue, or both, and
`merge-queue-readiness.test.ts` → "post-merge net" pins the shape that
replaced the old `push: main` re-runs (see "Post-merge net").

**Kept out, with dated reasons (2026-10-05):**

- **The Schemathesis elixir cell BINDS (2026-10-11).** It was a discovery
  cell (`continue-on-error`) on the 2026-10-05 measurement — **32 failures and
  30 errors over 29 operations** on nightly run 37301241323. Triaged locally
  (wave C3F packet F8), most of that was the harness: an unpinned
  `jsonschema-rs` ≥ 0.56 crashed the fuzzer on every parameterised operation
  on ALL five legs (now pinned beside schemathesis, and an untestable
  operation is a finding `<op>::error:<type>`), and `--url` dropped phoenix's
  relative `servers: /api`, so the leg fuzzed the LiveView pages. The real
  defects — an unresolvable value-object `$ref`, a keep-alive body-parser
  desync, unchecked find params — are fixed in `src/generator/elixir/**`.
  After: **5 findings, all waived (W8 ×3, W37, W38 for F35 → M-T6.89), 0
  errors, 29/29 operations tested**; the other four re-run clean with the pin.
  `discovery: true` and `continue-on-error` are gone. Nightly-only, so it is
  outside the `push: main` ratchet above.
- **The per-backend npm legs are not collapsed (A7).** Measured: 51 of the
  112 `test*` scripts are per-backend variants. The runtime features they
  serve are already ONE matrix workflow each (`tenancy-e2e` 18 cells,
  `channels-e2e` 17, `email-e2e`/`migration-evolution-e2e`/`schemathesis`
  5 each), so a new backend cell is one matrix row in one file today, and a
  new corpus feature is one `<id>.corpus.json` manifest row for all five compile legs. What
  remains per backend is the boot harness — one `test/e2e/*-<backend>.test.ts`
  per backend with genuinely different boot mechanics, each with its script.
  Folding those into parameterised scripts is a `test/e2e/**` + `package.json`
  refactor, and its pr-gate payoff measures as nil: the cycle is bounded by
  `corpus × tsc` (~22 min), which no npm-script collapse touches. The five
  `*-obs-e2e` and four native `*-oidc-e2e` stay separate files on purpose —
  `paths:` is per workflow, and a merged file would wake every backend's boot
  on any one backend's change.

**B7 — javac now runs `-Xlint:all -Werror` in both java compile legs**
(`java-build.yml` and `corpus-build.yml`'s `corpus × java`), through
`test/e2e/support/java-werror.init.gradle` (an init script, so the GATE is
strict while a user's generated `build.gradle.kts` is not forced onto
`-Werror`). Measured first on all 37 java-build fixtures: four lint classes,
each fixed at its emitter — `serial` (the six emitted exception classes —
both `DomainException` variants — and the api-client's `RemoteCallException`
get a `serialVersionUID`), `try` (the
unreferenced execution-frame and OTel-scope resources became Java 22 unnamed
`_` resources), `deprecation` (Jackson 3 `asText()`/`isTextual()` →
`asString()`/`isString()`, which the 3.1.4 jar compiles the old names down
to) and `rawtypes` (swagger-core's raw `Schema.getProperties()`, suppressed on
the one method that must spell it). After: 37/37 fixtures and 95/95 corpus
features clean under `-Werror` (JDK 25, Gradle 9.7.1, run locally before the
wiring). `test/system/java-compile-strictness.test.ts` pins the install step
in both workflows and the script's two flags.

**pr-gate cycle time.** *Before* (this head's base, last 22 merged PRs whose
final `pr-gate` was `success`): cycle = first check-run start on the PR's
final head SHA → that SHA's last `pr-gate` check-run completion — **median
24.5 min, p90 45.3 min**; tail = last non-`pr-gate` check completion → the
`pr-gate` verdict — median 0.4 min, p90 1.3 min. The slowest single check on
a broad PR is `corpus × tsc (Hono/node)` at 17–23 min, and every leg this
packet added per-PR is under 3.3 min a job. *After* is measured the same way
over the first 20 PRs merged once this lands, plus the queue-entry figures
above re-taken over the first 10 merge groups that carry `channels-e2e`;
the result goes in the wave log, and a cycle p90 above ~45 min under load is
the revert signal for `migration-evolution-e2e`'s per-PR block.

## The `pr-gate` check — still the per-PR aggregate

> **Superseded premise, 2026-09-07.** This section used to open with "GitHub
> offers merge queues only on organization-owned repositories, so while this
> repo lives under a personal account the queue cannot be switched on." The
> repo was transferred to the **Loom-Harness** organization that day and the
> merge queue is now enforced (a direct merge is refused with
> *"405 — Changes must be made through the merge queue"*). `pr-gate` is not
> obsolete — it is the thing that makes each PR's own head green, and that is
> what the trim below actually rests on (NOT on the queue's "Require all queue
> entries to pass required checks" setting, which is currently **off**; see
> the runbook).

Plain required-status-checks still can't substitute for `pr-gate` per-PR,
because **every PR workflow here is path-filtered**: a required check that
gets path-skipped never reports, and the PR blocks on "Expected — waiting for
status" forever. A docs-only PR would strand on all of them.

`pr-gate.yml` was the answer to that, and it still earns its place now that
the queue is on: it is the **per-PR** verdict, computed in seconds, over
whatever actually triggered on your head SHA. The queue gates the *rebased
combination*; `pr-gate` gates *your branch* before you get there, so you
learn about a red check without spending a queue slot on it. One aggregate
check that branch protection can require safely. It is **event-driven** (v2):
the v1 design was a single long-polling job, and under real load it fed on itself —
each open PR's gate parked a runner slot while polling (six parked gates ≈ a
third of the ~20-slot pool), starving the very jobs it waited for until its
timeout fired and needed a manual label re-arm. v2 waits in exactly one place,
and only when waiting is cheap:

- It triggers on the `pull_request` events (including `labeled` — `run-*`
  heavy runs join the set — and `ready_for_review`, which fires the
  draft-gated fan-out), on `merge_group`, **and on `workflow_run: completed`
  of every other workflow**, so each completion re-evaluates the gate.
- Each evaluation is seconds: `scripts/pr-gate.mjs` reads the head SHA's
  check runs once and **posts a check run named `pr-gate`** via the Checks
  API (workflow_run-triggered jobs don't surface in the PR checks UI, so the
  job is `pr-gate-eval` and the canonical name rides the posted check). Any
  triggered red → `failure` with culprits named (fail-fast); checks still
  running → `in_progress` (blocks merge without claiming failure); all
  triggered checks green → `success`. A path-skipped workflow never appears
  on the SHA, so it's OK by construction.
- Zero other checks reporting **blocks** — `test.yml` runs unfiltered on PRs
  precisely so at least one check always comes; pending is *never* green.
- **An evaluation that finds the SHA near-green does not exit — it watches the
  tail.** This is the whole liveness story, and the next section is the
  measurement it rests on. `shouldWatchTail` arms when ≤8 checks are
  outstanding, none has failed, and at least one has already reported; the run
  then re-reads the SHA every 30s for up to 15 minutes, publishing every change
  and stopping at the first terminal verdict. The gate therefore never depends
  on a *specific* future dispatch — only on the one it is already running in.
  Cost is bounded by the SHA-keyed concurrency group (one watcher per SHA) and
  by the budget; median observed tail is ~1 minute.

**Green check runs are not yet a green SHA.** GitHub creates a job's check run only once
its `needs` have finished, so between a small first job and the real ones behind it a
workflow shows nothing pending. Before the answer may be success, `pr-gate` therefore
waits until every other workflow run on the SHA has finished, and then reads the check
runs once more (`readSnapshot` in `scripts/pr-gate.mjs`).

### Why the gate parked, measured once (2026-09-10)

Seven PRs in ten days offered contradictory explanations for one symptom — a
fully green PR whose merge is refused with *"Required status check `pr-gate` is
expected"*, which is what GitHub says when the required check sits at
`in_progress`. The measurement below replaced all of them; **do not add a new
theory to this section without re-measuring the same way.**

The method: list this workflow's runs **unfiltered**
(`/actions/workflows/pr-gate.yml/runs?created=<window>`) and match on time. Do
not filter by branch — a `workflow_run`-triggered run is attributed to the
repository's **default branch**, so a listing filtered to a PR branch returns
only the one `pull_request`-event run and structurally cannot see an evaluation
(F65 in [`docs/audits/2026-09-09-verification-fleet-plan.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/2026-09-09-verification-fleet-plan.md)).

**Which earlier work that does and does not indict.** F65 is a true statement
about branch-filtered listings in general; it is **not** true of #2835, whose
#2819 diagnosis listed `event=workflow_run` runs unfiltered and read them
correctly. Its table — last evaluation created 05:48:26, last check completed
05:49:10, *"evaluations created after: none"* — is the same observation this
census reproduces at scale, and its conclusion ("this was delivery, not a
missing name") was right. **#2835 was right on the mechanism and incomplete on
coverage**: the sweep it built maps `/pulls?state=open` to head SHAs, so a
`gh-readonly-queue/**` head is structurally invisible to it, and its own
motivating case — the pr-2738 group, 42 minutes all-green, merged 30 seconds
after one manual re-run — is exactly the case that sweep cannot reach. The tail
watch is what closes that half.

| what was measured | result |
|---|---|
| eligible completions vs evaluations, 2026-09-10T10:00–16:00Z | 178 completions of listed workflows on non-`main` branches → 172 `PR gate` runs; **13 completions produced no run at all** — not cancelled, not skipped: never created |
| the shape of the drops | multi-minute windows, not isolated events (14:09–14:18, 15:22–15:31, 15:56–15:58). **9 of the 13 were on `gh-readonly-queue/**` refs**, against 71 of the 178 completions (40%) — over-represented, though n=13 is too small to call it more than that |
| parks, last 30 merged PRs | of 22 whose gate never went red first, **10 parked ≥5 min fully green**; #2846 14 min, #2845 43 min, #2819 46 min, #2674 58 min |
| each park's cause | exactly one missing dispatch. #2819: last check completed 05:49:11Z, last evaluation created 05:48:26Z, **zero `PR gate` runs repo-wide until 06:35:29Z** — one eligible completion in that window, no run for it |
| tail size at the last delivered evaluation | outstanding checks: median 1, max 7. Minutes from it to the last completion: median 1.2, 9 of 10 within 5, max 16.9 |
| the cancellation theory (#2822) | **not the cause.** 479 of 759 `workflow_run` evaluations in 21 hours are still `cancelled` after `cancel-in-progress: false` — GitHub evicts a superseded *pending* run regardless of the flag — but a sample of 15 had **zero jobs**: they cost no runner, and the newest arrival, which is the tail one, is never the evicted one |
| the read-after-write race theory | **not the cause.** An evaluation dispatched *by* a completion reads the check-runs API strictly after it |
| the cron | six consecutive `schedule` runs gapped 2.0, 4.5, 4.6, 4.5 and 3.6 hours against a `*/15` request |

So there is **one** mechanism: `workflow_run` delivery drops ~7% of dispatches,
and a drop on a SHA's *last* completion leaves nobody to re-evaluate it. The
tail watch is the remedy, and it is mutation-proved in
`test/system/pr-gate.test.ts` — the CONTROL arm replays #2819's timeline through
the pre-fix code path and shows the only verdict ever published is
`in_progress`.

Two claims this measurement **deleted** rather than qualified:

- *"Re-running a red check to green does not re-evaluate the gate — the
  dispatch does fire but no verdict reaches the head SHA."* Both halves were
  wrong. On #2773 the re-run of `Behavioral e2e — Java` completed at 14:41:09Z
  and the repo-wide `PR gate` run list has **no run** between 14:38:40Z and
  14:43:27Z. The dispatch did not fire. There is no separate red-check-re-run
  hole; it is the same dropped tail dispatch.
- *"NOTHING here cancels"* — `pr-gate.yml`'s concurrency block, after #2822.
  Cancellation of *pending* runs is routine, unaffected by the flag, and
  harmless (see the table). Note this section never made that claim: #2835
  already recorded that cancellations do not go to zero and that the metric to
  read is parked groups, not cancel counts. It was the workflow comment that
  overstated it.

**The tail watch is also the in-queue backstop**, which nothing else is. A
merge-queue head receives evaluations on the same two paths a PR head does —
the `merge_group: checks_requested` arm when the group forms, and
`workflow_run` completions from inside the group (`branches-ignore` lists only
`main`, deliberately) — and the single-SHA path in `scripts/pr-gate.mjs` is
shared, so a queue head arms and runs the watch identically, bounded to one
watcher per SHA by the same SHA-keyed concurrency group.

**A watch never ends on a near-green SHA without a successor.** The watch has a
15-minute budget and a SHA's last check can outlive it; the dispatch for that
last completion is then the only thing left to re-evaluate the SHA, and it is
not always delivered. Measured on a merge-queue head (`b1fec757`,
2026-12-17): the watch armed by the 07:07:01Z completion spent its budget at
07:36:48Z with `test (corpus censuses)` still running; that check finished at
07:43:57Z and no `PR gate` run was ever created for its completion, so the
queue head sat at `in_progress` until a hand re-run at 08:11Z. Concurrency was
not involved (nothing cancels a running evaluation, and the one run created
nearby was a pending run of another SHA's group), and neither was the
skipped-completion guard (every completion on that SHA was `success`). So a
watch whose budget runs out on a still-near-green, failure-free SHA dispatches
its successor with `workflow_dispatch` (inputs `head_sha`, `generation`) — an
API call that creates the run, outside the event stream that drops. The
successor joins the same per-SHA concurrency group, so it starts when the
watcher exits. A chain makes at most `HANDOFF_MAX` (3) hand-offs, enough for
the longest leg; a delivered completion starts a fresh chain.

**Every completion is evaluated**, `skipped` ones included: a skipped run's
check runs can still move the verdict (they retire a superseded suite's
cancelled corpse), and the saving from skipping them was 2 of 462 `PR gate`
runs in the same window.

**The reconcilers reach the queue.** The sweep (a `pr-gate.yml` job on a
throttled share of `workflow_run` events) and the watchdog
(`pr-gate-watchdog.yml`, on a cron) both visit every open PR head and every
live merge-group head (`git/matching-refs/heads/gh-readonly-queue/`). The
watchdog posts only where every check has finished (or one has failed) and the
published `pr-gate` disagrees; a head with checks still running is left to the
event path and the watch. Its cron is a request, not a cadence — the 10- and
15-minute schedules here measured a median gap of ~5 h — so it is the last
backstop, not a bound.

One residual: **the formation evaluation cannot arm the watch.** At
`checks_requested` no check has reported yet, and `shouldWatchTail` requires
`pending < total` — the conjunct that stops the watch parking a runner from
PR-open. An in-queue head whose every `workflow_run` dispatch is dropped is
reconciled by the sweep while the repository is busy, and by the watchdog
otherwise.

The recovery levers, unchanged: **re-run the `pull_request`-event `PR gate` run
for that head** (cheapest — it re-evaluates the same SHA and costs no other CI),
or push a new SHA (restarts ~50 workflows).
- **A `pr-gate` success you read a minute ago is not a licence to merge.**
  Observed twice on 2026-08-16 (#2561, #2576): every check on the head SHA
  read `success`, `pr-gate` included, and the merge API still refused with

  ```
  405 Repository rule violations found
  Required status check "pr-gate" is expected.
  ```

  Both times the fix was the same — merge `main` into the branch, push, let the
  fan-out re-run, merge — so it clears rather than blocks; it costs one full CI
  cycle (~45 min under load). The CAUSE is not diagnosed. Two candidates, and
  the obvious one is ruled out: it is **not** "branch must be up to date",
  because the attempt that finally succeeded was itself one commit behind
  `main`. What is left is a race — the gate re-posts on every `workflow_run`
  completion (and on the sweep, which now rides that same stream), so the
  ruleset may be reading a
  newer `pr-gate` run than the one the API just showed you — or a propagation
  delay on the Checks-API-posted run. If you hit it: re-read the gate's
  CURRENT state rather than trusting the one you fetched, and if it is
  `in_progress`, wait instead of merging.
- **How many evaluations a PR head gets is NOT observable the way this repo
  kept measuring it — and the one unfiltered census disagrees with #2859 on
  what the correct measurement shows.** A `workflow_run`-triggered run is
  attributed to the repository's DEFAULT BRANCH. Measured 2026-09-10 over the
  100 most recent runs of `pr-gate.yml`, **all 91** that were
  `event=workflow_run` carry `head_branch: main` and `head_sha` = `main`'s
  head, whatever PR SHA they were dispatched to evaluate. So
  `list_workflow_runs(branch=<pr-branch>)` returns exactly ONE `pr-gate` run —
  the `pull_request`-event one — and a PR's own check-runs list carries
  exactly one `pr-gate-eval` for the same reason. **Neither view can
  distinguish "no evaluation fired" from "evaluations fired and are invisible
  here."** That retires every branch-filtered claim this file used to make
  (#2464's "no eval fired", and the like). To count evaluations, list
  `pr-gate.yml`'s runs **unfiltered** and read `event` + `created_at`.

  Two measurements did exactly that on 2026-09-10 and reached different
  conclusions, and both are recorded here pending the owner's ruling:

  | measurement | method | finding |
  |---|---|---|
  | #2859 | 100 most recent runs, unfiltered, plus two green PRs timed end to end | verdicts flip **late**, not never (14m18s on #2846, 11m48s on #2847 — see the table below); a park's cause is undiagnosed |
  | Wave C0 packet 0.3 (#2863, `M-T9.57`) | `/actions/workflows/pr-gate.yml/runs?created=<10:00–16:00Z>` unfiltered, every completion of a listed workflow on a non-`main` branch matched by time | **178 eligible completions → 172 `PR gate` runs of any event; 13 produced no run at all** (never created), clustered in multi-minute windows, 9 of 13 on `gh-readonly-queue/**`; ten of the last 30 merged PRs parked ≥5 min fully green, each on one missing dispatch on the SHA's last completion |

  Whichever is right, the gate does not depend on `workflow_run` delivery
  alone. The tail watch above is the in-run answer (bounded: it arms only on
  a near-green SHA, `pending < total`, one watcher per SHA, 15 minutes — so if
  the packet's premise is wrong it costs one runner briefly on a SHA about to
  go terminal), and two older defenses remain: the trigger carries
  `branches-ignore: [main]`, so the ~60 push-to-main completions per merge
  stop creating (skipped) eval runs at all — the storm source; and the
  **sweep** re-derives the verdict for every open PR and posts only where it
  differs from what's published. Both are pinned by
  `test/system/pr-gate.test.ts`. The sweep is a reconciler, not a backstop for
  a dropped dispatch: it rides the same event stream, and
  it visits every open PR head and every live `gh-readonly-queue/**` head.

  **What the latency actually looks like**, measured 2026-09-10 on two green
  PRs that reached a terminal verdict with no human lever:

  | PR | last non-`pr-gate` check completed | `pr-gate` went terminal | lag |
  |---|---|---|---|
  | #2846 | 15:36:35Z | 15:50:53Z | 14m18s |
  | #2847 | 16:12:20Z | 16:24:08Z | 11m48s |

  So the shape #2859 expects under load is a LATE verdict, not an absent one:
  the final evaluation is dispatched by the last completion, sits queued while
  the pool is saturated, then reads a fresh snapshot and publishes. #2859
  **rejected** a tail re-read on that reading (nothing in its record showed a
  final evaluation publishing a non-terminal verdict off a stale read, and an
  evaluation that sleeps re-introduces the runner parking v1 died of). The
  tail watch that landed with Wave C0 (above) is narrower than what was
  rejected — it never sleeps on a SHA that is not already near-green, so it
  cannot park a runner from PR-open — and it answers the packet's finding
  (a dispatch that never arrives), not a stale read. The two measurements
  are laid out side by side below.

  `gh-readonly-queue/**` was ignored alongside `main` and no longer is.
  `pr-gate` is a **required** check, and GitHub applies one required-checks
  list to a pull request and to a merge group alike — there is no per-context
  list to leave it out of, so it has to be able to report inside the queue.
  Its `merge_group:` arm posts one evaluation when the group forms, when every
  other check is still pending; ignoring completions from inside the group
  would leave nothing to move that verdict off `in_progress`, and the entry
  waits forever. That is the stall observed on 2026-09-07: entries formed, ran
  their whole sweep green, and sat with zero runs left, `PUT /merge` answering
  `Required status check "pr-gate" is expected`. Pinned by the
  "pr-gate stays IN the queue" block in
  `test/system/merge-queue-readiness.test.ts`.
- **The sweep rides repo ACTIVITY, not the cron.** The workflow asks for
  `*/15`, and this doc, `pr-gate.yml` and `scripts/pr-gate.mjs` all used to
  claim it therefore capped a dropped-event outage at one interval. Measured,
  it does not. Re-measured 2026-09-10: the 30 most recent `schedule`-event
  runs of `pr-gate.yml` span **100.9 hours** — mean gap **3.48 h**, median
  **3.49 h**, shortest gap anywhere in that window **91 min** — not one
  15-minute gap in 29. (The earlier reading of the same call was 4.7 h /
  4.6 h / 110 min, so the order of magnitude is stable and the exact numbers
  are not. Re-measure rather than quoting these: list the workflow's runs
  filtered to `event=schedule` and diff `created_at`.) Actions cron is
  best-effort and a high-frequency schedule on a busy account is heavily
  deprioritised.

  And "slow" was the good case. **Five** of those 30 runs are `failure`, not
  late — 2026-09-09T21:55Z through 2026-09-10T13:37Z, the window in which the
  scheduled sweep collided with its own job-level concurrency group (#2835,
  fixed in #2846). For those ~16 hours the idle backstop was not slow, it was
  absent.

  That is the setting for #2819 on 2026-09-09: **all 241** of its checks green
  or skipped, gate still blocking for ~46 minutes — its last check completed
  at 05:49:10Z, the next evaluation VISIBLE on the head is a hand re-run
  (`pull_request`-event `pr-gate-eval`) at 06:34:59Z. The head's own
  check-run record cannot say whether a `workflow_run` evaluation ran in
  between (the measurement trap above). The packet's unfiltered listing says
  none did: no `PR gate` run of any event existed repo-wide between 05:48:26Z
  and 06:35:29Z, with exactly one eligible completion in that window — and
  that timeline is what the tail watch is mutation-proved against. #2859
  reads the same park as "measured duration, undiagnosed cause".

  So the sweep is now a **second job** in `pr-gate.yml` that also fires on
  `workflow_run` — the one event stream this repo produces both reliably and
  in volume. Two brakes keep it affordable, since a sweep costs one call to
  list open PRs plus a paged check-run fetch per PR:

  | brake | what it does |
  |---|---|
  | `endsWith(format('{0}', github.run_number), '0')` | one sweep per ten evaluations — no API call to decide, deterministic, and it scales with activity, which is the right correlate because a park can only happen where events flow. (GitHub expressions have no arithmetic, hence a last-digit string test rather than a modulo.) **Measured 2026-09-10 under a fleet burst: 91 evaluations in 18.4 min (~300/h), of which 10 were sweep-eligible and exactly 1 survived — the other 9 were cancelled as superseded *pending* runs, taking their sweep job with them. So the DELIVERED cadence was ~1 sweep per 18 min, not the ~4/h the arithmetic suggests.** |
  | a **constant** job-level concurrency group | the workflow-level group is keyed per SHA, so it would let sweeps for different SHAs pile up. One shared group is capped by GitHub at one running plus one pending, with a superseded pending cancelled. |

  It never runs on `pull_request` or `merge_group`, so it never posts a check
  run onto a SHA the gate evaluates; on those paths it is skipped, and because
  a skipped job still surfaces as a check run, `pr-gate-sweep` is in
  `SELF_NAMES`. Pinned by `test/system/pr-gate.test.ts`, including a control
  arm that fails if the reader stops finding the job at all.

  Both levers for a parked gate work; see the measurement section above for
  what does not (re-running the red check itself) and why.

  | lever | works? | evidence |
  |---|---|---|
  | a new SHA | **yes** | #2812 was parked on `5e0995d` and unparked the moment `027454e` was pushed |
  | a re-run of a workflow on the branch | **yes, since #2822** | it did not before — measured twice, on #2812 and #2792, where `rerun_workflow_run` returned 201 and no verdict ever reached the head SHA. The cause was `cancel-in-progress`, now settled and fixed (below) |

  **"Is my PR actually in the queue?" — ask the merge API, not the refs.**
  The obvious probe is wrong.
  `git ls-remote origin 'refs/heads/gh-readonly-queue/*'` lists the refs of
  merge-queue **batches that are currently running**; the ref name embeds the
  batch's base SHA (`gh-readonly-queue/main/pr-<n>-<sha>`), and it does not
  exist until the entry's batch forms. Its silence therefore says nothing
  about a PR that has been accepted into the queue. Reading it as membership
  is what sent one session down two dead diagnoses — a `cancel-in-progress`
  cancellation already fixed by #2822, and a "rejected auto-merge method" that
  was really the direct-merge refusal.

  The probe that answers is the merge endpoint itself: it refuses, and the
  refusal names the reason. Verified 2026-09-10 against this repo:

  | PR at the time | `PUT /repos/:owner/:repo/pulls/:n/merge` answered |
  |---|---|
  | #2849 — in the queue, its batch ref present | `405 Pull Request is in the merge queue.` |
  | #2859 — open, draft | `405 Pull Request is still a draft` |

  Read the **message**, not the status code: both are `405`, and only the
  first means "queued". Anything else means it is not queued, and says why.
  Note what makes this safe to run: it is a WRITE endpoint made inert by the
  repository requiring the merge queue on `main`, so do not reach for it
  against a base branch that has no such requirement. There is no read-only
  probe for queue membership today.

  **The sweep's bound, stated honestly.** `sweep()` enumerates
  `GET /pulls?state=open` and reconciles those heads. So:

  | situation | backstop |
  |---|---|
  | an open PR while the repo is busy | the activity-riding sweep — ~1 delivered sweep per 18 min at the burst measured above |
  | an open PR while the repo is idle | the cron alone — mean/median gap ~3.5 h, and absent entirely for the ~16 h #2835 was live |
  | a head **inside the merge queue** | **none.** A merge-group head is not an open PR's head, so no sweep ever re-derives its verdict. Event-driven evaluation does still run there (the `merge_group:` arm, plus `workflow_run` completions from inside the group), but if that stream is what failed, nothing reconciles it: the entry's only bound is the queue's checks timeout, which EJECTS rather than heals. |

  **The cancellation cause, measured and closed.** This passage used to record
  it as "suspected, not proven" and asked for the success-versus-cancelled
  ratio. That ratio: of the last 100 `event=workflow_run` runs of
  `pr-gate.yml`, **94 cancelled, 4 queued, 2 pending, 0 successful**. An
  evaluation takes ~2m20s but sits queued far longer under load, so the next
  completing check superseded it before it ever reached the publish step, and
  the stream never ended. #2822 set `cancel-in-progress` to a flat `false`;
  the demonstration is the pr-2738 merge group, which sat 42 minutes with all
  42 gates green and a cancelled evaluation, then merged **30 seconds** after
  that one evaluation was re-run. Note that cancellations do not go to zero
  afterwards and are not meant to: a superseded *pending* run is still
  cancelled, having burned no runner. Re-measured 2026-09-10 over the same
  call (100 runs of `pr-gate.yml`, of which 91 `event=workflow_run`):
  **66 cancelled, 20 success, 5 queued** — about a fifth of dispatched
  evaluations actually execute. That is by design and it is also the mechanism
  behind the 12–14-minute verdict lag above: under a burst a SHA gets at most
  one running plus one pending evaluation, so its verdict advances twice per
  storm, not forty times. Read parked groups, not cancel counts.

  Separately: `workflow_dispatch` on `pr-gate.yml` can return **403** to a
  GitHub-App token (`rerun_workflow_run` did **not** here — it returned 201),
  so from an agent session a genuine push may be the only lever available.
- The decision core is pure and pinned by `test/system/pr-gate.test.ts` —
  including the fail-closed arms (unknown conclusions, cancelled runs,
  pending-never-green) and the `workflow_run.workflows` list's completeness
  both ways (a workflow missing from the list completes without
  re-evaluating; a stale name re-evaluates nothing).
- **One SHA can carry more than one check suite, and the verdict collapses
  them by name (`latestPerName`) before judging.** The API's `filter=latest`
  dedupes per name *within* a suite only. Marking a draft PR ready fires a
  second event on the same head SHA; the new suite's `cancel-in-progress`
  kills the draft suite mid-flight, and without the collapse the fail-closed
  "cancelled counts as FAILED" rule reads that corpse and reds the PR
  permanently — no re-evaluation or sweep can clear it, because the cancelled
  run never changes. Observed on #2467 and #2477, both green in every
  component check; fixed in #2481. If a PR is ever red with a culprit list of
  `*-passed` rollups that all show green, this is the shape to check first.

**Branch protection requires exactly two checks: `tests passed` and
`pr-gate`.** Everything else stays non-required by name but becomes *binding
through pr-gate* the moment it triggers.

Now that the queue is on, these two are the **entry** bar — what a PR must
clear to be enqueued — and the queue's own required set (the manifest below)
is the **landing** bar, evaluated on the rebased candidate. Keeping `pr-gate`
required is deliberate: dropping it would let a PR that is red on its own
branch consume a queue slot and a full heavy run before being ejected.

> **Unverified from here:** the *contents* of the branch-protection required
> list are repo settings, not something any file in this repo can assert.
> If you are auditing, read them in Settings → Rules and reconcile against
> [`test/system/merge-queue-required-checks.ts`](../test/system/merge-queue-required-checks.ts).

## Draft PRs and the runner queue

The account's GitHub-hosted runner pool allows ~20 concurrent jobs
(Free plan), and a substantive PR push fires 30–50 jobs across the fan-out.
With this repo's claim-first culture — every PR *starts* as a draft and
pushes repeatedly while in progress — draft pushes were the bulk of the
queue load, and the queue was the bulk of CI latency (jobs have sat queued
for an hour before starting).

So the fan-out is **draft-gated**: on a draft PR only the seconds-cheap lane
runs — `langium-generated`, `workflow-lint`, and `pr-gate` (which waits on
whatever ran). Drafts are train members (`docs/agent-runbook.md` → "Trains"):
their authors run the suite locally and the train PR runs it once, so
`test.yml` is draft-gated too — a draft cannot merge, so its skipped required
check strands nothing. Every other per-PR workflow carries

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
jobs:
  <entry-job>:
    if: github.event_name != 'pull_request' || github.event.pull_request.draft == false
```

Marking the PR **ready for review** fires the full fan-out (that's what the
`ready_for_review` type is for), and every push after that runs it too. The
`if` sits only on entry jobs — `needs:`-chained jobs cascade-skip, and the
`<stem>-passed` rollups treat skipped needs as OK, exactly as in the merge
queue. `pr-gate` also triggers on `ready_for_review`, so its verdict always
covers the full set. Drafts can't merge anyway, so nothing is lost —
"ready" means "now spend the fleet on me."

The label-gated heavy workflows (`run-tenancy`, `run-channels`, …) are
deliberately NOT draft-gated: applying the label to a draft is an explicit
request and still works. The converse is why a promotion must *drop* `labeled`
from `types:` rather than keep it alongside the new `pull_request` types —
`test/system/draft-gate.test.ts` classifies a workflow carrying `labeled:` as
label-opt-in and stops requiring the guard, so a half-promoted file rejoins the
draft fan-out unchecked.

One deliberate side effect of the slot economy: `test.yml`'s `web-tsc` job
was folded into its `lint` job (`lint + web-tsc`) — each half was ~1 minute
of mostly-install, and a runner slot is the scarce resource here, not
wall-clock. The playground typecheck + DDL guard thereby joined the
`tests passed` rollup, which only makes the floor stricter.

## Enabling the merge queue (the structural fix)

A merge queue runs the required checks on the **rebased** merge candidate
before it lands, so the exact combination that will be on `main` is what gets
gated — this is what closes the "never ran on the PR" hole for the push-only
gates without charging every push.

### What the queue requires, and what it does not

**Branch protection requires exactly two names — `tests passed` and
`pr-gate`** (verified against the repo's settings, 2026-09-08).  There is no
22-name required list configured, and nothing here should be read as saying
there is: `merge-queue-required-checks.ts` describes which gates are WIRED
into the queue, not which names branch protection waits on.

That distinction is easy to lose because it does not change what is binding.
`pr-gate` fails on any non-passing check run present on the head SHA, so
every gate that RUNS in a merge group gates it, required by name or not.
Which is exactly why the lever is the trigger and not the manifest: 13 gates
now carry `merge_group:` and the rest do not, so those neither run nor
cost a runner slot in the queue.  Marking them "not required" would have
changed nothing on its own.

The split is read off the workflows rather than judged, and
`merge-queue-readiness.test.ts` ratchets it BOTH ways: a `queueRequired: true`
row must carry the trigger, a `queueRequired: false` row must not.

The queue exists to catch one thing per-PR CI structurally cannot: two PRs
each green against their own base and red combined. The live instance is
#2739 adding `??` to the grammar while #2761 pinned `??` as a parse error —
each green alone, `main` red on the merge. **`tests passed` caught it.** No
per-backend docker boot could have.

Every gate here carries `pull_request:`, so the trigger says nothing. The
`if:` guard on the required job decides it, and there are exactly two idioms:

| guard | meaning | in the required set? |
|---|---|---|
| `github.event_name != 'pull_request' \|\| draft == false` | runs on every non-draft PR **and** again in the queue | **no** — the queue run is a re-run; the entry's own head already ran it, and `pr-gate` (a required check) is green only if it passed |
| `github.event_name != 'pull_request' \|\| <run-* label>` | needs a label on a PR; `merge_group` is not `pull_request`, so **the queue is its only run** | **yes** — dropping one deletes the coverage rather than saving cost |

So the 5 excluded are the node docker-booting legs (`behavioral-e2e-mikroorm`, `behavioral-ui-e2e`, `hono-obs-e2e`, `hono-oidc-e2e`) plus the `pages` build; every frozen-target leg is out of the queue altogether ("Frozen-target legs"). The four kept on
the second row are `tenancy-e2e` (its non-`flat` cells), `channels-e2e`,
`api-call-e2e` and `auth-oidc-compose-e2e` — the
post-merge blind spot named at the top of this file. **Trimming for cost must
never reach them**, and `merge-queue-readiness.test.ts` enforces that: it reads
each job's guard (following `needs` for rollups, whose own `if:` is
`!cancelled()`) and fails if a `runs-on-every-pr` waiver is really
label-guarded, or a `queueIsOnlyRun` row is really draft-guarded.
`migration-evolution-e2e` is the one gate on neither row: draft-guarded and
path-scoped per-PR, and still required in the queue as the full-tree run.

**The cost being accepted:** a PR-interaction bug that manifests *only* in a
booted per-backend stack can now reach `main`. Judged unlikely — an emitter
collision bad enough to break a booted backend would almost certainly break
`corpus-build-passed` (corpus × 5 backends) or headless `behavioral` first —
but not zero. If it happens, the fix is to promote that one gate back, not to
restore all 18.

### Status: LIVE since 2026-09-07.

Every workflow in the required set (a) carries a `merge_group:` trigger,
(b) exposes exactly **one stable check name** suitable for branch-protection
"required status checks", and (c) behaves correctly on a `merge_group` event.
The queue is switched on and enforced; the runbook below is kept as the
record of how it was configured and how to change it.

The set is written down once, in
[`test/system/merge-queue-required-checks.ts`](../test/system/merge-queue-required-checks.ts),
which is the **source of truth** — the table below is a rendering of it.
`test/system/merge-queue-readiness.test.ts` (fast suite) asserts against the
real workflow files that every entry exists, has `merge_group:`, resolves to a
real job, and — for rollups — is `always()` over a non-empty `needs`. Drift is
a red per-PR test today rather than a stalled queue on flip day.

Two shapes of check name:

- **Single-job workflows** expose the job's own name (its `name:` if declared,
  else its job id). Nothing was added to these.
- **Matrix / multi-job workflows** cannot: their cell names are dynamic
  (`${{ matrix.backend }} × …`) and un-nameable in branch protection. Each got
  one `<file-stem>-passed` rollup job — `if: always()`, `needs:` every job in
  the workflow, fails when any need failed or was cancelled. A *skipped* need
  counts as OK, which is what makes a label-guarded job legitimate on an
  unlabelled PR run (in the queue it actually runs).

#### The required-checks list (40)

Per-PR lane — cheap, already runs on every push:

| Workflow | Required check name |
|---|---|
| `test.yml` | `tests passed` |
| `langium-generated.yml` | `check` |
| `workflow-lint.yml` | `workflow-lint` |
| `hono-build.yml` | `build-generated-ts` |
| `dotnet-build.yml` | `build-generated-dotnet` |
| `java-build.yml` | `build-generated-java` |
| `python-build.yml` | `build-generated-python` |
| `elixir-vanilla-build.yml` | `elixir-vanilla-build-passed` |
| `corpus-build.yml` | `corpus-build-passed` |
| `corpus-elixir-build.yml` | `corpus-elixir-build-passed` |
| `generated-react-build.yml` | `generated-react-build-passed` |
| `generated-vue-build.yml` | `generated-vue-build-passed` |
| `generated-svelte-build.yml` | `generated-svelte-build-passed` |
| `generated-angular-build.yml` | `generated-angular-build-passed` |
| `generated-feliz-build.yml` | `feliz-build` |
| `generated-flutter-build.yml` | `flutter-build` |
| `conformance-parity.yml` | `parity` |
| `behavioral-e2e.yml` | `behavioral-passed` |

Queue-heavy lane — the docker/boot gates. Several of these are no longer
label-only (the `behavioral-e2e-*` legs, the five `*-obs-e2e`, the
four native `*-oidc-e2e` and `pages` fire per-PR path-scoped); they are listed
here because the queue must run them *unconditionally* on the rebased
candidate, not only when a path matches:

| Workflow | Required check name |
|---|---|
| `behavioral-e2e-dotnet.yml` | `behavioral-dotnet` |
| `behavioral-e2e-java.yml` | `behavioral-java` |
| `behavioral-e2e-python.yml` | `behavioral-python` |
| `behavioral-e2e-elixir.yml` | `behavioral-elixir` |
| `behavioral-e2e-dapper.yml` | `behavioral-dapper` |
| `behavioral-e2e-mikroorm.yml` | `behavioral-mikroorm` |
| `behavioral-ui-e2e.yml` | `behavioral-ui` |
| `behavioral-heex-ui-e2e.yml` | `behavioral-heex-ui` |
| `tenancy-e2e.yml` | `tenancy-e2e-passed` |
| `channels-e2e.yml` | `channels-e2e-passed` |
| `api-call-e2e.yml` | `api-call-e2e-passed` |
| `hono-obs-e2e.yml` | `hono-obs-e2e` |
| `dotnet-obs-e2e.yml` | `dotnet-obs-e2e` |
| `java-obs-e2e.yml` | `java-obs-e2e` |
| `python-obs-e2e.yml` | `python-obs-e2e` |
| `elixir-vanilla-obs-e2e.yml` | `vanilla-obs-e2e` |
| `hono-oidc-e2e.yml` | `hono-oidc-e2e` |
| `dotnet-oidc-e2e.yml` | `dotnet-oidc-e2e` |
| `java-oidc-e2e.yml` | `java-oidc-e2e` |
| `python-oidc-e2e.yml` | `python-oidc-e2e` |
| `elixir-oidc-e2e.yml` | `elixir-oidc-compose-e2e` |
| `auth-oidc-compose-e2e.yml` | `auth-oidc-compose-e2e` |
| `migration-evolution-e2e.yml` | `migration-evolution-e2e-passed` |
| `pages.yml` | `pages-passed` |

> **`tests passed`, not `tests-passed`.** `tests-passed` is the *job id* in
> `test.yml`; the check-run name GitHub reports is the job's `name:`, which is
> `tests passed`. Branch protection matches the check-run name. Paste the name
> from this table, and do not rename that job — it is the only required check
> `main` has today.

Everything *not* in these two tables stays out of the queue — `conformance-full`,
`differential-report`, the `k8s-*` gates, the `generated-*-e2e` SPA smokes,
`playground-*`, `frontend-fullstack-e2e`, `generated-a11y`, `phoenix-ui-e2e`,
`elixir-vanilla-vo-e2e`, `ci-red-alarm`, `cleanup-artifacts`, `email-e2e`, `timer-e2e`, `gateway-e2e`, `first-user-e2e`, `lifecycle-e2e`,
`context-integration-e2e`. They must **not** be added to required checks (a
required check with no `merge_group` trigger stalls the queue forever). Note
that "out of the queue" is not "out of the PR": the four `generated-*-e2e`
smokes, `elixir-vanilla-vo-e2e` and `phoenix-ui-e2e` run per-PR path-scoped
and are binding through `pr-gate` — they simply have no `merge_group:`
trigger, so they cannot be required names. Pulling one in is the recipe below.

### The same tree is not tested twice

When a PR's head already contains the `main` it is merged onto, the queue would test
the tree the PR's own checks just passed. Each of the nine queue gates that also run on
PRs therefore asks first: job `same-tree` calls `queue-same-tree.yml`, which runs
`scripts/queue-same-tree.mjs`. The answer is "skip" only when all of this is proven:

1. the group commit merges its base and the PR's current head;
2. the head contains that base, and the two trees are the same;
3. the PR was only ever a PR against `main`, and its head belongs to no other PR;
4. `pr-gate` on the head passed and is not being evaluated again;
5. this very workflow ran on that head, and the job that tests the tree succeeded.

A missing fact, an API error or a crash means the gate runs. The gates whose only full
run is the queue (tenancy, channels, api-call, the OIDC compose leg) never ask.

GitHub skips the jobs behind a failed or skipped one, and the `-passed` rollups count a
skip as a pass, so the wiring matters as much as the decision: a waiting job's `if:`
starts with `!cancelled()` and compares the answer with `'true'`, and each rollup fails a
queue run that was skipped without the proof.
`test/system/queue-same-tree-wiring.test.ts` pins both.

A train gets this from the one merge of `main` its coordinator makes before queueing
(`docs/agent-runbook.md`, "Trains"), as long as `main` has not moved since. It is no
reason to sync a PR that would not otherwise need it.

### The activation runbook (repo settings — the only remaining step)

Nothing below is code; it is an admin action on `github.com/Loom-Harness/Loc`.

1. **Do not remove `tests passed` at any point.** It stays required from the
   first click to the last, so there is never an unprotected window.
2. **Settings → Rules → Rulesets** (or **Settings → Branches → branch
   protection rule for `main`**, if the repo is still on classic protection).
   Target branch: `main`.
3. Enable **Require merge queue**. Configuration in force, and why:
   - merge method: **Squash** (matches how `main` lands today);
   - build concurrency: **1** (2026-09-08, after 5 → 3 → 1 in one day).
     Speculative groups are only worth their cost when the pool has slack, and
     this pool does not.  Each extra concurrent group runs the WHOLE
     merge_group gate set, so at 3 a three-PR batch costs ~120 jobs on top of
     every open PR's own checks — and one open PR here routinely spawns 200+.

     Measured, not inferred: at concurrency 3 on 2026-09-08 the queue built
     three speculative prefixes ([A], [A,B], [A,B,C]) for 93 minutes and
     merged nothing; **300 workflow runs were queued against 13 running**, and
     23 of the batch's own jobs had not STARTED 93 minutes after creation.
     Every group that succeeded earlier the same day, at lower load, finished
     in 35-45 minutes.  Starvation, not slow tests — and a starved group
     eventually ejects on the queue's timeout having merged nothing, which is
     how #2786 and #2804 were lost that afternoon.

     Raise it again once the queue set is 22 rather than 40 (the trim in this
     PR): three prefixes then cost ~66 jobs instead of ~120, and the
     arithmetic changes.  Re-measure the queued-vs-running ratio before and
     after rather than assuming.
   - minimum group size **3**, maximum **3**, wait **10 min**. Batching is not
     just throughput here: a group RE-FORMS whenever the PRs ahead of it
     change, restarting its whole gate set, and this repo lands PRs from
     parallel agents continuously. On day one a single PR went through four
     successive entries in three hours, two of which had already passed
     `tests passed` when they were discarded. Grouping PRs into one entry is
     what stops that churn.
   - "Require all queue entries to pass required checks": **off, and leave it
     off for now.** It is NOT what makes the trim below sound — that was this
     doc's claim and it was wrong. What makes the trim sound is `pr-gate`: a
     PR reaches the queue through auto-merge, auto-merge waits on the required
     checks, `pr-gate` is one of them, and `pr-gate` is green only when every
     check that ran on the PR's head passed — the trimmed gates included.
     So the entry's own head is verified either way.

     What enabling it would buy is FAILURE ISOLATION: with it off, only the
     group's head commit must pass, so one bad entry fails the whole batch and
     GitHub bisects to find it. What it COSTS is the part that decides the
     question, and it is easy to get wrong because `pr-gate` looks cheap: each
     *evaluation* takes seconds, but as a REQUIRED CHECK it does not go green
     until everything else on that SHA has finished — it reports `in_progress`
     until then, so its wall-clock is the slowest gate in the set. Requiring
     it per entry therefore means running the WHOLE merge_group gate set on
     every entry's intermediate commit — up to 5× per group at maximum size,
     not one extra fast-suite run — which cancels most of the reason to batch.

     The cheap version of the same protection is a smaller **maximum group
     size**, and that is what is configured: max **3**, lowered from 5 on
     2026-09-08. Still one gate-set run per batch, but a failure implicates
     three PRs rather than five — which matters here, because the common batch
     failure in this repo is not a bad PR but two PRs that conflict with each
     OTHER, and today produced four such pairs in a day. Revisit enabling the
     setting once the queue set is 22 rather than 40 and the docker
     behavioural legs — the long pole — are out of it; per-entry validation is
     affordable then.
4. Enable **Require status checks to pass**. The repo requires **two** names
   today (`tests passed`, `pr-gate`), which is sufficient because `pr-gate`
   aggregates everything that ran. Requiring the 13 by name instead is the
   stricter alternative — it stops a dropped/renamed workflow from going
   unnoticed — and if you take it, add **exactly** the 13 names
   marked `queueRequired: true` in the manifest. Add them by pasting the name —
   the search box only offers checks GitHub has seen recently.
5. Save. From then on, PRs merge via the queue: GitHub builds a rebased
   candidate, runs the 13 required checks on it, and lands it only if they are green.
6. **Watch the first day.** A check that never reports leaves candidates
   pending — if that happens, the cause is a missing `merge_group:` trigger or
   a mistyped check name. `npx vitest run test/system/merge-queue-readiness.test.ts`
   re-verifies the workflow half in ~1s; the mistyped-name half is settings-only.

To pull a further gate into the queue later: add `merge_group:` to its `on:`
block, give it one stable check name (a `<stem>-passed` rollup if it is a
matrix), add the row to `test/system/merge-queue-required-checks.ts` — the
readiness test will then fail until the workflow matches — and add the name to
the required-checks list in settings.

**Scriptable alternative.** The same configuration can be applied as a repo
ruleset via `gh api --method POST /repos/lemmit/Loc/rulesets` with a
`merge_queue` rule plus a `required_status_checks` rule whose
`required_status_checks[]` are the 13 required names above. It is the reproducible path
and worth capturing once the settings are stable, but the UI path is primary:
ruleset JSON silently accepts check names that do not exist, which is the one
mistake that stalls the queue.

### The wait window has to cover the SLOWEST check, not the average

**Measured 2026-09-08.** With the window at GitHub's 60-minute default, `main`
sat at one commit for roughly four hours: entries for #2786, #2804, #2792 and
#2766 each formed, ran the ~40-check heavy set, and were removed without
merging — then the next entry re-formed on the *same* base and re-rolled the
same dice. Two independent causes, and it takes both to explain the rotation:

1. **A required check went red.** `java-obs-e2e` failed on two candidates — a
   docker probe that read its own timeout as "docker is missing" (fixed in
   #2816). `scripts/pr-gate.mjs` also fail-closes a `cancelled` run into red,
   which took a third candidate whose every step had concluded `success`.
2. **A fully green group ran out of window.** On a saturated pool the queue
   times are not the job times: measured on one group,
   `generated-angular-build` was queued 86 min and `elixir-vanilla-build`
   51 min, both against a 60-minute limit. Nothing was failing; the candidate
   simply could not finish being checked in time.

Raising the window to **120 minutes** cleared it — the very next entry merged.
So size the window against the slowest check's *queued + run* time under load,
not its runtime on an idle pool, and re-measure it whenever the required set
grows. Trimming that set is the other half of the same lever.

Symptom to recognise: the `gh-readonly-queue/main/pr-*` ref keeps changing PR
number while `main`'s SHA does not move. Enumerate the `merge_group` runs on
each departed ref — if their conclusions are all `success`, it was the window,
not a gate.

### Three merge-group behaviours worth knowing

- **`pages.yml` builds in the queue but never deploys.** The workflow is split
  into `build` (everything: docs render, playground typecheck, DDL unit, Node
  smoke, npm-mirror + vendor + vite build) and `deploy`
  (`if: github.event_name != 'merge_group'`, carrying the `github-pages`
  environment). The split is not cosmetic: the `github-pages` environment is
  branch-restricted to the Pages source, so a job carrying `environment:` would
  be rejected on a `gh-readonly-queue/**` ref *before any step ran* — the queue
  would see a hard failure on every candidate. `pages-passed` rolls the two up.
- **Label guards already pass in the queue.** The uniform idiom
  `github.event_name != 'pull_request' || github.event.label.name == '<label>'`
  short-circuits to `true` on `merge_group`, so every labelled gate runs
  unconditionally on a merge candidate with no edit. The readiness test pins
  that: a required job whose `if:` reads `github.event.pull_request` or
  compares `event_name` must use this idiom.

- **An entry whose base moves onto its files is dequeued silently and
  push-locked.** When `main` takes a commit touching a file an enqueued PR
  edits, the PR becomes textually unmergeable, but GitHub can keep
  `mergeable_state: unknown` for hours, build no group for it, let younger
  entries merge past it, and still refuse pushes with "queued for merging cannot
  be updated". Disabling auto-merge or toggling draft does not release the lock,
  and the `dequeued` webhook is best-effort. The tell is a `mergeable_state:
  unknown` that never resolves while the queue processes younger entries. The
  remedy is to merge `main` into the head and push once the lock lifts; pre-stage
  that merge locally so the push can go out the moment the ejection lands.
  Enqueueing while the queue is empty, after merging `main` pre-emptively when
  `git merge-tree` shows a conflict, avoids it.

## Reading a check that did not run

- **A check `cancelled` about 15 minutes after it was queued, with no runner
  name on the job, is runner starvation, not a verdict.** It happens during a
  GitHub Actions runner-assignment incident; check githubstatus.com before
  diagnosing and re-run once runners recover. `pr-gate` counts a cancelled run
  as failed, so the PR otherwise sits red. Read the job (was a runner assigned?
  which step failed?), never just the conclusion: the same ejection pattern also
  comes from a real combined-tree failure, where each PR is green alone.
- **A `pull_request: paths:` filter matches the PR's cumulative diff against
  base, not the push.** Once any push in a PR touches a listed path, every later
  push re-fires that workflow, docs-only follow-ups included (a docs-only commit
  queued `java-obs-e2e` and thirteen other legs because the PR had edited a
  workflow file eight pushes earlier). Price a path-scoped gate per PR, not per
  push; batch prose-only fixes into the next code push; keep the PR-aware
  concurrency group (`group: <wf>-${{ github.event.pull_request.number ||
  github.ref }}` with `cancel-in-progress` on `pull_request`) so superseded
  pushes cancel their own legs. `push: main` runs are per-commit and unaffected.

## Tested vs shipped: where a gate does not run the shipped artifact

A gate only proves the artifact it builds. The known places where the tested
artifact is not the shipped one:

- **.NET.** The behavioural legs boot `dotnet run` (Debug), while the generated
  Dockerfile ships `dotnet publish -c Release`. The generated csproj never sets `TreatWarningsAsErrors`:
  `/warnaserror` is a CLI flag the gates pass, so a local compile proof must pass
  it too, together with the csproj's own `AnalysisLevel`.
- **Schema.** `schema-load` loads the DDL from the shared Postgres renderer
  (`src/generator/sql-pg.ts`: node, python, java and the Dapper adapter), not
  EF's or Ecto's migrations.
- **Frontend.** `generated-react-build` runs `tsc --noEmit` over the app's
  `tsconfig.json` and `vite build`; the referenced `tsconfig.node.json` (the
  vite config) is never typechecked.
- **End to end.** `conformance-parity` builds and boots the five backends from
  one example (`examples/showcase.ddd`) and diffs their OpenAPI specs; it does
  not build the SPA frontends.

When a bug class keeps reaching `main`, check this list before adding a test:
the usual cause is that the gate built something other than what ships.

## Force a post-merge gate with a label

The push-only gates are invisible on a PR — the queue catches them on the
candidate, but only *after* you enqueue, so a surprise there costs a full
heavy run and an ejection. To see one before that, use a **label trigger**:
each of those gates carries a `pull_request: types: [labeled]` trigger plus a job-level `if`
that runs the job *only* when a specific label is present. Add the label to a
PR and the otherwise-post-merge gate runs against that branch before merge.

The label names a **feature / blast-radius**, and one label fires every backend
of that feature at once — agents reason about *what they touched* ("I changed
the OIDC emitter"), not about the workflow-file inventory. So there is no
per-workflow label (`run-hono-oidc`), and no single mega `run-e2e` grab-bag —
the size that matches the blast radius is one label per feature family:

| Label | Fires | Notes |
|---|---|---|
| ~~`run-obs`~~ | — | **No longer bound to anything.** The five `*-obs-e2e` legs are per-PR path-scoped since wave G1; the label drives no workflow and applying it does nothing. |
| `run-oidc` | `auth-oidc-compose-e2e` | The Hono *compose* OIDC leg only. The native legs (`hono/dotnet/java/python-oidc-e2e`) are per-PR path-scoped (the frozen ones under `run-frozen`) and no longer answer to the label; `elixir-oidc-e2e` moved to `run-frozen`. |
| `run-frozen` | every frozen-target leg (see "Frozen-target legs") | Runs them on a PR — to prove a suspicious flow-through before re-minting. Takes effect on the `labeled` event and on every later push. |
| `run-tenancy` | `tenancy-e2e`'s non-`flat` cells (hierarchy, the mikroorm/dapper adapter cells, tenant-context) | The five `flat` cells run per-PR path-scoped. The label is read on the NEXT push (`contains(labels)` on `synchronize`) and only on a PR the workflow's `paths:` match; the merge queue runs every cell regardless |
| ~~`run-migration-e2e`~~ | — | **No longer bound to anything (2026-10-05).** `migration-evolution-e2e` runs per-PR path-scoped and in the queue. |
| `run-conformance` | `conformance-full` | cross-backend runtime conformance |
| `run-channels` | `channels-e2e` | cross-deployable eventing — an earlier signal only: the merge queue runs every cell since 2026-10-05 |
| `run-api-call` | `api-call-e2e` | typed in-system call between deployables — likewise run by the merge queue since 2026-10-05 |
| `run-differential` | `differential-report` | the nightly all-pairs DISCOVERY sweep over the wider compose stack. The **enforcement** half is no longer here: since M-T9.11 slice (c) each backend diffs its recorded responses against `test/behavioral/wire-golden/` inside its own `behavioral-e2e*.yml` leg, so runtime-value parity is a per-PR blocking gate needing no label |
| `run-e2e` | `playground-e2e` | `elixir-vanilla-vo-e2e` left this cluster in wave G1 and `phoenix-ui-e2e` on 2026-10-05 (both per-PR path-scoped); the label now drives the playground suite alone. |
| `frontend-fullstack` | `frontend-fullstack-e2e` | non-React fullstack round-trip |
| `a11y` | `generated-a11y` | axe-core WCAG-AA scan |
| `e2e-k8s` | `k8s-e2e` | kind-cluster smoke |

The job `if` is uniform: `github.event_name != 'pull_request' || github.event.label.name == '<label>'`
— so push, `merge_group`, and `workflow_dispatch` always run; a PR runs the gate
only when tagged with that exact label. (`tenancy-e2e` spells the same rule
as `contains(github.event.pull_request.labels.*.name, 'run-tenancy')` on its
non-`flat` job, because that file is per-PR for its `flat` cells and so fires
on `synchronize`, not on `labeled`.) Concurrency on these files is keyed so that a labeled PR run
never collides with or cancels a `main` run — some use `github.ref`, some
`github.event.pull_request.number || github.ref`; read the file rather than
assuming one shape. A *promoted* gate is different: it must use the PR-aware
key with `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`, so a
superseded PR push cancels its own in-flight run instead of leaking a runner
slot, while scheduled runs on `main` always finish.

This is a manual pre-merge check, **not** a replacement for the merge queue
above — the queue is the structural fix; labels are the interim "80/20."
**When you add a new post-merge gate, wire it to the matching `run-<feature>`
label (or mint a new one) and add a row here + in `CLAUDE.md`.**

## Sizing a job's `timeout-minutes`

**A timeout is not a flake.** When a job is cancelled at its cap, nothing
misbehaved — the budget was set below the work. Re-running it is not a
diagnosis, and on a saturated pool it costs another full slot to re-roll the
same dice. So a budget is a measurement, not a round number.

### The rule

```
timeout-minutes = max(10, ceil_to_5min( p95(job execution time) × 1.5 ))
```

over **at least 10 recent successful runs** of that job. 50 % margin over the
p95 covers a leg's own run-to-run variance with room left, and the round-up to
5 minutes keeps the value readable without inviting a fresh guess.

Three things the definition has to pin down, because each of them was got wrong
here at least once:

- **"Job execution time" is the SUM of the job's step durations.** Not
  `run.updated_at − run.created_at` (queue **plus** run), and not
  `job.completed_at − job.started_at`: the API sets `started_at` at *queue*
  time for some jobs, and one `behavioral-python` entry reads **80m against a
  15-minute cap** for exactly that reason. Steps only exist once a runner holds
  the job, so their sum is what `timeout-minutes` actually gates. On jobs that
  ran cleanly the two agree within ~10s, which is the sanity check.
- **Measure the STEP, but budget the JOB.** The test step is where a leg's time
  and all of its variance live; the prelude (checkout, `setup-*`, `npm ci`,
  toolchain build) is ~35s–1m20s and nearly constant. Read the step to
  understand a leg, but set the cap against the whole job — the cap gates the
  job.
- **A cap that has fired censors its own measurement.** A killed run is not a
  successful run, so it never enters the sample — the cap deletes precisely the
  tail you need in order to size it, and the surviving p95 is a *lower bound*
  that looks reassuringly close to the budget. **Count the kills first.** If a
  leg has any, raise it enough to stop them, let it run uncensored, then
  re-apply the rule. This is not a hypothetical: `behavioral-java` sat at a
  measured p95 of 19m46s against a 20-minute cap — 10 seconds of headroom —
  while separately killing 13 of the ~74 runs that reached a verdict in its
  last 100.

### Re-deriving it

```bash
GITHUB_TOKEN=<token with actions:read> node test/behavioral/ci-budget-report.mjs
```

prints, per behavioral leg: n, median, p95, max, the declared budget, the
headroom at max, the budget the rule asks for, and a loud `CAP KILLS` warning
when the sample is censored. Re-run it when a leg starts getting killed, when
the corpus case list grows materially, or when a backend's build changes.

### Raise, or split?

Both cost something, and the trade is not symmetric:

- **Raising** the cap is a legitimate fix and needs no apology — but a
  genuinely hung job then holds a runner slot for longer, against a pool of
  ~20.
- **Splitting** bounds each half, but spends a second slot *on every run* (not
  just hung ones) and re-pays the prelude. The split must be derived from the
  case list, never a hand-kept manifest: a new corpus case that no shard names
  would run in neither half, and a split that silently drops cases is worse
  than a slow leg. The node leg's split (`test/behavioral/shard.mjs`) is
  round-robin over the name-sorted list, and every shard re-proves it covers
  the list exactly once before it runs.

Prefer raising unless the leg is slow enough that its own variance no longer
fits any sane budget. **A leg that is slow is a different problem from a leg
that is tight-budgeted, and it wants a different fix** — the budget stops the
bleeding, cutting the runtime is the repair.

### The node shard split (current for node)

The node leg ran its 286 cases strictly serially for ~30 minutes (median ~34
minutes a job, 6 queue runs a day killed at the 40m cap). It runs as six
matrix shards (`behavioral (shard i/6)`), each a round-robin sixth of the
name-sorted case list, behind one rollup check, `behavioral-passed`. The
per-shard cap is the owner's 60m; it carries no measured p95 yet, so it sits in
the ratchet's owner-set list until `ci-budget-report.mjs` has uncensored shard
samples to derive it from.

| leg | job median | job p95 | job max | was | now |
|---|---:|---:|---:|---:|---:|
| `behavioral-e2e` (node, per shard) | — | — | — | 40m | **60m** |

### The 2026-11-16 node re-measure (superseded)

`behavioral-e2e` (node) ran 12–25 minutes in the merge queue and was cancelled
at its 25m cap. Job-execution seconds from the Actions API, n=20 successful
runs per event:

| leg | job median | job p95 | job max | was | now |
|---|---:|---:|---:|---:|---:|
| `behavioral-e2e` (node, `pull_request`) | 18m28s | 24m40s | 24m43s | 25m | **60m** |
| `behavioral-e2e` (node, `merge_group`) | 17m54s | 24m21s | 24m56s | 25m | **60m** |

Three of the runs in the window were killed at the 25m cap, so the sample is
censored and the p95 is a lower bound; re-derive with `ci-budget-report.mjs`
once uncensored runs exist. The spread is in the test step (13–24 minutes); the
prelude (checkout, `setup-node`, the toolchain-build restore, both `npm ci`s and
the build) stays under about 70 seconds on every run, so this leg does not have
the elixir leg's cold dependency-cache split.

### The 2026-11-16 elixir re-measure (current for elixir)

`behavioral-elixir` was cancelled at its 45m cap on PRs that change no
generated output. Job-execution seconds from the Actions API, n=20 successful
runs:

| leg | job median | job p95 | job max | was | now |
|---|---:|---:|---:|---:|---:|
| `behavioral-e2e-elixir` | 33m22s | 41m13s | 44m14s | 45m | **65m** |

The distribution was bimodal: a PR branch's first run primed every hex
dependency set cold, because the dep-cache entry a PR branch saves is readable
by that branch alone and twenty such entries evicted `main`'s. The leg now saves
the entry only on `main` (the nightly run, or a manual dispatch) and every pull
request restores it, so a PR primes only the dep sets its own change introduces.

### The 2026-11-14 re-measure (current for python, java, dotnet, dapper and mikroorm)

Every leg's p95 had outgrown the sample its budget came from, and
`behavioral-python` was killed at its 15m cap on the run that first booted the
real sidecars (brokers, object store, mail) per case. Job-execution seconds
from the Actions API, n=20 successful runs per leg:

| leg | job median | job p95 | job max | was | now |
|---|---:|---:|---:|---:|---:|
| `behavioral-e2e` (node) | 14m09s | 15m49s | 17m41s | 20m | **25m** |
| `behavioral-e2e-python` | 16m12s | 24m06s | 24m48s | 25m | **60m** |
| `behavioral-e2e-java` | 36m48s | 51m06s | 51m06s | 55m | **80m** |
| `behavioral-e2e-dotnet` | 21m24s | 39m30s | 39m36s | 40m | **90m** |
| `behavioral-e2e-dapper` | 26m48s | 34m18s | 34m36s | 35m | **90m** |
| `behavioral-e2e-mikroorm` | 33m42s | 43m30s | 43m30s | 45m | **70m** |
| `behavioral-e2e-elixir` | 23m02s | 28m02s | 28m38s | 30m | **45m** |

The python cap is the owner's 60m.  Its row's p95 predates runs that a 40m cap cut
off (two of four on 2026-12-25), so the leg sits in the ratchet's owner-set list
until enough runs finish to measure one.

### The 2026-11-02 re-measure (superseded)

Every leg had outgrown its budget: `behavioral-python` and `behavioral-dapper`
were being killed at their caps right after the suite passed (5 and 4 of the
last 20 runs), and since `pr-gate` stopped dropping a cancelled run that no
newer run of its workflow superseded, each such kill blocks the PR.
Job-execution seconds from the Actions API, n=20 successful runs per leg:

| leg | job median | job p95 | job max | was | now |
|---|---:|---:|---:|---:|---:|
| `behavioral-e2e` (node) | 10m53s | 11m21s | 11m30s | 15m | **20m** |
| `behavioral-e2e-python` | 9m34s | 9m56s § | 9m56s | 10m | **15m** |
| `behavioral-e2e-java` | 25m20s | 27m00s | 27m16s | 30m | **45m** |
| `behavioral-e2e-dotnet` | 18m10s | 22m30s | 23m12s | 25m | **35m** |
| `behavioral-e2e-dapper` | 16m47s | 19m32s § | 19m41s | 20m | **30m** |
| `behavioral-e2e-mikroorm` | 17m59s | 21m58s | 22m00s | 25m | **35m** |
| `behavioral-e2e-elixir` | 18m18s | 19m39s | 19m52s | 20m | **30m** |

§ censored by cap kills — a lower bound; re-derive with `ci-budget-report.mjs`
once uncensored samples exist. The runtimes roughly doubled since 2026-10-05
as the behavioral corpus grew; cutting them is the repair, the budget only
stops the bleeding.

### The 2026-11-01 node re-measure (superseded)

Each node case now boots in its own worker process (`test/behavioral/run.mjs`),
which adds process start and package load per case. After that landed, four
`behavioral` runs were killed at the 10m cap while a successful one took
6m33s, so the p95 is censored at the cap: 600 s → `max(10, ceil_to_5(900 s))`.

| leg | job median | job p95 | job max | was | now |
|---|---:|---:|---:|---:|---:|
| `behavioral-e2e` (node) | — | ≥10m00s § | ≥10m00s | 10m | **15m** |

§ censored — re-derive with `ci-budget-report.mjs` once the leg has uncensored
samples (#4401 tracks bringing the per-case cost back down).

### The 2026-10-05 re-measure (superseded)

Re-run after the behavioral corpus grew by the wave C3 drains, when
`behavioral-dotnet` was killed at its 15m cap on a PR adding six fixtures — on
`main` alone it had reached a 13m51s max against that cap. Job-execution
seconds from the Actions API, n=20 successful runs per leg:

| leg | job median | job p95 | job max | was | now |
|---|---:|---:|---:|---:|---:|
| `behavioral-e2e` (node) | 3m49s | 3m57s | 4m05s | 10m | **10m** |
| `behavioral-e2e-python` | 5m41s | 6m25s | 7m29s | 10m | **10m** |
| `behavioral-e2e-java` | — | — | — | 30m | **30m** ‡ |
| `behavioral-e2e-dotnet` | 10m19s | 13m48s | 13m51s | 15m | **25m** |
| `behavioral-e2e-dapper` | 9m18s | 13m02s | 13m06s | 15m | **20m** |
| `behavioral-e2e-mikroorm` | 13m18s | 15m05s | 15m09s | 20m | **25m** |
| `behavioral-e2e-elixir` | 10m18s | 12m10s | 13m03s | 20m | **20m** |

‡ not re-sampled — the report returned no java sample on this run; the
2026-09-10 figure below still stands, and java's recent runs (~15m) sit well
inside it.

### The 2026-09-10 baseline (superseded)

All seven behavioral legs, measured at step level from the Actions API
(`behavioral-java` at n=40, the rest at n=15):

| leg | test-step median | job p95 | job max | was | now |
|---|---:|---:|---:|---:|---:|
| `behavioral-e2e` (node) | 2m47s | 3m24s | 3m25s | 15m | **10m** |
| `behavioral-e2e-python` | 3m41s | 4m37s | 4m37s | 15m | **10m** |
| `behavioral-e2e-java` | 17m56s | 19m46s † | 19m50s | 20m | **30m** |
| `behavioral-e2e-dotnet` | 7m08s | 8m19s | 8m19s | 20m | **15m** |
| `behavioral-e2e-dapper` | 6m00s | 7m14s | 7m18s | 20m | **15m** |
| `behavioral-e2e-mikroorm` | 9m22s | 10m35s | 10m35s | 25m | **20m** |
| `behavioral-e2e-elixir` | 10m14s | 11m27s | 11m34s | 30m | **20m** |

† censored — see the third bullet above.

Six of the seven were **over**-provisioned by 57–77 %, which is its own cost: an
over-wide cap is how long a hung job squats a slot. Fixing the class rather than
the one leg that was visibly bleeding therefore *pays for itself* — worst-case
slot exposure across the tier drops from 145 to 120 minutes even though Java
goes up by 10.

`behavioral-java` remains the outlier that a budget cannot fix: 17m56s median in
the test step against 6m–10m for every other backend leg, because
`run-java.mjs` pays a `gradle --no-daemon bootJar` — cold JVM, full Spring
compile — per corpus case, sequentially. Its run-to-run spread is
13m02s–18m49s; that **5m47s swing alone was 35× the 10s of headroom** the old
cap left, which is why the kills read as random. Cutting that runtime is a
separate mission.

## Guardrails added alongside

- **`workflow-lint.yml`** — validates every workflow file parses (YAML) and
  runs actionlint, on any `.github/workflows/**` change. Catches the
  `startup_failure` class (the dapper bug) on the PR.
- **`ci-red-alarm.yml`** — `workflow_run` notifier; keeps two tracking
  issues when a monitored gate concludes `failure` on `main`: `ci-red` for the
  reference pair and shared code, `ci-red-frozen` for runs where only jobs of
  frozen targets failed. The failed jobs decide (`scripts/ci-red-alarm.mjs`);
  for "Conformance full", one job for every backend, the stacks its log names.
  Add a workflow's `name:` to its list when you add a new main gate. The entry
  is a glob pattern: escape a `+` as `\+`. A `workflow_run` event can fail to
  arrive, and a job cut off by its own
  `timeout-minutes` ends `cancelled`; so each alarm run also reports every
  workflow whose latest run on `main` is red and is on no issue yet. A run older
  than two weeks no longer counts.

  **Claim the repair before you make it.** The alarm names the breakage but
  nothing claims the fix, and a main-red repair is exactly the kind of small,
  obvious change several agents reach for at once: on 2026-08-16 the missing
  `read-gates` golden was captured twice independently (#2578 and inside
  #2576), each burning its own full CI cycle for a one-file change. Before
  fixing a red `main`, `list_pull_requests` for an open repair — they are easy
  to spot, titled `Main-red #N` by convention — and if none exists, say so in a
  draft PR first, the same rule CLAUDE.md already applies to feature work.
- **`cancel-in-progress: false`** on the push-only post-merge gates, so a
  failure is attributed to the commit that caused it instead of being masked
  by the next merge.

## [historical] If the merge queue is too big a lift right now — the 80/20, and where it got to

Superseded — the queue is on. Kept because the reasoning still applies to any
gate you are deciding whether to promote into the per-PR lane.

The 80/20 without a queue is to give a post-merge gate a `pull_request:`
trigger scoped to its real blast radius (not the full matrix), so the common
breakers are caught pre-merge. It costs per-push CI time — the queue is still
the better answer — but it closes the holes, and it needs no repo-settings
change: binding is emergent, since `pr-gate` fails on any non-passing check run
on the head SHA and a path-skipped workflow produces none.

**Done.** The behavioral cross-backend legs and `pages` went first; wave G1 of
[`docs/new-plan/verification-waves-2026-09.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/verification-waves-2026-09.md)
then promoted the five `*-obs-e2e`, the four native `*-oidc-e2e`, the four
`generated-{react,vue,svelte,angular}-e2e` SPA smokes and `elixir-vanilla-vo-e2e`
— each with a narrow `paths:` block, the literal draft guard, and PR-aware
concurrency. §3 of that plan is the checklist a further promotion should follow
(no YAML anchors in `paths:`; drop `labeled` from `types:`; the guard string is
matched verbatim by `test/system/draft-gate.test.ts`; no `pr-gate.yml` edit).

**Remaining, as of 2026-10-05** — wave C3 packet 3e re-measured each row
(see "The never-gating legs, re-measured (2026-10-05)"); what moved:

| Was post-merge / label | Now |
|---|---|
| `tenancy-e2e` | the five `flat` cells per-PR path-scoped (a split job, not an event-conditional matrix: a job `if:` cannot read `matrix`); the rest stay label + queue |
| `migration-evolution-e2e` | per-PR path-scoped and still in the queue; measured at ~10 runner-minutes a firing, not the 35-minute cap |
| `channels-e2e`, `api-call-e2e` | node cells in the merge queue (`merge_group:` + a `-passed` rollup); frozen cells per "Frozen-target legs"; the labels remain an earlier signal |
| `phoenix-ui-e2e` | per-PR path-scoped — #2718 closed 2026-09-09 and 30/30 first-attempt passes on `main` |
| `elixir-oidc-e2e`, `auth-oidc-compose-e2e` | unchanged: in the merge queue (label-guarded per-PR). Not per-PR because both build images inside the runner (Phoenix release / generated compose stack), which is the cost the narrow-paths answer does not fix |
