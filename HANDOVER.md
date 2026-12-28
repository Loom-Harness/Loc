# Handover: contained parts changed in place (#5179) and `for` in an operation (#3380)

## Heads

| Branch | Head | Stands on |
|---|---|---|
| `claude/5179-part-writes` | c4f7893da | main at f4d725274 (after train 13) |
| `claude/3380-operation-for` | c9d303213 | `claude/5179-part-writes` |

Take #5179 first, or #3380 alone, which holds both. No PR is open for either.

## What changed in this round

- `src/ir/enrich/mask-flow.ts` holds the mask's reading of a body, part writes and loops
  included; `src/ir/plan/mask-refusals.ts` and `checks/mask-sink-checks.ts` report it
  (`loom.mask-flow`, one new message). The rules are in `docs/auth.md`.
- The 404 of a missing part reads `<Part> not found`.
- The sweep (`src/conformance/sweep.ts`) exercises part writes and loops, with two plants
  (`test/conformance/sweep-plants.ts`).
- New corpus fixture `part-write-gates`, node only; the frozen targets refuse it.

## Results

On the final #3380 head:

| Check | Result |
|---|---|
| Full unit suite, two shards | passed: 2753 files, 0 failed, 112 skipped |
| `test:pairwise-corpus` | passed |
| `test:pairwise-corpus-tsc` | 26 passed |
| `test:compile-sweep` | 24 passed |
| `part-write-gates`, `operation-for`, `part-writes` on Drizzle and MikroORM | passed, no wire difference |
| Leak sweep, whole corpus, MikroORM | passed (131 apps) |

Before the last merge of main: the whole-corpus leak sweep on Drizzle (#5179) matched
its known list, the plants were all caught, and 11 of 11 seeded defects in #3380
made a test fail.

The Drizzle sweep exits 1 for not-reached lists that are out of date on main as well (#8988).

## Traps

- `bin/cli.js` runs `out/`: run `npx tsc -b` after any change in `src/`.
- Conflicts in `src/language/generated/` are settled by `npm run langium:generate`.
- A new corpus fixture also needs an import list
  (`LOOM_UPDATE_ALLOWLIST=1 npx vitest run test/system/node-api-unit-import-census.test.ts`,
  about 2.5 minutes), a caller for every route, and an `authzLadder` probe or an
  `authzGate` pin for every gate, both in its `.corpus.json`.
- With 4 workers in 15 GB a vitest worker can run out of memory. Its file is then missing
  from the totals without a failure: compare passed + failed + skipped with the total, and
  use 3 workers.
- `auth-oidc-boot-settings` and `auth-oidc-keys-outage` can fail in a loaded run; alone they pass.
- The push hook judges the branch checked out in the main folder, not the one being pushed.
- `docs/target-language.md` on main still says part writes come after `version 1`. The owner
  decided otherwise on #5179 (27 December), so the branch's text replaces that line.

## Open

- #5179 also carries a later owner decision: a part may declare operations of its own.
  Neither branch builds that.
