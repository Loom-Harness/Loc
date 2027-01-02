# Testing — what goes where

Loom has many test tiers because it generates code for **eleven** targets
(five backends, six frontends) and the interesting failures live at
different altitudes. This doc is the **placement guide**: given a change,
which tier proves it, and where a new test belongs. This doc is also the
authoritative list of run commands: the tier table below gives each tier's
command and workflow, "Running any CI gate locally" maps every workflow to its
local command, and `jq -r '.scripts | keys[]' package.json | grep '^test'`
lists every `npm run test:*` script. `CLAUDE.md` carries only the everyday
commands.

## The mental model

Two axes decide where a test lives:

- **Structural vs behavioral.** *Structural* tests assert the generator
  *emits* the right source — parse/validate the `.ddd`, lower to IR, and
  string-match or typecheck the output (`expect(out).toContain(...)`,
  `tsc --noEmit`). *Behavioral* tests assert the generated code *runs*
  correctly — boot it and exercise real round-trips.
- **Docker-free vs docker.** Most tiers boot in-process (PGlite,
  `app.fetch`, headless Chromium). The cross-backend stack
  (.NET/Java/Phoenix/Python over real Postgres) needs docker.

Where a tier runs follows its workflow's triggers, not its weight. The
backend behavioral legs (`behavioral-e2e-{dotnet,java,python,elixir}`) and
the docker-booting runtime legs run per-PR, path-scoped, plus a nightly run
on `main`. The legs with no per-PR path scope (`channels-e2e`, `api-call-e2e`,
the non-`flat` `tenancy-e2e` cells, the two compose OIDC legs) run in the
merge queue. Only the "nightly / label" rows in the table below are off the
per-PR and queue paths. `docs/ci-gating.md` has the tiers in full.

## The tiers

| Tier | Proves | Run | CI workflow | Per-PR? |
| --- | --- | --- | --- | --- |
| **Fast vitest suite** | Parsing, validation, macro expansion, lowering, IR validate, per-backend **emission** (string-match), printer round-trips, layering invariants. The bulk of the suite. | `npm test` (`npm run test:changed` = only the files whose import graph reaches a change vs `origin/main`; opt-in — the graph costs ~90s to compute and a generator edit still selects most of the suite) | `test.yml` | ✅ |
| **Langium drift** | `ddd.langium` ↔ committed `src/language/generated/` are in sync. | `npm run langium:generate` | `langium-generated.yml` | ✅ |
| **`test/` typecheck** | `test/**` — and `src/**` under the test project's options — COMPILES. `tsconfig.json` excludes `test/`, so nothing else reads it, which is why an exhaustiveness `Record<Union, …>` written in a test could silently prove nothing. Landed as a shrink-only RATCHET over 768 errors; **drained to zero and promoted to a plain gate** (M-T9.50), so any error now fails. ~35s. | `npm run test:typecheck` | `test.yml` (lint job) | ✅ |
| **Behavioral — api / unit** | The **generated Hono backend** behaves: boots on PGlite (in-process, no docker) and runs the DSL-emitted `test e2e … against <node>` (api) + aggregate `test "…"` (unit) suites. DoD rollup onto the requirements graph. A fixed set of cases, and a model with failing tests, also run through `ddd test`, which must give the same verdicts (`fast-run.mjs`; `LOOM_BH_FAST=all` compares every case). An app that hosts several contexts is also loaded unbundled, each file its own module as `npm run dev` runs it, so an import cycle the bundle hides fails (`unbundled-load.mjs`). | `cd test/behavioral && npm ci && node run.mjs` | `behavioral-e2e.yml` | ✅ |
| **Behavioral — ui** | The **generated React frontend** behaves: `vite build` it, serve it + the Hono backend from one in-process origin, run the emitted `test e2e … against <react>` Playwright round-trips in headless Chromium. | `cd test/behavioral && npm ci && node run-ui.mjs` | `behavioral-ui-e2e.yml` | ✅ |
| **Behavioral — HEEx ui** | The **rendered LiveView** behaves: boot the generated Phoenix app against a real postgres, then drive its static pages in headless Chromium: the emitted smoke spec, the shell's layout and web font, and a page's role gate. A second case, `i18n`, boots the translated-locale fixture (`test/behavioral/heex-i18n/`, a `fr` tree beside it) and reads the French nav label and an ICU money hole off the rendered DOM. | `npm run test:behavioral-heex-ui` (+ `npm run test:behavioral-heex-i18n`) | `behavioral-heex-ui-e2e.yml` | ✅ |
| **Per-backend build** | Generated backend **compiles** clean. TS (`tsc --noEmit` + tsup), .NET (`build /warnaserror`, and the emitted xUnit project built and run), Java (`gradle bootJar` with javac at `-Xlint:all -Werror`), Python (`uv` + ruff + mypy + pytest), Elixir (plain Ecto/Phoenix `mix compile --warnings-as-errors`). | `npm run test:tsc` / `:dotnet` / `:java` / `:python` / `:phoenix` | `hono-build` / `dotnet-build` / `java-build` / `python-build` / `elixir-vanilla-build` | ✅ |
| **Node OpenAPI document** | The document a generated `platform: node` backend serves, read in-process (`createApp({})`, no database, no env): valid OpenAPI 3.1, and the app is constructible without a registered verifier. | `npm run test:hono-openapi` | — (local, on demand) | ❌ |
| **Mock backend runtime** | The `platform: mock` app **runs**: installed and booted in-process through `createApp`, it publishes the node backend's OpenAPI document byte for byte, starts with the same rows every start, pages with real totals, stores a create, answers a stale `If-Match` with 409, a deleted row with 404 and an invalid create with the 422 problem body. | `npm run test:mock-runtime` | `mock-runtime.yml` | ❌ nightly |
| **Conformance gate (exit check)** | The conformance gate passes the generated node backend of the exit model (`tenancy-gated` plus a masked field, a gated delete and an OIDC block) on every binding tier, and fails each planted leak — a dropped tenant filter, a missing `requires`, a skipped invariant, a missing gate on delete, a dropped mask, and two the attack sweep alone sees (a handler that answers the raw aggregate, a workflow that answers a masked field), and an unverified token, a reference to another tenant's row, an ignored `If-Match` and a field lost in an update — naming what it breaks. Needs a Postgres at `LOOM_CONFORMANCE_DATABASE_URL`. | `npm run test:conformance-gate` | `conformance-attack-nightly.yml` | ❌ nightly |
| **Attack sweep** | No route of a booted node app shows a caller a row or a masked value he may not see, or lets him change one ([`conformance.md`](conformance.md#the-attack-sweep)). Every corpus fixture and example with something to protect is seeded with markers in two tenants on PGlite, and every served route is called as every kind of caller. Known findings are in `test/behavioral/known-leaks.json`, which may only shrink. The run then plants one defect per kind of finding in a generated app (`test/conformance/sweep-plants.ts`) and fails when the sweep does not report it. | `npm run test:leaks` (about 5 min on 4 cores; needs `cd test/behavioral && npm ci`, and docker for the broker fixtures). `npm run test:leaks-mikroorm` runs it over the MikroORM apps (needs a Postgres at `DATABASE_URL`; local, on demand). | `conformance-attack-nightly.yml` | ❌ nightly |
| **Field rules, by property** | A rule on a field holds whatever a body does with it, without asking the compiler's analysis. Seeded random operation bodies (`test/support/rule-flow/`) go into one model; the ones the compiler refuses are counted, the rest run on PGlite. Two rows that differ in one hidden field give a caller without the rule the same statuses, answers and visible row, and what that caller sends decides nothing about a hidden field. `--requests` does the same with whole requests over a model that has every kind of body a value passes through (handlers, workflows, `create`s, domain services, observers, stamps, events and folds, projections, criteria, row rules, `secret` fields, documents and event streams), and also compares headers, lists with their order and paging, the history, the event stream and the live stream. | `npm run test:rule-flow` (3000 bodies; `-- --seed 7 --count 500`, `-- --requests`, `-- --mikroorm` over the Postgres at `DATABASE_URL`). A small fixed set, with one hand-written body per carrier, is `test/system/rule-flow.test.ts` in the fast suite. | `test.yml` (the fixed set) | ✅ |
| **Conformance gate over the corpus** | `ddd conform` fails no correct server: every generated node backend of the corpus and the examples passes it, less the known server bugs in `test/behavioral/known-conform.json`, which may only shrink ([`conformance.md`](conformance.md#the-gate-over-the-corpus)). | `npm run test:conform-corpus` (about 20 min on 4 cores; needs `cd test/behavioral && npm ci`, and docker for the broker fixtures) | — (local, on demand) | ❌ |
| **Skeleton form C proof** | `ddd conform --suite` judges skeleton form C: on `test/fixtures/skeleton-form-c/shop.ddd` it fails the shell as generated (every body answers 501, sign-in passes), passes the hand-written reference fill of `src/routes.ts` beside the model, and fails each planted wrong body (a missing `requires`, an unchecked invariant), naming the promise it breaks. Needs a Postgres at `LOOM_CONFORMANCE_DATABASE_URL`. | `npm run test:skeleton-form-c` | — (local, on demand) | ❌ |
| **Generated frontend build** | Generated frontend typechecks + `vite build`s, per `{example × pack}`. React (`tsc`), Svelte (`svelte-check` + build), Vue (`vue-tsc` + build). | `npm run test:tsc-react` / `:svelte-build` / `:vue-build` | `generated-react-build` / `generated-svelte-build` / `generated-vue-build` | ✅ |
| **Generated frontend runtime** | The built React/Vue/Svelte/Angular bundle actually **runs** — `vite build` (`ng build` for Angular) + preview + the emitted Playwright smoke spec (every param-less route loads). Pure client-side, no backend. | `npm run test:react-e2e` / `:vue-e2e` / `:svelte-e2e` / `:angular-e2e` | `generated-{react,vue,svelte,angular}-e2e` | ✅ path-scoped (each fires on its own framework's emitters, the shared frontend/walker/pack seams and its example + stack — see the file's `pull_request.paths`; it carries a `!src/generator/{java,dotnet,python,elixir}/**` negation tail so a backend-only PR doesn't wake it) |
| **Observability e2e** | The generated backend emits the catalog envelope on stdout (per backend); on node and python, a route served by an explicit handler (`test/e2e/fixtures/obs-handlers/shop.ddd`) also logs and counts its create and operation, and a not-found fault, like a derived route. | `npm run test:obs` (+ `:obs-dotnet/-phoenix/-java/-python`) | `*-obs-e2e.yml` | ✅ path-scoped (`src/ir/**` + that backend's emitters + `src/generator/_obs/**` + its own test file; plus a nightly run on `main`) |
| **OIDC code flow** | Each backend's own login handshake completes against the emulated OIDC provider (`src/emulation/oidc.ts`, served in-process by `test/support/fakes/oidc.mjs`): `/login` → `/authorize` → `/callback` (PKCE) → session cookie → `/api/auth/me` answers the principal; refresh rotates the session and a spent refresh token is refused; a forged `state` sets no session. No Keycloak, no docker. | `cd test/behavioral && node run<-backend>.mjs auth-oidc` | `behavioral-e2e{,-python,-dotnet,-java,-elixir}` | ✅ |
| **Shell parity** | The generated app shell has the same landmark tree on all seven UI targets: one aria snapshot per target (banner / navigation / main + the sign-in/out control), normalised, equal to one golden; a target that differs carries a dated, typed waiver in `test/behavioral/shell-parity.mjs` that expires. | `node test/behavioral/run-shell-parity.mjs [target…]` | `shell-parity-e2e.yml` | ⚖️ nightly on `main` + the `run-shell-parity` label (not path-scoped: four SDK-specific cells) |
| **Signed-in UI suite** | A frontend behind `auth: ui` + `auth { oidc }` runs its emitted Playwright suite signed in: the generated global setup fills the emulated provider's login page, then the UI round-trip and every smoke case run on the saved session (each smoke case asserts `/auth/me` answered a principal). | `cd test/behavioral && node run-ui.mjs oidc-login-ui-<frontend>` | `behavioral-ui` (react), nightly frontend matrix (vue/svelte/angular/feliz) | ✅ |
| **OIDC auth e2e** | The generated backend validates a real Keycloak token (password grant against the generated dev realm) and maps its claims onto `User`, plus the negative-authz half (a `requires`-gated find `403`s the authorized-but-not-permitted caller, `401`s the anonymous one). | `npm run test:auth-e2e` (+ `:-dotnet/-java/-python/-phoenix`, `:-compose`) | `{hono,dotnet,java,python}-oidc-e2e` | ✅ path-scoped. The two **compose** legs build images inside the runner: `auth-oidc-compose-e2e` (Hono) has the merge queue as its only pre-merge run (the `run-oidc` label runs it earlier); `elixir-oidc-e2e` is a frozen-target leg (re-mint PR, `run-frozen`, nightly). The native `dotnet/java/python` legs are frozen-target legs too (`docs/ci-gating.md` → "Frozen-target legs"). |
| **Runtime feature e2e** | One feature booted per backend against a real postgres: tenant isolation (`tenancy-e2e`), migrate-chain ≡ fresh-create + data survival (`migration-evolution-e2e`), cross-deployable broker eventing (`channels-e2e`), typed in-system calls (`api-call-e2e`), the LiveView route smoke + the Phoenix-embeds-React serve (`phoenix-ui-e2e`). | see "Running any CI gate locally" below | `tenancy-e2e` / `migration-evolution-e2e` / `channels-e2e` / `api-call-e2e` / `phoenix-ui-e2e` | ⚖️ split (2026-10-05): `migration-evolution-e2e` and `tenancy-e2e`'s `flat` cells are per-PR path-scoped (`phoenix-ui-e2e` is a frozen-target leg); the rest of `tenancy-e2e`, `channels-e2e` and `api-call-e2e` run in the **merge queue** (their only pre-merge run unless a `run-*` label asks earlier), as does `migration-evolution-e2e` |
| **Conformance — parity** | Cross-backend **OpenAPI / wire-shape** parity (the contract is identical across backends). | part of conformance | `conformance-parity.yml` | ✅ |
| **k8s build** | `generate system --k8s` → `helm lint` + `helm template \| kubeconform`. | `npm run test:k8s` | `k8s-build.yml` | ✅ |
| **Pairwise corpus** | Generated feature×feature / feature×adapter **crossings** (capability × storage shape × authz × persistence adapter) get an answer, not an exception — plus node `tsc` and `psql -f` schema-load over an all-pairs cover. The intersections the one-fixture-per-feature corpus structurally cannot reach (#2412, #2387/#2391, #2492). See [`docs/audits/pairwise-corpus-findings-2026-08.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/pairwise-corpus-findings-2026-08.md). | `npm run test:pairwise-corpus` (+ `:-tsc` / `:-schema-load`) | `pairwise.yml` | ⚖️ split: the **generation sweep** is per-PR path-scoped (draft-gated, about 6 min on 4 cores, one test file per backend and persistence adapter, no toolchain); the `tsc` compile oracle and the `psql` schema-load oracle run nightly / on the `run-pairwise` label (not in the merge queue — a discovery instrument) |
| **Compile sweeps** | Whatever validates clean **compiles**: about 2,000 small models on node and React/shadcn, plus the name slots, each putting one thing in one place — a value type in a position (plain, `?`, `[]`) or under a storage shape, a return kind on an entry, a store read a handler answers with, `currentUser` in an expression, one name declared by two contexts of a deployable, and a name the emitters or the runtime kit write (a local, a type, a kit export) as an author's name — a type's name in every module an author's type lands in, the names built from the model included; and a declaration the emitters bind in lower case (`schema.orders`) under every reserved word and the names it can meet in its own modules. It also compiles every corpus fixture node runs with `persistence: mikroorm`, which no other gate type-checks. A cell compiles or is refused with a `loom.*` code; the ones that do neither are [`test/sweeps/known-failures.ts`](../test/sweeps/known-failures.ts), grouped by issue, and that list only shrinks: a listed cell fails the gate when it compiles, and when it reports any error its groups do not name. **It undercounts:** generated code casts at its seams (`as unknown as …`, `unknown` results), and `tsc` does not look behind a cast, so a cell that compiles can still carry the wrong value. It also cannot tell a wrong refusal from a right one, and it boots nothing. | `npm run test:compile-sweep` (about 12 min on 4 cores, 2 GB per shard) | `pairwise.yml`, inside `compile oracle (node)` | ✅ per-PR (path-scoped, draft-gated) and nightly; not in the merge queue |
| **Pack spacing — DOM** | The cross-pack spacing contract measured in a real browser (`getComputedStyle`) instead of read off the templates: the distances a library actually renders, plus the phone-width check that no pack scrolls the DOCUMENT sideways. The template half runs in the fast suite (`test/generator/_packs/pack-spacing-contract.test.ts`); this half needs a booted generated app per pack, so it takes the URLs of ones you already have running. | `LOOM_PACK_SPACING_URLS='{"react-mantine":4200}' npm run test:pack-spacing-dom` (or `node scripts/measure-pack-spacing.mjs '{…}' --out measures.json`) | — (local / on-demand) | ❌ opt-in |
| **Multi-backend store** | The same model answers the same on every backend: a corpus fixture's one `platform: __PLATFORM__` deployable is re-targeted at each backend and each variant boots as its own GENERATED compose stack (its own database and redis), and one request script runs against each. **Wire** — every backend's recording (status, `x-cache-status`, the normalised body of each step — an order with a required and an optional value object and a contained part, written and read back — and the stored cache entry's key and fingerprint) equals the first booted member's. **Database** — on each stack, the null-consistency CHECK refuses a half-absent optional value object and rows written straight to the table read back with the absence rule. **Cache** — on each stack, a read after a flush is a miss and the next a hit, a stored entry answers its stored body after the row changed under it and replays its etag, and each of the six unreadable entry shapes is a miss and then a hit. A member the generator refuses (or that does not build or boot), or a known disagreement, is a `multiBackend.xfail` row in the fixture's sidecar. | `npm run test:multi-backend` (`LOOM_MB_MEMBERS=node,elixir` narrows it); `npm run test:shared-storage` runs it on `node,python` only (behind a TLS proxy add `LOOM_E2E_CA_DIR=<dir of *.crt>` and `LOOM_E2E_GRADLE_INIT=scripts/gradle-central-mirror.init.gradle.kts`) | `multi-backend-e2e.yml`, `conformance-parity.yml` | ✅ path-scoped (the cache plan, the by-id cache emitters, the shared-schema renderers, the harness and its fixture); nightly on `main` |
| **Conformance — full** | The DSL-emitted behavioral `test e2e` suites against the **full docker stack** (all backends + Postgres). | `LOOM_E2E=1 npm run test:e2e` | `conformance-full.yml` | ❌ nightly / `run-conformance` label |
| **k8s cluster e2e** | One backend's chart installed into a `kind` cluster + Postgres; real read/write round-trips through the migrated DB. | `npm run test:k8s-e2e` | `k8s-e2e.yml` | ❌ nightly / `e2e-k8s` label |
| **Playground e2e** | The browser playground end to end (editor → generate → **in-browser** bundle → boot → preview) against the production build. Network-gated (esm.sh / jsdelivr / npm). | `cd web && npx playwright test` | `playground-e2e.yml` | ❌ **post-merge** / daily / dispatch |

*Per-PR column verified against the workflow `on:` blocks 2026-10-05, after wave C3 packet 3e moved the last never-gating runtime legs pre-merge (`docs/ci-gating.md` → "The never-gating legs, re-measured (2026-10-05)"); wave G1 of [`docs/new-plan/verification-waves-2026-09.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/verification-waves-2026-09.md) had promoted the obs, native-OIDC, SPA-smoke and VO legs before it. Nothing re-tests on `push: main` since 2026-10-20 (`docs/ci-gating.md` → "Post-merge net").*

## Choosing where a new test goes

Walk these in order; stop at the first match.

1. **New/changed grammar, validator, macro, lowering, or IR shape** →
   fast vitest suite (`test/{language,macro,ir,...}`). Add a parsing test
   + a negative validator test where relevant. After a grammar edit,
   re-run `langium:generate` and commit the output.

2. **A backend/frontend now *emits* something new or different** → first
   ask what the claim is about.
   - **What the code *does*** (a status, a value, a persisted row, rendered
     text) → step 4. Use one corpus fixture with a `test e2e` block and a
     wire golden, which runs on every backend. Don't write per-target
     string copies of it.
   - **What no compile or booted tier can observe** (absence, "does not
     emit X"; import hygiene; spelling with no wire effect; wiring nothing
     boots) → a fast vitest **generator test** (`test/generator/<platform>/`),
     string-matching the emitted source. Say in the test which of these it
     is. `test/system/string-tier-ratchet.test.ts` caps this tier per
     target. Raising a ceiling needs a reason in the PR body for why the
     claim can't be a corpus fixture.
     A frozen target's directory takes no new string-tier assertion at
     all: its ceiling is its exact count, and
     `test/system/frozen-output-lock-<k>.test.ts` already fails on any
     change to what it emits.

   If the emitted shape is captured in a baseline fixture
   (`test/fixtures/baseline-output/`, regenerated via
   `scripts/capture-baseline-fixture.mjs`), regenerate it.

3. **The emitted code might not *compile*** (a new import, type, or
   dependency) → the matching per-backend / generated-frontend **build**
   gate. Run at least one `LOOM_TS_BUILD=1` / `LOOM_REACT_BUILD=1` pass
   locally.

4. **The emitted code must *behave* — domain logic, an api round-trip, a
   page form** → a behavioral tier:
   - api or pure-domain on the Hono backend → **behavioral api/unit**
     (it's already exercised if the example is in
     `test/behavioral/corpus.json`; add a `test e2e … against <node>`
     or aggregate `test` to the `.ddd`).
   - a React page/form round-trip → **behavioral ui** (add a
     `test e2e … against <react>`; the corpus case needs `"ui": true`).
   - cross-backend behaviour (.NET/Java/Phoenix/Python) → add the
     `test e2e` block to a corpus fixture with a node-minted wire golden
     (`test/behavioral/wire-golden/README.md`). Every backend's per-PR
     `behavioral-e2e*` leg replays it and diffs against the golden.
   - a hand-written `extern` body's runtime behaviour → a corpus fixture
     that ships the filled-in implementation under
     `test/fixtures/corpus/hatches/<id>/<backend>/`, at the paths
     `ddd scaffold` writes it to under the output dir. The runner copies
     the tree in before `scaffold`, so `scaffold` keeps it and `generate`
     wires it; nothing generated changes. `extern-handlers-impl` is the
     node example.

5. **Cross-backend contract (OpenAPI / wire shape)** → **conformance
   parity** (per-PR). It's mostly automatic from `wireShape`; a new
   contract dimension goes in the parity harness.

6. **Something only observable in the real browser playground** (worker
   IO, service-worker handoff, iframe synthesis, IDB, in-browser npm
   bundle) → **playground e2e** (`web/e2e/`). Remember it's post-merge,
   network-gated, and self-skips when the sandbox can't reach the
   registry — so it's a signal, not a per-PR gate.

### Adding a corpus fixture

A corpus feature is two files in `test/fixtures/corpus/`: the `<id>.ddd` and
its manifest row `<id>.corpus.json` (`title`, optional `doc` / `note` /
`deployables`, `backends` — a list of backend keys or a named set from
`BACKEND_SETS` in `manifest.ts` — and the fixture's api-caller census pins
under `apiCaller`). `CORPUS` is discovered from the sidecars, so
fixtures added by different changes never conflict; the manifest refuses to
load on an unpaired `.ddd` or sidecar or a malformed sidecar.

A fixture with a `test e2e` block also enters the **api-caller census**
(`test/ir/api-caller-census.test.ts`). Before the first full run, make sure
its `test e2e` blocks:

- **call every derived route** of every aggregate a backend deployable serves
  — the crud `create` / `getById` / `update` / `destroy` / `all`, each
  declared operation and each find. An operation with no caller fails the
  census unless the sidecar pins it under `apiCaller.uncalled`
  (`"<operationId>": "<class>"`, a key of `R` in
  `test/ir/api-caller-census-pins.ts`); pins are for routes the `test e2e`
  surface cannot reach, not for tests nobody wrote.
- **pin the calls the census cannot attribute.** A workflow run or a
  projection read maps to no derived operation, so each such `api.*` call
  must be listed in the sidecar's `apiCaller.unattributed`. The census
  compares both sets exactly, so a pin that goes stale fails too.

A fixture with no `test e2e` block at all sets `apiCaller.e2eLess` to the
reason it has none.

### Per-fixture facts live with the fixture

Every fact a gate holds about ONE corpus fixture is a block in that
fixture's sidecar, never a row in a shared file. Two changes that add two
fixtures then edit disjoint files and merge cleanly in the queue.

| Sidecar key | Gate that reads it |
|---|---|
| `apiCaller` | api-caller census (`test/ir/api-caller-census.test.ts`) |
| `authzGate` — `{ "<surface>": "<R class>" }` | authz gate census (`test/ir/authz-gate-census.test.ts`); the class must describe a gate the surface carries |
| `authzLadder` | the behavioural runners' authz ladder, and the authz gate census |
| `typing` — `{ "<class>": { n, why, issue? } }` | typing differential (`test/system/typing-differential.test.ts`) |
| `behaviouralAbsent` — the reason | gate ledger (`test/system/gate-ledger.test.ts`) |
| `behavioural.xfail.<leg>` | the behavioural legs' expected failures (`test/behavioral/expected-failures.test.ts`) |
| `multiBackend.xfail.<member or check>` | the multi-backend harness's expected failures (`test/multi-backend/`); a fixture with the key is booted by the harness |

A twin fixture (the same `.ddd` with one realization knob changed) declares
`"inherits": "<parent id>"` and takes its parent's `apiCaller`,
`authzGate`, `typing` and `behaviouralAbsent` blocks; a block it declares
itself replaces the parent's. The rows are still checked against the twin's
own surfaces, so a row that does not hold there fails on the twin.

A number that is a pure function of the rows (a per-class tally, a row count)
is computed, not pinned. A list that every change appends to is one file per
entry — the live fences are `test/_helpers/live-fences/<NNNN>.txt` — or a
keyed map sorted one entry per line. A new shared ledger needs a stated
reason in the change that adds it: why its rows are not facts about one
fixture, and why concurrent additions will not land on the same lines.
`npm run test:ledger-collision` builds two branches from the current tree that
each add a corpus fixture with its pins, typing row and expected failure,
merges them, and runs the gates that read those facts on the merged tree; the
corpus job in `test.yml` runs it on every PR. A gate that starts reading a new
per-fixture fact from a shared file fails it, so the fact goes in the sidecar
and the script learns to write it.

### Test infrastructure / emulation

The external services a generated app talks to — mail, object storage, a remote
REST api, an OIDC issuer, a message broker — are emulated ONCE, in
`src/emulation/`: one pure model per service, built by a factory, with no
`node:` import, no `web/` import and no worker or DOM global. Two hosts wrap the
same models in a transport and nothing else:

- the **browser playground's infra worker** (`web/src/runtime/infra/`) holds one
  instance of each, routes the infra protocol to it and hands it the OPFS
  `BlobStore` (see [`playground.md`](playground.md#resource-fakes));
- the **Node test kit** (`test/support/fakes/`) serves per-case instances over
  loopback ports for the services that cannot run for real.

Two gates hold the split. `test/emulation/emulation-census.test.ts` fails when
the core stops being pure or a host file carries a model's state or wire
semantics. `test/emulation/contract.ts` is the one behaviour suite for the
models; it is parameterised by host, `contract.test.ts` runs it over the
in-process core, and a transport-backed host reruns it unchanged.

### Behavioral corpus constraint

The docker-free behavioral tiers (`test/behavioral/`) require each corpus
system to have **exactly one `platform: node` (Hono) deployable**, so the
host-agnostic, path-matched dispatch is unambiguous. Multi-backend
systems (`examples/showcase.ddd`, `examples/acme.ddd`) stay in the docker
`conformance-full` leg. See `test/behavioral/README.md` for the full
runner mechanics (one-origin serving, async-spawn, the DoD rollup).

### Broker and object-store sidecars for the behavioural legs

A corpus case whose model declares a `rabbitmq`, `redis` or `kafka` storage runs against
a real, digest-pinned broker (`test/support/fakes/broker-sidecar.mjs`). The kit starts
it with `docker run` locally, or uses the workflow's `services: rabbitmq`
container when `LOOM_FAKE_AMQP_URL` names one. The case's generated
`broker-init` definitions are imported, so the backend runs with the vhost,
user and permissions it is deployed with. Its publishes reach the wire golden
as `{ exchange, routingKey, type, count }` rows. A case with an `s3` storage
likewise runs against a pinned `adobe/s3mock` container
(`test/support/fakes/s3-sidecar.mjs`, CI: `services: s3`, `LOOM_FAKE_S3_URL`),
and its objects reach the golden as sorted `{ bucket, key, size, contentType }`
rows read back over the S3 API. They land in the golden's `effects` under
`broker` and `objects`; the `resources`, `handler-resource-ops`,
`channels-broker` (rabbitmq), `channels-broker-workflow`, `channels-broker-redis`
and `channels-broker-kafka` corpus fixtures witness them on every leg. A
`localDisk` object store needs no container: the kit hands each resource an
empty temporary directory through `<RES>_DIR` (`test/support/fakes/local-disk.mjs`)
and records its stored objects as `{ resource, key, size }` rows under
`files`, leaving out the metadata file each backend keeps beside an object;
`resources-localdisk` witnesses it. The node leg boots a channel-bound deployable through its
generated `bootApp`, the only place its broker transports exist, and before it
stops it waits for the outbox relay to drain, so its publishes, durable ones
included, reach the sidecar too. The real-process legs read the broker
effects only once no outbox row in their Postgres is still owed delivery, for
the same reason: a durable event leaves on the relay's own poll. A kafka sidecar runs per case, started from
the case's compose environment, so its SASL users are the deployed ones. A
corpus fixture whose `<id>.corpus.json` says `"fakes": { "broker": "after-boot" }`
gets its broker behind a boot gate: a loopback proxy that refuses every
connection until shortly after the backend's first attempt. Every runner calls
`fakes.backendStarting()` right before the backend starts, so the broker is down
for exactly the boot, and a backend that cannot boot without it fails its cell. `npm run test:fakes-docker` runs the kit's
own container tests.

### External services and the `effects` golden

The behavioural legs boot a backend against **the external services its model
declares**, real wherever they can run: a digest-pinned Mailpit for `smtp`, the
broker and object-store sidecars above. A service that cannot run for real (a
third-party `restApi`, the SaaS mailers `ses` and `sendgrid`) is an
**in-process fake**: a loopback transport over a model of the emulation core (`src/emulation/`, see "Test infrastructure /
emulation"). `test/support/fakes/sidecars.mjs` reads which services a case needs
off its model, starts them, and hands the backend the env its emitted client
already reads — the host override `resourceHostEnvVar` names in
`src/util/resource-env.ts`. What the backend sent — the mail in
Mailpit's inbox, the requests the restApi fake answered, the broker publishes,
the objects stored — lands in the wire recording's `effects` section and is
diffed against the golden on every leg, so a mail's envelope or a remote call's
path and body is asserted by golden, not by emitted text. A new service
implements `start(opts) → { kind, env, observe(), reset(), stop() }` and
registers its storage type in `sidecars.mjs`; `test/support/fakes/coverage.ts`
says which fake backs each source type. A pair every backend refuses at validate is a
`refused` row naming its diagnostic code; the census proves it by validating a
model that binds the pair, and fails the day the code stops firing.

### Behavioral UI runner pass/fail semantics

Every Playwright-driven behavioral UI runner (`run-ui.mjs`, `run-heex-ui.mjs`,
`paged-ui.mjs`) classifies the JSON report through the one pure helper
`test/behavioral/playwright-outcome.mjs`. A test that did not run — Playwright
reports it as `skipped` with `ok: true`, e.g. after a failed `beforeAll` — is a
**failure**, as is an empty run or a report-level error: a probe that never
reached an assertion proves nothing. A deliberate `test.skip`/`test.fixme` passes
only when it is listed in an explicit `allowSkips` entry (`{ title, reason }`).
Direct-probe cases that do not use Playwright keep their own counting.

Those runners launch the Chromium their pinned `@playwright/test` expects. When that revision is not installed under `PLAYWRIGHT_BROWSERS_PATH` (default `/opt/pw-browsers` in the sandbox), `test/behavioral/browser-fallback.mjs` runs the suite through a generated wrapper config using `LOOM_CHROMIUM_PATH` (the one knob; `LOOM_PW_CHROMIUM` is a deprecated alias, read in the same place, and loses when both are set), else `<store>/chromium`, else the newest installed `chromium-*` build. The in-harness `chromium.launch()` callers (`run-ui*.mjs`, `i18n-ui.mjs`) spread `chromiumLaunchOptions(chromium.executablePath())` from the same module into their launch call. Both paths are a no-op whenever the pinned revision is present.

### Why so many gates

Structural tests prove code is *emitted*; they can't catch a generated
form that submits a malformed value, a backend that 500s on a real
round-trip, or a duplicate-React bundle. Those only fail when the code
*runs* — which is what the behavioral/runtime/conformance tiers exist
for. Conversely, booting a docker stack to assert a string appears in a
file would be absurdly slow. Put each assertion at the **lowest altitude
that can actually catch the failure**.

**In a fresh `git worktree`, run `npm install` first.**
`test/platform/packaging-split-fs-discovery.test.ts` and
`packaging-split-core-pkg.test.ts` call `discoverBackendsFs(repoRoot)`, which
resolves the `node_modules/@loom/backend-hono-v4|v5` workspace symlinks; a
worktree with no `node_modules` fails both although the code is fine.

### Proving a toolchain change neutral — `scripts/compare-toolchains.mjs`

A refactor that claims "no behaviour change" (a typing-pass cutover, an IR
reshape, an emitter dedup) proves it against the models the repo already has:

```bash
node scripts/compare-toolchains.mjs                       # base = merge-base with origin/main
node scripts/compare-toolchains.mjs --match examples/     # a subset, for a quick look
node scripts/compare-toolchains.mjs --only diagnostics    # skip the generate leg
```

It builds the base in a detached worktree, then compares two legs over every
tracked `.ddd`. The first is `ddd parse --json` diagnostics; the second is
`ddd generate system` output, byte for byte, for each model the base validates.
Each side reads its own copy of the sources, because `generate system` writes
`<dir>/.loom/<model>.migration-history.json` next to the model and reads it back
on the next run. Exit 0 means identical, 1 means a difference (listed in
`<out>/report.json`). The full run takes about an hour on 4 cores. Put the
result in the PR body; if the change is meant to move some output, list the
intended differences there.

### Proving a HEEx walker change byte-identical — `scripts/heex-corpus-diff.mjs`

A change to the Phoenix/HEEx page walker (`src/generator/elixir/heex-*.ts`, or
the shared walker HEEx renders through) proves itself against the HEEx corpus
in a few minutes instead of an hour:

```bash
npx tsc -b                                              # the script reads out/
node scripts/heex-corpus-diff.mjs capture /tmp/heex-base   # on the base commit
node scripts/heex-corpus-diff.mjs diff /tmp/heex-base      # on the change; exit 1 on a diff
node scripts/heex-corpus-diff.mjs coverage                 # which heex primitives and
                                                           # WalkResult accumulators the corpus reaches
```

The corpus is every system that can host a LiveView ui: each `.ddd` under
`examples/`, `web/src/examples/`, `journey/` and `test/e2e/fixtures/` with a
`platform: elixir` deployable, `test/behavioral/heex-ui.ddd`, every corpus and
templated fixture instantiated on `elixir`, the showcase's three uis
self-hosted on Phoenix, and `test/fixtures/heex-showcase.ddd`. Only the files
the HEEx walker and the HEEx design pack render are kept (`*_web/live/**`,
`*_web/components/**`), so unrelated emitter churn neither hides a HEEx change
nor shows up as one. An input that fails to generate records its error text,
so breaking generation is a diff too.

The diff only proves the renders the corpus reaches. `test/fixtures/heex-showcase.ddd`
is the coverage floor: `test/generator/elixir/heex-coverage.test.ts` fails when
any primitive with a `heex` renderer, or any `WalkResult` accumulator, is not
reached by it. A new HEEx renderer or accumulator extends that fixture.

### Proving a frontend change byte-identical — `scripts/capture-frontend-snapshot.mjs`

`scripts/capture-corpus-snapshot.mjs` walks the corpus fixtures, and no corpus
fixture declares a `ui`, so it says nothing about a frontend emitter. The
frontend snapshot captures the systems that carry frontends: every tracked
`.ddd` outside `test/fixtures/corpus/`, generated as written, plus each React
build example (`test/e2e/react-build-cases.ts`) under each React build pack.
Capture each side from its own clean worktree:

```bash
npx tsc -b                                                        # the script reads out/
node scripts/capture-frontend-snapshot.mjs /tmp/fe-before.json    # on the base commit
node scripts/capture-frontend-snapshot.mjs /tmp/fe-after.json     # on the change
node scripts/capture-frontend-snapshot.mjs --diff /tmp/fe-before.json /tmp/fe-after.json
```

Each `.ddd` is built on its own, so a file that generates only together with
its imports records `validation-error` on both sides, and Vue, Svelte and
Angular examples run under the pack they declare.

### Proving a layout change is a move — `scripts/layout-move-diff.mjs`

A change to where generated code lives cannot be byte-identical: paths,
namespaces, packages, module names and imports all move. The move diff
generates every corpus fixture on each backend (`dapper` and `mikroorm` as
their own columns) from two built checkouts and explains each difference as
**moved** (the same file, modulo paths, namespaces and imports, at a new path),
**regrouped** (the same top-level declarations cut into different files, e.g. a
barrel split per context) or **path-bearing** (a build or config file such as a
Dockerfile, `.csproj` or `mix.exs`, whose line diff it prints for review).
Anything else is reported as `CHANGED` and fails the run:

```bash
git worktree add ../loc-base origin/main && (cd ../loc-base && ln -s ../Loc/node_modules . && npx tsc -b)
npx tsc -b
node scripts/layout-move-diff.mjs --before ../loc-base --backend dotnet,dapper [--show]
```

Qualified names are reduced by what either tree declares (C# namespaces, Java
packages, Python modules, Elixir modules), so a swap between two declarations
of one simple name is invisible to it; the backend's compile leg catches that.
`--ddd <file>` adds a model generated as written.

### A written claim names what holds it

A decision record ends with an `**Enforced by:**` line, and a universal claim
in a reference doc ("every backend …", "all five …") is either made specific —
the plan module that decides it, or the backends it holds for — or carries a
marker on its own line after its paragraph: `<!-- gate: \`<test or corpus
fixture>\` -->`, `<!-- review: docs/review-checklist.md#<anchor> -->` or
`<!-- tracked: #N — <what a gate would assert> -->`. A gate must be a test or
fixture CI runs, and for runtime behaviour a booted one; a `toContain` on
emitted source gates only what the string tier may claim. CLAUDE.md makes no
universal claim; it points at the reference doc that carries the marker.
`test/system/decision-gates.test.ts` and `test/system/doc-claims.test.ts` hold
both. The doc check finds claims by the spellings in its `CLAIM_PHRASES`
constant: that list is a tripwire, not a proof, and a reviewer who sees a
universal claim it missed extends it.

## Running any CI gate locally — the reverse index

**Every CI gate runs locally.** Do not push a commit just to see whether a
gate passes — that burns the shared ~20-slot runner pool and turns a
3-minute local check into an hour of queue. This table is the *reverse*
index: given a workflow (check) name, the local command that runs the same
thing. Prerequisites: **docker** = start the daemon first
(`dockerd >/tmp/dockerd.log 2>&1 &`, then wait for `docker info`); **pg** =
a Postgres on `127.0.0.1:5432` with user/password `postgres` (one
`docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:18-alpine`
serves every pg row below, or the suite starts its own sidecar where noted);
**mirror** = `LOOM_HEX_MIRROR=1` when hex.pm is unreachable through the
proxy (`docs/tools.md` → "Compiling generated backends in Docker" has the
full per-toolchain write-ups).

`npm run prequeue` runs the merge-queue gates on `origin/main` + HEAD in a throwaway worktree and prints every queue gate it did NOT run, with the reason. `scripts/prequeue-gates.mjs` holds one row per queue gate (`test/system/prequeue-gates.test.ts` pins it against `merge-queue-required-checks.ts`); whether a diff reaches a gate is read from that workflow's own `pull_request` `paths:` filter.

| Tier | Flag | What runs | Time (4 cores) |
|---|---|---|---|
| fast | (default) | `tsc -b`, test typecheck, lint, the whole vitest suite (unit + mocked + corpus), langium-generated, actionlint (with docker) | ~25 min (the suite: 24 min measured) |
| fast, censuses only | `--quick` | the vitest suite is replaced by the whole-tree censuses | ~3 min (measured) |
| heavy | `--heavy` | the generated-project builds and the behavioural leg the diff reaches | up to ~3 h if a shared seam reaches all of them |
| runtime | `--runtime` | the docker runtime legs (migrations, tenancy, channels, api-call, OIDC) the diff reaches | up to ~4 h |

`--plan` prints the run / not-run list without running anything. The merge queue runs every gate on every group, so a gate prequeue skipped can still eject the train.

Completeness is pinned by `test/system/local-run-mapping.test.ts` — every
workflow file must have a row here, so a new gate without a local recipe
fails the fast suite.

| Workflow | Local command | Needs |
|---|---|---|
| `test.yml` | `npm test` (8 shards: `-- --project unit --project mocked --shard=i/8`, balanced by `test/_helpers/shard-weights.json`, which `scripts/measure-shard-weights.mjs --logs` rebuilds from the logs of green CI jobs; corpus job, 4 shards: `-- --project corpus --shard=i/4` (shard 1 also runs the ledger step: `npm run test:ledger-collision`); nightly coverage: `npm run test:coverage`, which runs under a 90 s `testTimeout` because v8 instrumentation roughly doubles wall time — the uninstrumented suite keeps its 30 s budget); lint job: `npm run lint && npm run test:biome-gen && npm run test:typecheck && npm run test:contrast && cd web && npx tsc -b && npm run test:ddl` | — |
| `langium-generated.yml` | `npm run langium:generate && git diff --exit-code src/language/generated` | — |
| `workflow-lint.yml` | `docker run --rm -e SHELLCHECK_OPTS=--severity=warning -v "$PWD":/repo -w /repo rhysd/actionlint:latest -pyflakes= -color .github/workflows/*.yml` (CI's flags; without them shellcheck's style findings fail it) | docker |
| `pr-gate.yml` | nothing to run — it aggregates the other checks; its decision core: `npx vitest run test/system/pr-gate.test.ts` | — |
| `hono-build.yml` | `npm run test:tsc` | — |
| `dotnet-build.yml` | `npm run test:dotnet` (no host SDK? build in `mcr.microsoft.com/dotnet/sdk:10.0`) | docker |
| `java-build.yml` | `npm run test:java` — host JDK is too old; build in `gradle:9-jdk25` per `docs/tools.md`. CI compiles at javac `-Xlint:all -Werror` through `test/e2e/support/java-werror.init.gradle`: pass it with `-I` on a hand-run `gradle`, or copy it into `~/.gradle/init.d/` for `npm run test:java` (and remove it afterwards — init.d applies to every Gradle build on the machine) | docker |
| `python-build.yml` | `npm run test:python` (uv on host) | — |
| `elixir-vanilla-build.yml` | `LOOM_HEX_MIRROR=1 npm run test:phoenix` (one job, `PARALLELISM` fixtures at a time, dependencies built once per dependency set — `test/e2e/support/mix-workspace.ts`; narrow with `LOOM_PHOENIX_VANILLA_BUILD_CASE=<f>.ddd[,…]`) | docker, mirror |
| `corpus-build.yml` | `npm run test:tsc-corpus` / `test:dotnet-corpus` / `test:java-corpus` / `test:python-corpus` (narrow: `LOOM_CORPUS_<BACKEND>_CASE=<feature>`; the tsc and python legs run `PARALLELISM` features at a time — tsc installs each distinct dependency set once, python seeds every mypy run from one warm cache; the java leg runs javac at `-Xlint:all -Werror` — reproduce as in the `java-build.yml` row; the dotnet leg also builds the emitted `Tests/<Ns>.Tests` xUnit project `/warnaserror` and runs it with `dotnet test`, `*IntegrationTests` filtered out — waivers in `DOTNET_TEST_WAIVERS`, stale entries fail) | docker (java/dotnet) |
| `corpus-elixir-build.yml` | `LOOM_HEX_MIRROR=1 npm run test:elixir-corpus` (one job, `PARALLELISM` features at a time, dependencies built once per dependency set; narrow with `LOOM_CORPUS_ELIXIR_CASE=<id>[,<id>…]`; per project: prod `mix compile --warnings-as-errors` + `ecto.migrate`, then `MIX_ENV=test mix test --warnings-as-errors` on the emitted ExUnit suite — waivers in `ELIXIR_TEST_WAIVERS`, stale entries fail) | docker, mirror |
| `queue-same-tree.yml` | `npx vitest run test/system/queue-same-tree.test.ts test/system/queue-same-tree-wiring.test.ts` (reusable; decides whether a merge-queue run would repeat what the PR already ran on the same tree; the rules are in `scripts/queue-same-tree.mjs`) | — |
| `frozen-scope.yml` | `node scripts/frozen-scope.mjs` (reusable; decides whether a frozen-target leg runs — reads `EVENT`, `LABELS`, `PR`, `REPO`; the decision itself is pinned by `test/system/frozen-scope.test.ts`) | — |
| `generated-react-build.yml` | `npm run test:tsc-react` (shard: `LOOM_REACT_BUILD_CASE=<ddd>:<pack>`) | — |
| `generated-vue-build.yml` | `npm run test:vue-build` | — |
| `generated-svelte-build.yml` | `npm run test:svelte-build` | — |
| `generated-angular-build.yml` | `npm run test:angular-build` | — |
| `generated-feliz-build.yml` | `node scripts/feliz-scaffold-smoke.mjs` (+ the other `scripts/feliz-*-smoke.mjs` scenarios; needs dotnet 10 — container works) | docker |
| `generated-flutter-build.yml` | `flutter analyze` + `flutter build web` over generated output — Flutter SDK container recipe in `docs/tools.md` → "Compiling generated FRONTENDS locally" | docker |
| `generated-react-e2e.yml` | `npm run test:react-e2e` (pack via `LOOM_REACT_E2E_PACK`) | — |
| `generated-vue-e2e.yml` | `npm run test:vue-e2e` | — |
| `generated-svelte-e2e.yml` | `npm run test:svelte-e2e` | — |
| `generated-angular-e2e.yml` | `npm run test:angular-e2e` | — |
| `behavioral-e2e.yml` | `cd test/behavioral && npm ci && node run.mjs` (PGlite — no docker) | — |
| `behavioral-e2e-python.yml` | `cd test/behavioral && node run-python.mjs` | pg |
| `behavioral-e2e-dotnet.yml` | `cd test/behavioral && node run-dotnet.mjs` | pg |
| `behavioral-e2e-dapper.yml` | `cd test/behavioral && node run-dapper.mjs` | pg |
| `behavioral-e2e-java.yml` | `cd test/behavioral && node run-java.mjs` | pg |
| `behavioral-e2e-elixir.yml` | `cd test/behavioral && node run-elixir.mjs`, then the shared-database leg: `LOOM_BH_ELIXIR_SCHEMA=shared node run-elixir.mjs --value-objects <cases>` (every case declaring a value object, plus the case list in the workflow; no flag and no list runs the whole corpus) | pg, mirror |
| `behavioral-e2e-mikroorm.yml` | `cd test/behavioral && node run-mikroorm.mjs` | pg |
| `behavioral-ui-e2e.yml` | `cd test/behavioral && node run-ui.mjs` (then `node paged-ui.mjs`, `node can-ui.mjs`, `node route-read-ui.mjs`, `node membership-form-ui.mjs`, `node form-access-ui.mjs`, `node visitor-checkout-ui.mjs`, `node dropdown-ui.mjs`, `node i18n-ui.mjs` — the translated-locale leg, all four static-bundle frontends). | — |
| `behavioral-ui-vue-e2e.yml` | `cd test/behavioral && node run-ui.mjs sales-system-vue` (the emitted smoke spec over the static Vue/Vuetify pages; same harness as the React cell) | — |
| `behavioral-heex-ui-e2e.yml` | `npm run test:behavioral-heex-ui`, then `npm run test:behavioral-heex-i18n` (add `LOOM_HEX_MIRROR=1` behind a TLS-fingerprint proxy) | pg, mirror |
| `conformance-parity.yml` | `LOOM_E2E=1 LOOM_E2E_PARITY_ONLY=1 LOOM_E2E_STRICT_PARITY=1 npx vitest run test/e2e/e2e.test.ts` (the showcase generated once per backend, each booted as its own stack in turn; every served OpenAPI document against the reference and pairwise; `LOOM_E2E_PLATFORMS=node,python` narrows the set), then `npm run test:shared-storage` (the generated compose stack with deployables on two storages, then the multi-backend harness on `node,python`: the same model booted as one stack per backend, each held to the same wire) | — |
| `conformance-full.yml` | `LOOM_E2E=1 npm run test:e2e` | docker |
| `conformance-attack-nightly.yml` | `npm run test:leaks`, then `LOOM_CONFORMANCE_DATABASE_URL=postgres://… npm run test:conformance-gate`; its `row-security` job: the same two with `rowSecurity: on`, then the behavioural corpus on both adapters (the commands: [`conformance.md`](conformance.md#the-attack-sweep)) | docker, pg |
| `mock-runtime.yml` | `npm run test:mock-runtime` | — |
| `differential-report.yml` | `LOOM_DIFF_REPORT=1 npx vitest run test/e2e/e2e.test.ts` | docker |
| `schema-load.yml` | `npm run test:schema-load` (or point `LOOM_MIGRATION_PG_URL` at a running pg) | docker |
| `pairwise.yml` | `npm run test:pairwise-corpus` (per-PR leg) · `test:pairwise-corpus-tsc` (which also runs `test:compile-sweep`; one shard: `LOOM_COMPILE_SWEEP=1 npx vitest run test/e2e/compile-sweep-1of4.test.ts`) · `test:pairwise-corpus-schema-load` (or `LOOM_MIGRATION_PG_URL`); narrow the compile leg to one case with `LOOM_PAIRWISE_COMPILE_CASE=<case-id>`, or run one of N slices of the leg and its sweeps with `LOOM_COMPILE_SHARD=i/N` (0-based; `test:tsc-corpus` takes it too), dump the composed sources with `LOOM_PAIRWISE_DUMP=<dir>`, get the verdict census with `LOOM_PAIRWISE_REPORT=<file>` (each part of the sweep appends to it); sweep one part with `LOOM_PAIRWISE=1 npx vitest run test/pairwise/generation-sweep-java-default.test.ts` | docker (schema-load leg) |
| `schemathesis.yml` | `npm run test:schemathesis{,-python,-java,-dotnet,-elixir}` (needs `uv tool install schemathesis==4.24.3 -c test/behavioral/schemathesis-constraints.txt` (the workflow's pins — an unpinned `jsonschema-rs` ≥ 0.56 or `hypothesis` ≥ 6.170 crashes the fuzzer on every parameterised operation) + `cd test/behavioral && npm ci`; the four booted legs need a pg and must run ONE AT A TIME against it — each resets the schemas per case) | docker (all but node) |
| `migration-evolution-e2e.yml` | `npm run test:migration-evolution{,-python,-java,-dotnet,-elixir}` | docker |
| `runtime-role-e2e.yml` | `npm run test:runtime-role` | docker (postgres) + host `psql` |
| `tenancy-e2e.yml` | `npm run test:tenancy{,-python,-java,-dotnet,-elixir}` + `test:tenancy-hierarchy{,-python,-java,-dotnet,-elixir,-mikroorm,-dapper}` + `test:tenancy-tenant-context{,-python,-java,-dotnet,-elixir}` (or `LOOM_TENANCY_PG_URL`) | docker |
| `hono-obs-e2e.yml` | `npm run test:obs` | — |
| `dotnet-obs-e2e.yml` | `npm run test:obs-dotnet` | docker |
| `java-obs-e2e.yml` | `npm run test:obs-java` (or `LOOM_OBS_PG_URL`) | docker |
| `python-obs-e2e.yml` | `npm run test:obs-python` (or `LOOM_OBS_PG_URL`) | docker |
| `elixir-vanilla-obs-e2e.yml` | `npm run test:obs-phoenix` | docker |
| `hono-oidc-e2e.yml` | `npm run test:auth-e2e` (dockerized Keycloak) | docker |
| `dotnet-oidc-e2e.yml` | `npm run test:auth-e2e-dotnet` | docker |
| `java-oidc-e2e.yml` | `npm run test:auth-e2e-java` | docker |
| `python-oidc-e2e.yml` | `npm run test:auth-e2e-python` | docker |
| `elixir-oidc-e2e.yml` | `npm run test:auth-e2e-phoenix` | docker, mirror |
| `auth-oidc-compose-e2e.yml` | `npm run test:auth-e2e-compose` (full generated compose stack + dev Keycloak) | docker |
| `elixir-vanilla-vo-e2e.yml` | `LOOM_VO_E2E_PHOENIX_VANILLA=1 npx vitest run test/e2e/vo-roundtrip-elixir-vanilla.test.ts` | docker, mirror |
| `phoenix-ui-e2e.yml` | `npm run test:phoenix-ui-e2e` | docker, mirror |
| `api-call-e2e.yml` | `LOOM_API_CALL_CALLER=<node\|python\|dotnet\|java\|elixir> npm run test:api-call` (pg via `LOOM_API_CALL_PG_URL`; elixir caller adds mirror) | pg |
| `channels-e2e.yml` | `npm run test:channels` family — `test:channels{,-mikroorm,-python,-dotnet,-java,-elixir}`, `-rabbit*` (incl. `-rabbit-mikroorm`), `-kafka*`, `-auth` (pg via `LOOM_CHANNELS_PG_URL`; redis/rabbit/kafka via docker; the two `*-mikroorm` legs are the redis/rabbit suites with `LOOM_CHANNELS_PERSISTENCE=mikroorm` and their own container names, and `-rabbit-dotnet-dapper` is the .NET rabbit suite with `LOOM_CHANNELS_PERSISTENCE=dapper`; every suite allocates its host ports, so they run beside the default ones — the RABBIT one is the durable/outbox-relay leg) | docker, pg |
| `email-e2e.yml` | `npm run test:email{,-python,-dotnet,-java,-elixir}` (pg; the SMTP sink is in-process unless `LOOM_MAILPIT_SMTP`/`LOOM_MAILPIT_API` name a Mailpit) | docker, pg |
| `multi-backend-e2e.yml` | `npm run test:multi-backend` (`LOOM_MB_MEMBERS` narrows it; behind a TLS proxy add `LOOM_E2E_CA_DIR=<dir of *.crt>` and `LOOM_E2E_GRADLE_INIT=scripts/gradle-central-mirror.init.gradle.kts`) | docker + compose |
| `lifecycle-e2e.yml` | `npm run test:lifecycle` (every backend; `LOOM_LIFECYCLE_CELLS=node,dotnet:dapper` narrows to `<backend>[:<persistence>]` cells; behind a TLS proxy add `LOOM_E2E_CA_DIR=<dir of *.crt>`) | docker + compose |
| `timer-e2e.yml` | `npm run test:timer` (all five backends; `LOOM_TIMER_E2E_BACKENDS=node,…` narrows; behind a TLS proxy add `LOOM_E2E_CA_DIR=<dir of *.crt>`) | docker + compose |
| `first-user-e2e.yml` | `npm run test:first-user-e2e` (behind a TLS proxy add `LOOM_E2E_CA_DIR=<dir of *.crt>`) | docker + compose, Playwright Chromium |
| `gateway-e2e.yml` | `npm run test:gateway-e2e` (behind a TLS proxy add `LOOM_E2E_CA_DIR=<dir of *.crt>`) | docker + compose, Playwright Chromium |
| `context-integration-e2e.yml` | `bash scripts/context-integration-e2e.sh <node\|python\|dotnet\|java\|elixir>` | pg |
| `k8s-build.yml` | `npm run test:k8s` (helm + kubeconform on PATH; `LOOM_KUBECONFORM_CACHE=<dir>` keeps the downloaded schemas) | — |
| `k8s-e2e.yml` | `kind create cluster` then `npm run test:k8s-e2e` (kind + kubectl + helm) | docker |
| `generated-a11y.yml` | `LOOM_A11Y_E2E=1 LOOM_A11Y_PACK=<pack> npx vitest run test/e2e/generated-a11y-e2e.test.ts` (Playwright chromium) | — |
| `size-boot-budget.yml` | `LOOM_SIZE_BOOT=1 npx vitest run test/e2e/size-boot-budget.test.ts` — one cell with `LOOM_SIZE_BOOT_CASE=<bundle:react/mantine \| boot:node \| …>` (the cells: `test/budget/size-boot-cells.ts`), the measurements with `LOOM_SIZE_BOOT_REPORT=<file>`; the ratchet core alone is the fast `test/budget/size-boot-ratchet.test.ts` | docker (boot cells) |
| `sast-generated.yml` | `LOOM_SAST=1 npx vitest run test/e2e/sast-generated.test.ts` (needs `semgrep` on PATH — `pip install semgrep`, or point `LOOM_SEMGREP=<bin>` at one); the registers + wiring alone are the fast `test/sast/sast-ruleset.test.ts` | semgrep |
| `shell-parity-e2e.yml` | `node test/behavioral/run-shell-parity.mjs [react vue svelte angular feliz flutter heex]` — builds each target's showcase shell and compares its landmark (aria) snapshot to the one golden; `feliz` needs dotnet on PATH, `flutter` needs `FLUTTER=<sdk>/bin/flutter` (`source /opt/loom-tc/env.sh` after `scripts/sandbox-bootstrap.sh dotnet flutter elixir`), `heex` boots postgres + mix like `behavioral-heex-ui-e2e.yml`. The pure half (normaliser, waivers) is `npx vitest run test/behavioral/shell-parity.test.ts`. | docker (heex), dotnet, Flutter SDK |
| `frontend-fullstack-e2e.yml` | `cd test/behavioral && node run-ui.mjs <case>` (non-React cases); the **flutter** cell is `npm run test:ui-flutter` (= `node test/behavioral/run-ui-flutter.mjs`) and needs the Flutter SDK on `PATH` (or `FLUTTER=/path/to/flutter`) plus `npx playwright install chromium`. **Both SDK cells run on the sandbox host** — `docs/tools.md` § "Compiling generated FRONTENDS locally" has the two recipes (`scripts/sandbox-bootstrap.sh dotnet` for the **feliz** cell, a `FLUTTER=` shim forwarding to `ghcr.io/cirruslabs/flutter:stable` for the flutter one), both measured green 2026-09-13; neither is CI-only. The **feliz-auth** / **flutter-auth** cells are `node run-ui-auth.mjs feliz` (needs `dotnet` on PATH; `scripts/sandbox-bootstrap.sh dotnet` puts SDK 10 on the host, then `source /opt/loom-tc/env.sh`) and `FLUTTER=<sdk>/bin/flutter node run-ui-auth.mjs flutter` | — |
| `playground-e2e.yml` | `cd web && npm ci && npm run e2e` (network-gated: esm.sh/jsdelivr/npm) | network |
| `playground-e2e-no-network.yml` | `cd web && npx playwright test --project=chromium <workspace/history/builder/requirements/editor specs>` + `node scripts/check-eager-chunks.mjs` | — |
| `playground-realm-check.yml` | `cd web && npm run e2e:realm` | — |
| `pages.yml` | `node docs/build.mjs && cd web && npm ci && npm run typecheck && npm run test:ddl && npm run e2e:smoke && npm run build` (deploy half is CI-only) | — |
| `ci-red-alarm.yml` | CI-only housekeeping (main-red notifier) — nothing to reproduce locally | — |
| `quality-delta.yml` | `node scripts/quality-delta.mjs --dry-run` (prints the full report, posts nothing; the Actions-API and R12 sections need `GITHUB_TOKEN` + `GITHUB_REPOSITORY`) | — |
| `cleanup-artifacts.yml` | CI-only housekeeping (artifact tidy) — nothing to reproduce locally | — |
| `cancel-dead-queue-runs.yml` | CI-only housekeeping (cancels runs of discarded merge-queue groups) — `node scripts/cancel-dead-queue-runs.mjs --dry-run` with `GITHUB_TOKEN` + `GITHUB_REPOSITORY` set lists what it would cancel | — |
| `pr-gate-watchdog.yml` | CI-only backstop (re-posts the `pr-gate` verdict on heads whose checks all finished) — its decision core: `npx vitest run test/system/pr-gate.test.ts` | — |
| `flake-budget.yml` | `GITHUB_TOKEN=<token> node scripts/flake-budget.mjs` (prints the report; add `--out r.json` for the issue payloads). Classification logic alone: `npx vitest run test/system/flake-budget.test.ts`. The issue-filing half is CI-only. Its `census-catches` job: `GH_TOKEN=<token> node scripts/census-audit/ci-catches.mjs --since <date>` (prints the per-census catch table; `--store <file>` extends a saved history) | network |
