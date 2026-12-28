# Handover: MASK1 (28 December 2026)

## Branches

| Branch | Head | State |
|---|---|---|
| `claude/8918-lineage-reads` | `bbf865846` | #8918 and #8982. Cleared, pushed, no PR: ready for a train |
| `claude/masked-state-event-fields` | `ef280bd2f` | On main with train R |
| `claude/8505-entry-gates-type` | `44541e565` | On main with train R; #8505 closed |

Nothing is left unpushed.

## #8918 (+ #8982): v1, on main by 12 January

- Base: `claude/8866-rule-closure` @`9de67ef6b` (ARCHB4, main `ebccb4adb` merged in). It lands first, or the two land in one train.
- What it does: a lineage lists the row fields a called aggregate `function` reads, node only; `mask-flow` judges the same list, so the refusal holds on every platform. A part or list of parts is recorded as plain data (#8982). A path through an absent value is `null`.
- Clearance: ARCHC at `2ccb24ea5`; ARCHB4 at `0cb292a52`. `bbf865846` only makes `lineageInputs`' lookup a required argument (ARCHB4 told, no answer).
- Tests: `test/ir` 15607 passed at `3b4e095a8`; `test/platform`, `test/generator/{typescript,hono}` and the rest of the second batch passed at `bbf865846`; the four frozen-output lock shards pass.
- PR text needs `Fixes #8918` and `Fixes #8982`.
- One changed test of ARCHB4's: `test/ir/exposed-lineage.test.ts`, a value accepted inside a function is now refused.

## #8505

On main. Its method review by ARCHC had not happened when the train took it; the coordinator was told.

## Filed

#8924: a fold and a workflow `on` drop the declaring context of their event.

## Traps

- `npx vitest run test/ir test/system test/platform test/conformance` takes over 30 minutes here and prints nothing if killed: use `--reporter=verbose` into a log, or split it.
- A push takes about 10 minutes (the hook typechecks the merged tree and runs the censuses). It refuses a branch that conflicts with main: merge main, do not rebase a head someone else holds.
- A new corpus fixture needs a `.corpus.json`, a caller for every route (api-caller census) and a wire golden: `cd test/behavioral && npm i && LOOM_WIRE_UPDATE=1 node run.mjs <case without "corpus/">`.
- The CLI refuses to run while `src/` is newer than `out/`: `npx tsc -b` first, also after restoring a mutated file.
- The optional-field budget is per-type lists in `test/system/ir-types-optional/` (`LOOM_IR_OPTIONAL_UPDATE=1`).
