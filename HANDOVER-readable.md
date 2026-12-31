# Handover: the generated code reads as if a person wrote it (#7449, #7747)

Goal: node + React (`shadcn`), before v1. No change of behaviour or of the public api. Frozen targets stay byte-identical.

## State
- #7753 is done with #9272, #9273, #9274 and #9288, which are in train 7 (#9304).
- **Points 6 to 11: draft PR #9310**, branch `claude/readable-a`, on #9288 plus `main`. The body says what is checked. Open: corpus boots of shards 3 to 5, the frozen-output locks, `vite build` of the apps, the full suite.
- **Point 2: draft PR #9311**, branch `claude/readable-b`, on #9310. The generator part is done. Its body lists the tests that are red because they load helpers the app no longer ships; adapt those first, then run the rest and the boots.
- Log lines are the one observable change in #9310: the workflow routes now log and count a domain fault like every other router.
- The #7747 comment about the four points that are no readability is posted.
- #9288 breaks tests that expect a file or helper of a React app no page uses. Known: `workflow-enum-state-schema`, `if-match-client-parity`, and the DeadLetter case in `test/e2e/generated-build.test.ts`. TRAIN-3 has all three.
- Bugs filed: #9297, #9302 (node apps that do not type-check, with or without this work).

## What is left, for a fresh session
**PR C** (not started; the design below is read from the code, not tried)
- 3. Repositories repeat `_rehydrate({…})` 3 to 7 times and the column list twice (insert, update).
  - One function per class in the module: `orderFrom(row, below)` and `orderLineFrom(row)`. A `tsLocal` reference plus a `tsDeclSlot` writes the declaration only where something calls it (`src/generator/_imports/ts.ts`).
  - The expressions come from `repository-find-hydrate.ts`: `rehydratedRoot`, `hydrateRootForFindAllExpr` (it reads the parts from `…ByParent` maps) and `hydrateEntityExpr`. MikroORM uses the same three, with an override for value-object lists (`mikroorm-relational.ts:305`).
  - What varies between two calls of one class: the name of the row, the parts and lists, and the maps of nested parts. Those become the second parameter.
  - The columns: `rowsBelow` in `child-rows.ts` already is one function for the parts. The root's columns are written in insert and update with a different `rowVersion` only (`repository-save-builder.ts`).
- 5. `as unknown as` in the gates files and in `save`: one typed pair in `platform/gate.ts`. `pass(…)` and `asLoaded(…)` could answer the marked type themselves.

**Later**: 1. Long lines and broken indentation: one layout step at the end of emission, in `tidyTsModule` (`src/generator/_imports/tidy.ts`), which both targets already run last. Joined React imports are one long line until then. Only when no other train that changes node or React output is open.

**Not now**: 4 (one shared `OperationDialog`), #9053, #9056.

**Seen, not done**
- `=== true` on `isSystem`, and `!(!a && (b || c))`, which could be turned around further.
- The folded and the query-time projection routers still write their own error ladder. Theirs has fewer arms, so using `answerErrors()` would change some answers.
- `kernel/errors.ts` holds unused classes in some apps (`assertKept`, `InvariantError`). Point 2 covers `platform/` only.
- Aggregate files are camel case (`deadLetter.wire.ts`); only workflow files changed. A hatch file has the aggregate's name, so a rename would move files a user owns.

## How to measure
- Before and after: write every node and React app of the corpus to a folder from a throw-away vitest file (`generationCases` + `generateSystemFiles`), once per branch, and `diff -r`. Hash the other targets in the same run. About 4 minutes for everything, 1 to 2 for node and React alone.
- Type-check: one process that keeps the parsed `node_modules` files checks 800 node apps in about 8 minutes on 4 cores, 92 React apps in 1. Install the union of their dependencies once.
- Behaviour: `cd test/behavioral && npm ci`, start docker, then `LOOM_BH_SHARD=i/6 node run.mjs`, three at a time.
- The app's own build is a separate check: `vite build` sees what `tsc` does not (it found the lost highlighter in #9288).

## Traps
- `blankTsLiterals` also blanks `${…}` in a template. Use `dropTsTexts` for the names a node module reads; it leaves that code. Not for JSX, where an apostrophe in a text opens a string.
- A gate is written widened (`as boolean`) and gets its final form in `settleGates`, when the module is written. Source-map fragments of a workflow go through `TsOutputMap.settledFragment`.
- A React file must have its final line count when `sourcemap.file(…)` is called; later passes may not change a page.
- `platform/obs/metrics.ts` is never pruned: a metric is served by being declared.
- Several tests pin code only a static page's app had. Give the model a page that uses it.
- Page objects under `e2e/` import request types from `src/api`; an app embedded in a backend has no `e2e/`.
- `src/locales/en.json` is the app's catalog; `contracts/messages.en.json` is the system's and keeps every text of the pack.
- An edit to `src/` while tests run through `bin/cli.js` fails them: it refuses a stale build. Use a worktree.
- 24 test files per process with one worker, four processes: safe. One run over 450 files is not.
