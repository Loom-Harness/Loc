# Handover: MASK1 (27 December 2026, ~22:20 UTC)

## Branches

| Branch | Head | State |
|---|---|---|
| `claude/8918-lineage-reads` | `2ccb24ea5` | #8918 and #8982. Pushed, not cleared, no PR |
| `claude/masked-state-event-fields` | `ef280bd2f` | Cleared. All of it is in `claude/train-arch-r` (FIX1), not yet on main. Keep its text neutral |
| `claude/8505-entry-gates-type` | `44541e565` | #8505. Pushed, not finished, not reviewed |
| `claude/8498-observers-type`, `claude/8504-row-filters-type` | on main | Done |

Nothing is left unpushed.

## #8918 (+ #8982): v1, on main by 12 January

- Base: `claude/8866-rule-closure` @`98f37d501` (ARCHB4), merged in. It lands first. The head merges cleanly into main `385be40738`.
- What it does: a lineage lists the row fields a called aggregate `function` reads (`src/ir/util/lineage-inputs.ts`), node only. `mask-flow`'s `namedIn` judges the same list, so the refusal holds on every platform. A part, or a list of parts, is recorded as plain data (`__lineage()` in node's `emit/aggregate.ts`), which fixes #8982.
- Proven: booted on node (`corpus/provenance-called`, wire golden); 0 `.ddd` models newly refused; 5 rows fail with the function following removed.
- Tests at `2ccb24ea5`: 3169 generator, hono, typescript, frozen-lock and census tests, 54 mask and lineage rows. `test/ir`, `test/platform`, `test/conformance` last ran at `9d2695544` with no failure (in two batches).
- Missing: clearance from ARCHC (`session_01EvP37HuYXwmoL8S7zWFpqF`) and ARCHB4 (`session_01EvP37FigPBNZgFsWnMF97H`). ARCHC's one finding at `9d2695544` (500 on a sum over parts) is fixed; neither has answered on `2ccb24ea5`.
- ARCHLEAD accepted the plan; it wants a message only if a model is newly refused.
- Left: clearances, then hand to the train. PR text needs `Fixes #8918` and `Fixes #8982`.
- One changed test of ARCHB4's: `test/ir/exposed-lineage.test.ts`, a value accepted inside a function is now refused.

## #8505

- Done: the three read gates are off the generator-facing types; a read of one fails `tsc`; output byte-identical to the #8498 head; seven frozen emitter files declared `byte-identical`.
- Left: merge main (it conflicts in 11 files; `ir-types-budget.test.ts` became per-type lists), run `test/{ir,conformance,platform,system}` including the frozen-output lock, ARCHC's method review, then FIX1.

## Filed

#8924: a fold and a workflow `on` drop the declaring context of their event.

## Traps

- `npx vitest run test/ir test/system test/platform test/conformance` takes over 30 minutes here and prints nothing if killed: use `--reporter=verbose` into a log, or split it.
- A push takes about 10 minutes (the hook typechecks the merged tree and runs the censuses). It refuses a branch that conflicts with main: merge main, do not rebase a head someone else holds.
- A new corpus fixture needs a `.corpus.json`, a caller for every route (api-caller census) and a wire golden: `cd test/behavioral && npm i && LOOM_WIRE_UPDATE=1 node run.mjs <case without "corpus/">`.
- The CLI refuses to run while `src/` is newer than `out/`: `npx tsc -b` first, also after restoring a mutated file.
- The optional-field budget is per-type lists in `test/system/ir-types-optional/` (`LOOM_IR_OPTIONAL_UPDATE=1`).
