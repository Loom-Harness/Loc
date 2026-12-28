# Handover: typed exits of the node app (#7877, ARCHA3), 28 December 2026

Six branches, each on top of the one before; `claude/archa3-sent-results` holds them all.
None is on a train. FIX1's session has ended: ask the coordinator which train takes them.

| # | Branch | Head | What it does |
|---|---|---|---|
| 1 | `claude/archa3-typed-exits` | 1a80a2fb2f | `toWire`, `toWireMasked`, `redactWire` are gone; a repository may not import a serializer |
| 2 | `claude/archa3-stored-rows` | e1653486e1 | a body reads a projection row as typed values, not back from its answer |
| 3 | `claude/archa3-caller-casts` | 339de54fb6 | every reader takes the caller from `work`; a refusal holds it (#8565) |
| 4 | `claude/archa3-list-dispatch` | 842f78add8 | paged reads are `page<Record>` in `<ctx>/dispatch.ts`; routes read no rows |
| 5 | `claude/archa3-workflow-modules` | 790d4728cf | a workflow's code is in `<ctx>/<workflow>.workflow.ts`; `host/workflows.ts` keeps routes and wiring |
| 6 | `claude/archa3-sent-results` | 5e4e6ee4d9 | a `send` binds the dispatch's own type; a refusal of `as any` / `as unknown` in bodies |

- 1 to 4 can land alone. 5 and 6 contain EVT2's `claude/workflow-start-once` @ 0eb015cc4d (#8943)
  and land after it.
- **2 waits for a review** before any train: it changes what a body computes with from a projection row.
  The coordinator has given it to a fresh review session (`git diff claude/archa3-typed-exits...claude/archa3-stored-rows`).
- Known conflicts: train S 3 files, V13 7 files (`explicit-handlers/*`, `json-revive.ts`),
  `claude/7878-step10-last-bridge` 10 files (`store-imports.ts`, `workflow-builder.ts`, `workflow/outbox.ts`, tests).

## Proven
All on `claude/archa3-sent-results` @ 5e4e6ee4d9 unless it says otherwise.
- **Unit suite**, 8 shards: two failures, both outdated tests, fixed and re-run alone; the whole suite was not
  repeated after that. The authorization census ran alone: 2,966 passed, none unrun.
- **Whole corpus booted**: Drizzle 4,363 passed, 0 failed, 0 differences from the goldens.
  MikroORM 2,757 passed, 0 failed, 0 differences, 36 expected failures: 31 stop at
  `ddd generate`, 5 later; each has its issue in the runner (28 are #7261).
- **Strict `tsc` of every generated corpus project**, both adapters: 907 of 926 pass. The other 19 are MikroORM
  models `ddd generate` refuses (`loom.observe-persistence-unsupported`), checked one by one.
- **Leak sweeps** ran on branch 4 only, not on 5 and 6: no new finding. They exit 1 for outdated
  `not-reached` lists (#8854); the Drizzle ones are the same on main, the MikroORM ones were not compared.
- **Merge into main**: clean for all six at ebccb4adb3; main has moved since.

## The failing start fixtures: solved
EVT2 changed the five corpus fixtures. Four script models had the same assumption (a second start runs
`create` again): `envelope-sender`, `delivery-relay`, `fold-concurrency`, `named-starts`. Fixed in
`test/behavioral`, and in EVT2's branch.

## Left on #7877, in this order
5. Frame readers take the caller. Start only once `claude/7878-step10-last-bridge` is on main.
6. Events carry their origin instead of reading it from the ambient frame.
7. `with` blocks use `callers.ts`; then the bridge (`platform/ambient-work.ts`), the middleware copy of the
   caller makers, and the lists `ON_THE_BRIDGE` and `UNCONVERTED` (`store-imports.ts`) go. Needs a security review.
8. W8: the aggregate class and the caller makers join the import table; no cast is left in a generated
   body; censuses the refusals make needless retire.

## #7753, after that
No unused file in a generated app: emit a file only when something uses it, decided where the file is
registered, plus a corpus census that every generated module is referenced. Suspects: empty routers
(`src/platform/hono/shared/routes-builder.ts:1653`), the bus file (`explicit-handlers-builder.ts:2344`,
now emitted only with entries), unused `useDelete<Aggregate>` hooks.

## Traps
- **A vitest file can read `passed` with most of its tests never run** (a worker killed under memory
  pressure leaves them `pending`). It hid 2,669 authorization-census tests here. Read "NOT RUN" in
  `handover-tools/sum.mjs`. `test/ir/authz-emitted-census-node.test.ts` needs about 5 GB: run it alone, always.
- A moved emission makes `not.toContain` checks pass on the wrong file. Use `workflowText(files)`
  (`test/_helpers/node-layout.ts`) and search the tests for the old path, regexes included.
- `npm test` runs none of the scripts behind `test/behavioral/run.mjs`, and `run.mjs <case>` runs only some.
  Run it without arguments, on both adapters.
- `src/generator/typescript/hand-written.ts` applies `RESTRICTED_IMPORTS` to the user's own files. A rule for
  one kind of generated module goes in `MODULE_BOUNDS`.
- Rebuild (`npx tsc -b`) before anything that uses `bin/cli.js`.
- An earlier note to ARCHLEAD said "under 30" casts on sent results; the count was 42 sites in 27 files.

## Tools (`handover-tools/` on this branch)
- `dump.mjs <out> <shard> <shards>` (env `R` = worktree, `ONLY` = fixture regex): the node output of the corpus,
  both adapters. It skips IR validation, so it also writes pairings Loom refuses.
- `tscall.mjs <dump> <jobs> [regex]` (env `DEPS` = install dir): strict `tsc` of every project, one install.
- `full.sh <worktree> <tag>` (env `OUT`): the suite in 8 shards, then `sum.mjs`.
- Filed on the way: #8967; five outdated `not-reached` lists added to #8854 (also on main).
