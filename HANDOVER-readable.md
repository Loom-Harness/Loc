# Handover: the generated code reads as if a person wrote it (#7449, #7747)

Goal: node + React (`shadcn`), before v1. No change of behaviour or of the public api. Frozen targets stay byte-identical.

## State
- #7753 is done with #9272, #9273, #9274 and #9288 (drafts, stacked in this order, for the train).
- #7449 has its finished points ticked; the last comment there names the rest.
- None of the points below is started. Base the work on #9288, or on `main` once it has landed.

## The list, in the coordinator's order
**PR A, small points together**
- 6. Gate conditions such as `if (!((((await …) !== null)) as boolean))`, `(false) as boolean`, `own(work) as never`: drop the parentheses and casts; a gate that is always closed just throws. Seen in `seat.gates.ts` (corpus `exists-gate-in-transaction`) and `deadLetter.gates.ts` (`dead-letter-error`). Suspect: `gates-builder.ts`.
- 7. The 180 currency codes are repeated in every zod schema file, node (`<api>/<agg>.schemas.ts`) and React (`src/api/<agg>.ts`): one shared `CurrencySchema`.
- 8. `host/workflows.ts` writes out each problem response and its own error ladder; `routes.ts` has `problems()` and `answerErrors()`.
- 9. Page locals nothing reads (`navigate`, `currentUser`, `setX`): about 60 over 92 React apps. `tsc --noUnusedLocals` lists them.
- 10. Packages no file imports: dayjs, zustand, @tanstack/react-table and three radix packages in storefront. (The session refresh in `client.ts` is already gone without a sign-in, in #9288.)
- 11. Pages import one api module on 2 or 3 lines; no blank line between functions; `addProduct.workflow.ts` among kebab-case files.

**PR B**: 2. Unused helpers in node `platform/`: 82 functions, 14 KB, in storefront. `src/generator/react/unused.ts` already prunes by declaration; make it take a node project, and let the census read names there too (`unusedIn`, not only `unloadedModules`). Keep what the docs offer to hand-written files.

**PR C**
- 3. Repositories repeat `_rehydrate({…})` 3 to 7 times and the column list twice (insert, update): one `fromRow` and one `toRow` per file.
- 5. `as unknown as` in every gates file and save (4 to 6 per file): one typed pair in `platform/gate.ts`.

**Later**: 1. Long lines (up to 1,269 characters) and broken indentation in forms and lists: one layout step at the end of emission. Only when no other train that changes node or React output is open.

**Not now**
- 4. One shared `OperationDialog`: the coordinator says when, form work on the Detail page is still moving.
- #9053 and #9056 stay separate.
- Not readability: the currency check per column, a join row that bumps the root version, the timer batch in one transaction, events without a channel. Leave them, and note them on #7747 in one comment with neutral wording. That comment is not written yet. Leave the tenant predicate out of it; #8824 has it.

Each PR: a draft, behaviour unchanged, the apps type-check, a before/after excerpt in the body; then send the coordinator the number and head.

## How to measure
- Read: `node bin/cli.js generate system <model> -o <out>` for `examples/quickstart.ddd`, `examples/sales.ddd`, `web/src/examples/storefront-system.ddd`; `diff -r` before and after.
- Unused code: `npx vitest run test/system/emission-sink-corpus --maxWorkers=3`, about 6 minutes. Planted cases: `test/generator/react/unused.test.ts`, `test/generator/typescript/unreached.test.ts`.
- Type-check React: write every generated `src/main.tsx` project (92) to a folder, install the union of their dependencies once beside them (`npm install --legacy-peer-deps`), run `tsc --noEmit` in each. Two at a time takes about 5 minutes.
- Frozen output: `npx vitest run test/system/frozen-output-lock`. After a change to acme's output: `node scripts/capture-baseline-fixture.mjs`.

## Traps
- `blankTsLiterals` also blanks `${…}` in a template, so a name read only there looks unused. Use `dropTsComments`.
- Page objects under `e2e/` import request types from `src/api`; an app embedded in a backend has no `e2e/`.
- `src/locales/en.json` is the app's catalog; `contracts/messages.en.json` is the system's and keeps every text of the pack.
- With `shadcn`, the theme tokens `neutral` and `radius` reach only `src/theme.ts` (#6548). The generated browser tests do not type-check (#9283).
- Many tests pin code that only a static page's app had. Give the model a page that uses it.
- One vitest run over 450 files took the machine down. Batches of 46 files with 2 workers are safe.
