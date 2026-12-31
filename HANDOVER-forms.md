# Handover: #9073, forms over any routed write

**Piece 1: PR #9158** (`claude/9073-form-any-route`, head 889f5a9f2). Reviewed ("LAND" at 202498753); the commits
after it fix red CI only (a missing `FormMessage` import, two chrome texts, census lists). The coordinator arms it.
If a shard turns red: fix, push once. `claude/9073-form-unseen` (a compile-time refusal) stays unmerged: decided.

## How piece 1 works
- `src/ir/util/api-forms.ts`: an `OperationForm`'s api operand is `bare` (named, not sent); args stay on it.
- `src/ir/plan/form-write.ts` `formWriteOf`: `subjects` (its `id: X id`, else the ids in its path), `stored` (params
  that change a stored field). `src/ir/plan/stored-params.ts`: the same for a generated operation, plus `keptParams`
  (what a merge-patch update may leave out). `takesPageId` is the interim silent id.
- `frontend-contract.ts` `markFormWrites` puts `sent.form` on the contract; adds `id: id` where `takesPageId`.
- `_walker/primitives/forms.ts` `emitFormOfWrite` -> `pushOperationForm`; `recordOfWrite` finds the record in
  `ctx.heldRecords`, which `renderQueryView` fills (`controls.ts` `heldRecord`).
- `_frontend/form-spec.ts` `refusedBlanks`: which blanks are refused; `lib/zod-resolver.ts` `refusingBlanks` and
  `lib/unseen-value.tsx` in the app (`react/emit-templates.ts`).
- `_frontend/routes-module.ts`: `<Op>Request` and `useSend<Op>` for hand-written commands.
- Given values: `unsendableArgument` in `page-call-checks.ts`.
- Open: #9164 (a `use` handle's record does not prefill). 

## Piece 2 (not started)
1. Wait for #9151 (`protected`, `stamped`) before rewriting models. The coordinator's order: session
   session_01EvP37FcLdwySJ3NZBe7oTq (MODELS) owns `examples/`, `journey/`, `web/src/examples/`, docs chapters and
   quickstart until it lands. Change the scaffold and fixtures; tell MODELS which shipped model must change.
2. Scaffold (`src/macros/stdlib/scaffold/_body-builders.ts`) writes `OperationForm { Api.op(id: id) }`.
3. Delete `takesPageId` and its readers: `markFormWrites`, `checkOpFormRouteId`, `checkComponentRecordId`
   (`ui-page-structure-checks.ts`), and the default `{ kind: "id" }` in `emitFormOfWrite`. A bare generated operation
   must then name its id: today kind `operation` has no id input, and with other values given a missing id is already
   refused (`page-call-checks.ts`, `unasked`); drop its `given.size > 0`.
4. `.ddd` with the bare form: `grep -rn "OperationForm *{[^}]*Api\."`, plus tests and docs ch. 15/16, `scaffold-macros.md`.
5. Restate `docs/decisions/D-FORM-BINDS-ACTION.md`: the action's input is the route's record. Its test (#6013): the
   form's fields are the record's minus the given ones; start from `test/generator/react/form-of-routed-write.test.ts`.

## Piece 3 (not started)
Scaffold a routed hand-written command onto X's Detail page by its record's `id: X id` bound to `{id}`; a replaced
create or destroy keeps its place with its form.

## Running things here
- Browser proof: `(cd test/behavioral && npm ci)` once, then `node run-ui.mjs form-record-ui form-write-ui`. One run at a
  time: two runs fight over the apt lock.
- The whole suite runs out of memory here. CI's red list is reliable: read its job logs.
- Suites that bit, run them before a push: `typing-differential`, `ir-types-budget`, `aggregate-model-equivalence`,
  `walker-model-equivalence`, `pack-chrome-i18n`, `test/i18n`, `_packs/template-references`, `import-predicate-census`,
  `form-spec-rederive-census`, `walker-core-framework-census`, `frozen-output-lock-*`, `diagnostic-message-hygiene`,
  and `LOOM_COMPILE_SWEEP=1 npx vitest run --maxWorkers=3 test/e2e/compile-sweep- -t "React on shadcn"` (4 min).
- A new page chrome text goes into its table in `i18n-chrome.ts`, with no word hole.
- After a form change: `node scripts/capture-baseline-fixture.mjs`. Do not edit `src/` during a run.
