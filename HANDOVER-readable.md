# Handover: the generated code reads as if a person wrote it (#7449, #7747)

Goal: node + React (`shadcn`), before v1. No change of behaviour or of the public api. Frozen targets stay byte-identical.

## State
- #7753 is done and on `main` with train 7 (#9304).
- **#9315**, branch `claude/condition-negation`: how a condition's text is read for its parentheses. Goes in first.
- **Points 6 to 11: PR #9310**, branch `claude/readable-a`, on #9315.
- **Point 2: PR #9311**, branch `claude/readable-b`, on #9310. **Not finished.** Its body, under "Open", says what is left: scripts in `test/behavioral` that import helpers the app no longer ships. Decided: a script that imports helpers directly gets an app generated with every helper, through a test-only option of the generator call, not a CLI flag. Whatever boots an app as a user would keeps the pruned output. Then run `test/system`, the frozen-output locks and the boots, and each script that imports from `platform/`.
- Start point 3 when #9311 is done, on top of it: both change `platform/`.
- Accepted changes of an answer in #9310, all in the workflow routes: log lines and fault counts, 501 for an `extern` operation nobody wrote yet, and the message code of a failed save precondition in an app with several contexts.
- Bugs filed: #9297, #9302 (node apps that do not type-check, with or without this work).

## What is left, for a fresh session
First #9311 (above), then points 3, 5 and 1, in this order. 1 comes last because it touches every file.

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
- Behaviour: `cd test/behavioral && npm ci`, start docker, then `LOOM_BH_SHARD=i/6 node run.mjs`, three at a time. Three shards take about 19 minutes on 4 cores; run nothing else beside them.
- The app's own build is a separate check: `vite build` sees what `tsc` does not (it found the lost highlighter in #9288).

## Traps
- `tsPlain`, `tsNot` and `settleGates` (`ts-syntax.ts`) rewrite the text of a condition. No corpus fixture noticed when `tsPlain` dropped a pair that grouped something, and all boots passed. After any change there: evaluate random conditions before and after (`ts-syntax.test.ts`, "a condition of any shape"), and have it reviewed on its own. A text with a slash or a backtick keeps all its parentheses. This holds for point 1 too: a layout step may break lines, not take parentheses away.
- Dropping `paren` nodes on `ExprIR` before rendering would be safer than reading text. Nobody has tried it.
- A test that needs a helper the app does not ship takes it from the kit: `withWholeKit` (`test/_helpers/whole-kit.ts`). Points 3 and 5 change `store.ts`, `gate.ts` and their readers, so expect this again.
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
