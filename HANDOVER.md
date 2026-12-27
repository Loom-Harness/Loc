# Handover: feature train V13 (from FIX3)

V13 = branch `claude/train-v13` @ `2e755f7fe5`, pushed, no PR. It contains `main` up to 385be40738
(bug train 10, #8952). V12 (#8912) is on `main`; nothing is left of it.

## In V13
| Branch | Head | PR text says |
|---|---|---|
| claude/leak1-8699-sweep | 13cd7b2f75 | Fixes #8699 |
| claude/leak1-extern-write-rules | 972a82ace3 | see the coordinator |
| claude/leak1-6853-frozen-warning | fb0ab2686d | Refs #6853 (stays open) |
| claude/leak1-8821-outside-fetch | b42427d042 | Fixes #8821 |
| claude/8848-page-bodies (has 8797-nested-read) | 262355f148 | Fixes #8797, #8848 |
| claude/6235-settings | b8c74f018b | Fixes #8811 (part of #6235) |
| claude/lang1-match-else-names | c338ecfba6 | Part of #5824, #5810, #7038 |
| claude/lang1-enum-match | 0db20d4f20 | Part of #5824 |
| claude/page1-public-pages | 7fb3177820 | Fixes #7423, #8750; item 4 of #8759 only |
| claude/long-bigint-4707 | c0466043dd | Fixes #4707 |

## Still to add, in this order, once train R (#8959) is on main
1. Merge `main`.
2. `claude/page1-unknown-input` (#3868, input part). Wait for PAGE1's word on it and on the full run of public pages.
3. `claude/leak1-8893-list-claim-paths` @ 77819b6965 (Fixes #8893). Must come after R; in
   `src/platform/hono/shared/auth-emit.ts` take R's side of every conflict.
4. `claude/5826-header-settings` @ b5796ec138 (#5826), last. Then run both of TC4's scripts over the whole tree;
   the commands, and one edit to undo in `validation.test.ts`, are in #5826, comment 8125112214.

NOT in V13: `5750-await-writes`, `bugx-group11`, `bugx-rows2`, `bugx-group12`, `web1-two-reads` (bug train 11);
`archc-context-labels`, #8783 (FIX1's trains); #8923.

## Proven, and at which state
- Full unit suite in three parts (about 59,000 tests): green after 7 outdated expectations were fixed. This was BEFORE
  the enum match and bug train 10 came in.
- Behavioural, same state: node 4,258 passed, MikroORM 2,688 passed, 0 failed. `match-enum-value` passes on both.
- Leak sweeps on both adapters: green, with the enum match in, before bug train 10.
- After bug train 10: typecheck, lint; frozen locks, budgets, diagnostics and conformance (20,287 tests) pass.
- NOT run: the Vue and Angular build tests (`LOOM_VUE_BUILD=1`, `LOOM_ANGULAR_BUILD=1`), whose models I edited;
  any frozen leg. The two backup pushes skipped the hook's typecheck and censuses.

## Steps to land it
1. Add the branches above. After each merge: `npm run langium:generate`, `npx tsc -b`, `node scripts/respell-operation-names.mjs`,
   `codemod-scaffold-pages.mjs`, `codemod-e2e-api-calls.mjs`, `npm run lint` (read the exit code: warnings fail it),
   `node scripts/test-typecheck.mjs`.
2. Full unit suite, then `test/behavioral`: `run.mjs`, `run-mikroorm.mjs`, `run-leaks.mjs` (also with
   `LOOM_SWEEP_PERSISTENCE=mikroorm`), and the Vue and Angular builds.
3. Push normally (hook on, about 10 minutes). Do not open a PR: give the conductor (TR6) branch, head, title and body,
   with the label `run-frozen`. After it opens, hold every push until TR6 has compared the frozen legs with main.
4. After the merge, check that the issues above closed and the "part of" ones stayed open.

## PR text, by branch
- Page bodies: React generates a page, route and page object for every body. A page with no `body:` is refused
  (`loom.page-missing-body`). The form #8797's message recommends, a component that takes the value, is compiled in the
  page sweep. The Svelte gap is #8897.
- Settings: a clause written twice is refused. `urlStyle:`, `sessions:` and rabbitmq `vhost`/`exchange` are removed.
  Errors for `isolationLevel:` on an event log, page metadata off the landing page, `design:`/`favicon:` on a backend
  without a ui, and `contexts:`/`origins:`/`auth: required` on a frontend. Frozen lock row 46bf5c06 moves.
- Match: a `match` used for its value needs an `else`; a union match covers all variants; `Weekday`, `TimeOfDay` and
  `TimeZone` are reserved. New: `match` on an enum value, node + React only.
- Public pages: a scaffolded list over `read X requires true` is public on React/shadcn; `requires true` on a page under
  `auth: ui` is refused on frozen packs and frameworks; an event a signed-in member raises on a public route belongs to
  their tenant.
- `long`: wire break for int64 (sent as text), also over the broker and live stream; refused on frozen targets where it
  can't render; 18 frozen lock inputs re-recorded; java change is byte-identical. `File.size` stays an int.
- #8893: `loom.auth-claim-is-list` (error) and `loom.auth-claim-may-be-list` (warning); upgrade by declaring the field
  `string[]` and testing with `.contains(…)`. Lock re-recorded for three inputs; no frozen emitter changed.
- Header settings: spelling only.

## Traps
- `test/system/frozen-output/*.lock.json`: on a conflict keep the changed rows of BOTH sides, never one side whole.
- `src/conformance/sweep*.ts` must not import `src/ir/plan/`; a test holds it.
- `src/conformance/probes.ts`: a `long` travels as text, like money; use `onWire` / `textNumber`, not `isMoney`.
- PAGE1 merges main on their own, so a newer head conflicts with V13 without adding anything: compare the result with HEAD.
- 15 GB of memory: never two suites at once, nor a suite beside the push hook. Don't edit `src/` in a worktree under test.
- A background command stops after 2 hours: split the suite (system+macro+language / generator+ir / the rest).
- Two MikroORM runs at once clash on port 8125.
