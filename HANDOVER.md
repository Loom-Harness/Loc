# Handover: bug trains 17 and 18

## State (30 December, 02:20 UTC)

- **#9068 (train 16): merged.** Its seven issues are closed.
- **#9070 (train 17: #9041, #9065)**, branch `claude/bug-train-17`, ready for review, in CI: 85 passed, 24 running, none failed.
  - Nobody watches it now and it is **not armed**. Arm it (squash) once it is green **and #9054 is out of the merge queue** (still open at the time above).
  - `gh api -X PUT repos/loom-harness/loc/pulls/9070/ccr/auto_merge -f merge_method=squash`. Afterwards `auto_merge` may read null: the PR is then in the queue.
  - The coordinator wants one line when both trains are merged.
- **Train 18**, branch `claude/bug-train-18`, no PR yet. No conflict with main.
  - #8555 is done, with its proof, on both adapters.
  - #9039 and #9040 are neither started nor claimed. They wait for **#9064** (#8063): it changes the same lowering and migration code and brings `scripts/namesake-sweep.mjs`, the repro of #9040.
- **#9067** (filed by me, open): an upload or download of a `File` waits without end on a silent store.

## Decisions

- #9039: use the spelling the issue names, `Sales.Kind.offer -> deal`. I told the coordinator; no answer to that point yet. The grammar rule is `ColumnStep` in `src/language/ddd.langium`; its owner is a bare `ID`.
- #9040: the coordinator said to ask before anything new is refused.
- #9065 refuses models that compiled before. The coordinator agreed.
- #8555: `GET /api/<bases>/{id}` stays missing for `ownTable` bases; `docs/inheritance.md` gives it to `sharedTable` only.
- #9063: the 10 s limit covers every resource call; the bytes of a `File` have none (`upstreamTransfer`).

## Running the suites fast

- `npx tsc -b` first: the CLI runs `out/`.
- Never `vitest run test/system` plus a broad grep: that is 1000 files. Name the suites. About 550 files take 11 min in the background; do not cap them with `timeout`.
- One fixture: `cd test/behavioral && node run.mjs <case>` (Drizzle), `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/app node run-mikroorm.mjs <case>`, and `LOOM_TS_BUILD=1 LOOM_CORPUS_TSC_CASE=<case> npx vitest run test/e2e/corpus-tsc-build.test.ts`.
- A new golden: `LOOM_WIRE_UPDATE=1 node run.mjs <case>`, then MikroORM has to match it.
- `git push` takes about 10 min here (preflight). Collect all CI failures, then push once.

## Traps

- After a pause Postgres is down (`service postgresql start`) and so is `dockerd`. In a new container set the password: `alter user postgres password 'postgres'`, and `createdb app`.
- **A new corpus fixture needs an answer for every backend.** Node only: use a construct the frozen backends refuse and list them in `frozenRefused`. Check with `test/behavioral/expected-failures.test.ts`.
- It may also need: a typing row per bare `null` (`typing-differential`), a not-probed file (`LOOM_NOT_PROBED_UPDATE=1`, `test/conformance/probe-census.test.ts`), and pins for uncalled routes (`api-caller-census`, `authz-gate-census`).
- A new global in generated node code has to be classified in `test/system/reserved-type-names.data.ts`.
- A new `loom.*` code needs its message, a `code-docs` anchor, a sorted firing fixture and a line in `diagnostic-firing-table-keys.txt`.
- The run-level checks of a behavioural shard share one process: one that leaves work behind hangs the next. Test them together: `node run.mjs <check> <next check>`.
- Adding a label to a PR starts CI jobs again.
- A `.first` or `[0]` on an answer in a `test e2e` does not work; write `.first()`.
