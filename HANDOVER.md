# Handover: generated node + React code reads as if a person wrote it (#7449, #7747)

State of 27 December 2026, 23:20 UTC. The full split of now, later and not worth it is the claim comment on #7449.

## Branches (all pushed, `main` @ ebccb4adb3 merged in, none on a train yet)

| Order | Branch | Head | What |
|---|---|---|---|
| 1 | `claude/7449-checked-int` | 67bfcac629 | `checkedInt` / `checkedLong` in `kernel/integers.ts` replace the inline overflow function |
| 2 | `claude/7449-error-answers` (contains 1) | ed77aec42a | the api's routers share `platform/error-answers.ts`; `sqlState(err)` in kit file `platform/sqlstate.ts` |
| 3 | `claude/7449-react-shared` (on `main`) | daa58b549a | `lib/enums.ts` (label function and value list per enum) and `lib/sort-header.tsx`, React on shadcn only |

2 and 3 merge without conflict. FIX1 takes the branches; nothing has been handed over yet. Ask the coordinator whether FIX1 still does.

## Proven

On both branches merged, **before** `main` with train R (#8959) came in:
- Booted node suite on PGlite: no failed check, 425 wire results match. The first run stopped at `file-access` (no Docker); that case and the ones after it passed in a second run.
- Frontend comparison: 75 of 764 cells differ, all in apps on React with shadcn. Frozen-output lock passes.
- Node corpus: no router that serves a route gains or loses an error case (463 routers, 5,854 routes), so no status changes.

**After** merging `main`:
- `tsc -b`, the test typecheck, and 602 tests: kit, `_expr`, the shared React names, source map, module-state and frozen-emitter censuses.

## Not proven, do this first

- **Strict compile sweep** (`npm run test:tsc-corpus`): cut off after two hours without a result. Only the storefront web app was typechecked by hand, and its api was not.
- **MikroORM booted suite:** stopped before the end, on the tree before the merge. 141 wire results matched. The two cases that failed, `erase-closed-tenant` and `listener-cause`, are listed expected failures (#6867).
- **Fast suite:** shards 1 to 6 of 8 ran before the merge. They failed 13 tests. 12 are fixed on the branches (11 read text that had moved, one was a module-level cache I removed); `playground-feature-examples` (`erp/main.ddd`) was a timeout under load and passed alone. Shards 7 and 8 and the four corpus shards have no result.
- Nothing booted was repeated after train R came in.
- No mutation proof was run for the new tests.

## Decided (ARCHLEAD, 27 December)

- One shared error handler for the api's routers: yes. ARCHLEAD's three conditions covered changed statuses; there are none, and ARCHLEAD was told.
- Out: a currency domain in Postgres, and no root version bump for a join row.
- No formatter pass (#8978). Fix line length and indentation where the emitter writes them.
- Timer batches: #8979, for EVT2. It repeats the spike's finding and was not re-checked.
- Workflow and projection routers keep their own handlers for now: #8980.

## Left

**Free since train R landed, check `main` first:**
- `emit/observe.ts`: `inspect` joins string pieces with `+`; write a template literal.
- `emit/aggregate.ts`: the state type is spelled out three times per class; name it once.
- `explicit-handlers-builder.ts`: each route repeats its problem responses; a helper such as `problems(400, 404)`.
- Pack templates (`designs/shadcn/v4`): broken indentation in dialogs and forms, and one 25-line block per text input.
- React api modules: `.nullish().nullish()`, `(data: any)`, and the currency list repeated per module.

**Wait for others:**
- Rehydrate expression, 4 to 5 copies per repository: #8873.
- `as string` on nullable ids, and the save: #8690.
- `exists` gate builds the whole object for a yes or no: the same repository files.
- Casts through `unknown`, including `currentUser` in `platform/`: #7877. Unused files: #7753. Imports: #8689.
- Tenant predicate on child tables: #8824.

**Not yet looked at:** docs for events without a channel (not durable). Not found in six models: `memberId === memberId` after inlining; look again at the end. ARCHLEAD also asked how often each pattern occurs over the corpus; the claim comment does not count that.

## Traps

- `bin/cli.js` runs `out/`: run `npx tsc -b` after every edit.
- Switching branches during a test run ruins the run. Use a second worktree with its own `out/`.
- The full fast suite takes far longer here than the documented 6 minutes. Run it with `--shard=i/8` and one log per shard, and nothing heavy beside it.
- Background commands stop after 30 minutes unless `timeout` is set, and after two hours in any case.
- `scripts/capture-baseline-fixture.mjs` re-mints the baseline when shadcn output changes.
- Corpus fixtures need `__PLATFORM__` replaced before `ddd generate`.
- A `git push` that is refused skips the whole shell call, including steps before it.
