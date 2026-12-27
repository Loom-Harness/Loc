# Handover: TOOL1 (conform, skeleton, `ddd test`, playground, node fixes)

State of 27 December 2026, 23:30 UTC. Nothing is in progress and nothing is uncommitted. FIX2 collects all branches; it has each name, head and issue.

## Branches

Already merged into `claude/fix2-train-11` (61a6384eba), nothing to do but land the train:

| Branch (`claude/tool1-…`) | Head | Issue |
|---|---|---|
| `skeleton-shapes-8863` | e9e9871bb1 | #8863 |
| `conform-reference-8869` | 6f4a547699 | #8869, #6863 |
| `stamped-invariant-8901` | 1af00c974f | #8901 |
| `action-hook-once-8899` | b0acfcaafa | #8899 |
| `masked-write-button-8902` | 959752ba59 | #8902 |
| `optional-part-union-8916` | 3a6f7ee295 | #8916 |
| `event-dispatcher-name-8065` | 4bf39b1111 | #8065 |
| `playground-e2e` | f72915ff05 | #8956, #8957, #8958, #7098 |
| `bundle-queued-8962` | 4ce4ffd5bc | #8962 |

**Not on a train yet**, for the next open one (11 if it still takes branches, else 12). All seven merge without conflict into `main`, into train 11 and with each other (textual merge checked, the combined tree was not tested):

| Branch (`claude/tool1-…`) | Head | Issue | Note |
|---|---|---|---|
| `frozen-query-body-8701` | 543ab150a9 | #8701 | |
| `diagnostic-once-8828` | ce744435f5 | #8828 | |
| `test-mikroorm-8965` | 2c49c7b82c | #8965 | |
| `send-keeps-omitted-8963` | 784c6e36c1 | #8963 | re-mints the wire golden of `operation-patch` |
| `actionable-warnings-8732` | 47308c8885 | #8732 | |
| `conform-narrowed-8762` | a22432e33f | #8762 (rest), #8842 | landing-page texts change too |
| `audience-claim-8760` | 46e3ed2d4e | #8760 | grammar change, see traps |

## Proven

- Each fix has a test that fails without it. Each branch passed its own tests and the push hook's typecheck and censuses. **No branch has run in CI.**
- #8760: unit tests with Cognito-shaped tokens, a generated compose stack with a real Keycloak (access token 200, ID token 401), `ddd test`, and `ddd conform` passes.
- Playground specs: the 10 that failed and the 20 that were never reached pass locally, one at a time.
- `stamp-invariants` and `union-optional-part` were booted on all five frozen legs. The expected-failure rows went to FIX2 by message, since a branch cut from train 11 cannot be pushed while the train conflicts with `main`. With the rows every leg exits 0.

## Not proven

- #8760 on a real AWS user pool; the browser login was not clicked; the playground's provider is covered by unit tests only.
- The full playground e2e job. I estimate 45 of its 65 minutes. Put the `run-e2e` label on the train PR to see it before the merge.
- The validation speed fix on the ERP example (#8957): the nightly run has to confirm it.

## Left

- Train 11: `expected-failures.test.ts` still fails on `workflow-start-once` (dotnet, dapper, java, python, elixir have no row). It is not my fixture, and FIX2 knows.
- Four bugs were queued for me and **not started**; they are free to claim:
  - #8977 `ddd diff` against the migration chain says "no wire changes" without comparing
  - #8967 `max()` / `min()` over a datetime in a projection answers a number
  - #8968 an optional value object in a list element gives 500 (NOT NULL columns; a fix changes the schema, so ask first)
  - #8969 MikroORM maps some fields to columns the migration does not create
- #8566 (`ddd conform`: a request key shared by two callers) waits for V13's change to the sweep file.
- #8879 closes with `claude/leak1-8699-sweep`, not with a branch of mine.
- Frozen targets, filed and waiting: #8904, #8970, #8986, #8796.

## Traps

- `audience-claim-8760` changes the grammar. On a conflict in `src/language/generated/`, run `npm run langium:generate` instead of merging by hand, and renew the keyword snapshot with `LOOM_UPDATE_KW_SNAPSHOT=1`. It raises the harness contract to version 6; version 5 is still accepted.
- A new grammar word also needs a row in the target-language rules list and the name-slot census, and a mention in `docs/language-reference/01-lexical-structure.md`.
- The behavioural legs run only the backends a fixture's `.corpus.json` declares or lists under `xfail`. A leg that reports 0 cases has proved nothing.
- The Java leg can stop on HTTP 429 from Maven Central. That is not a result; run it again.
- `bin/cli.js` refuses a stale build. Do not edit `src/` while vitest runs, or CLI tests fail for that reason alone.
- Do not run `test/conformance` as a whole, it takes hours. Run the files one by one.
- `FIRING_FIXTURES` has to stay sorted.
