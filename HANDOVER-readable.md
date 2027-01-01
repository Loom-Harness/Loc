# Handover: the generated code reads as if a person wrote it (#7449, #7747)

Goal: node + React (`shadcn`), before v1. No change of behaviour or of the public api. Frozen targets stay byte-identical.

## State
- #7753 is done and on `main` with train 7 (#9304).
- **#9315** and **points 6 to 11 (#9310)** are in train 10, `claude/train-7877-10`.
- **Point 2: PR #9311**, branch `claude/readable-b`, on train 10. Its body says what was checked.
  - A generated app's `platform/` holds only what something in it reads. A test that calls a helper itself generates with `wholeHelpers: true`, an option of `generateSystemsFromLoom` and no CLI flag. Scripts under `test/behavioral` do it through `generateWithHelpers` (`whole-helpers.mjs`).
  - A script that only starts the app keeps the CLI. `test/system/app-helper-census.test.ts` fails on a script of either kind that does it the other way.
- **Point 3: draft PR #9349**, branch `claude/readable-c` (c4af8dcd), on #9311. `orderFromRow`, `orderLineFromRow`, `orderToRow` per repository module (`src/generator/typescript/row-functions.ts`), both adapters.
- **Point 5: draft PR #9362**, branch `claude/readable-d` (493888cf), on #9349. The marks carry the class (`Loaded<Row, Order>`); `asLoaded`, `pass` and `stored` answer the marked type, `instanceOf` and `acted` replace the other casts.
- **Red on #9311 (26000d47) already**, in neither PR: 268 cases of `authz-emitted-census-node.test.ts`, `census-reach.test.ts` (`app-helper-census.test.ts` has no `expectReach`), and the behavioural case `value-object-reference` (a fold's row is not found). The causes were not traced.
- Accepted changes of an answer in #9310, all in the workflow routes: log lines and fault counts, 501 for an `extern` operation nobody wrote yet, and the message code of a failed save precondition in an app with several contexts.
- Bugs filed: #9297, #9302 (node apps that do not type-check, with or without this work).

## What is left, for a fresh session
Point 1. It comes last because it touches every file.

**Later**: 1. Long lines and broken indentation: one layout step at the end of emission, in `tidyTsModule` (`src/generator/_imports/tidy.ts`), which both targets already run last. Joined React imports are one long line until then. Only when no other train that changes node or React output is open.

**Not now**: 4 (one shared `OperationDialog`), #9053, #9056.

**Seen, not done**
- `=== true` on `isSystem`, and `!(!a && (b || c))`, which could be turned around further.
- The folded and the query-time projection routers still write their own error ladder. Theirs has fewer arms, so using `answerErrors()` would change some answers.
- `kernel/errors.ts` holds unused classes in some apps (`assertKept`, `InvariantError`). Point 2 covers `platform/` only.
- Aggregate files are camel case (`deadLetter.wire.ts`); only workflow files changed. A hatch file has the aggregate's name, so a rename would move files a user owns.

**What #9311 means for these points**
- Points 3 and 5 are done; these lines say why they look as they do. A new helper in `platform/` is left out by itself where nothing reads it. One written into a repository module is not: the pruning takes `platform/` only, so `calledFunctions` writes only the row functions something calls. `tsDeclSlot` does not work there: `nameRepositoryInstances` renames before the slot is written.
- Point 1: `tidyTsModule` runs when a module is written, so the pruning reads text that is already laid out, and lays out again what it shortens. It reads line by line: every top-level statement starts at the left margin, its other lines do not open with a word there, and an import is `{ … } from "…"`. Keep that, or run the new layout once, after `dropUnreached`.

## How to measure
- Before and after: a plain node script over the compiled `out/` of two worktrees (`parseProject`, `generateSystemsFromLoom`, `withHatchStubs`), node and React apps to a folder, a hash for every other file, then `diff -r`. About 4 minutes per tree for the node form of every model, four processes of 2.5 GB. The same from vitest runs out of memory at four at once. The frozen targets are `frozen-output-lock-<k>.test.ts`.
- Type-check: one process that keeps the parsed `node_modules` files checks 800 node apps in about 8 minutes on 4 cores, 92 React apps in 1. Install the union of their dependencies once.
- Behaviour: `cd test/behavioral && npm ci`, start docker, then `LOOM_BH_SHARD=i/6 node run.mjs` (i from 0 to 5), three at a time. Three shards take about 19 minutes on 4 cores; run nothing else beside them.
- The app's own build is a separate check: `vite build` sees what `tsc` does not (it found the lost highlighter in #9288).

- To show that a refactoring keeps the code: write the new functions back into their calls and compare the syntax trees with object entries sorted (point 3), or transpile both sides and compare the JavaScript (point 5). About two minutes for 1,500 files, and it says more than a boot. Seed a difference first.
- The related tests and corpus censuses take about 40 minutes at four processes; `authz-emitted-census-node` alone about 20. Some cases time out under that load: run them alone before believing them.
- To run the authz census on a few models, filter `loadPopulation()` in a throwaway worktree.

## Traps
- On MikroORM a loaded row of a part carries its lists as json, and a row kept for a save does not (`RowStore.beside`): the same function takes both.
- The payload of a stored event with masked fields depends on who asks, so it is handed to `…FromRow` at the call and not read inside it.
- `tsPlain`, `tsNot` and `settleGates` (`ts-syntax.ts`) rewrite the text of a condition. No corpus fixture noticed when `tsPlain` dropped a pair that grouped something, and all boots passed. After any change there: evaluate random conditions before and after (`ts-syntax.test.ts`, "a condition of any shape"), and have it reviewed on its own. A text with a slash or a backtick keeps all its parentheses. This holds for point 1 too: a layout step may break lines, not take parentheses away.
- Dropping `paren` nodes on `ExprIR` before rendering would be safer than reading text. Nobody has tried it.
- A test that needs a helper the app does not ship generates with `wholeHelpers: true`. `withWholeKit` (`test/_helpers/whole-kit.ts`) does it for one that compares with the kit.
- The scripts that call helpers run inside `run.mjs` and, on Postgres, `run-mikroorm.mjs`, which is nightly: run its legs by name (`DATABASE_URL=… node run-mikroorm.mjs repository-work`). Points 3 and 5 change `store.ts`, `gate.ts` and their readers, so expect this again.
- Two routers with "the same" error ladder can still differ in their arms. Compare them arm by arm over the whole corpus before one replaces the other.
- `column-names-census` lists every `snake(…)` that names no column; a new file name needs a line there.
- `blankTsLiterals` also blanks `${…}` in a template. Use `dropTsTexts` for the names a node module reads; it leaves that code. Not for JSX, where an apostrophe in a text opens a string.
- A gate is written widened (`as boolean`) and gets its final form in `settleGates`, when the module is written. Source-map fragments of a workflow go through `TsOutputMap.settledFragment`.
- A React file must have its final line count when `sourcemap.file(…)` is called; later passes may not change a page.
- `platform/obs/metrics.ts` is never pruned: a metric is served by being declared.
- Several tests pin code only a static page's app had. Give the model a page that uses it.
- Page objects under `e2e/` import request types from `src/api`; an app embedded in a backend has no `e2e/`.
- `src/locales/en.json` is the app's catalog; `contracts/messages.en.json` is the system's and keeps every text of the pack.
- An edit to `src/` while tests run through `bin/cli.js` fails them: it refuses a stale build. Use a worktree.
- 24 test files per process with one worker, four processes: safe. One run over 450 files is not.
