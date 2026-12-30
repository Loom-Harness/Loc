# Handover: #9073, forms over any routed write

**Piece 1: PR #9158** (`claude/9073-form-any-route`), ready, NOT armed: waits for the coordinator's attack review
(masked/internal prefill). After it: arm auto-merge, then push a last real commit if the queue does not pick it up.

## How piece 1 works
- `src/ir/util/api-forms.ts`: lowering marks an `OperationForm`'s api operand `bare` (named, not sent); args stay on it.
- `src/ir/plan/form-write.ts`: `formWriteOf` (route request, `subject` from `id: X id`, `unfilled` = masked fields),
  `takesPageId` (the interim silent id), result checks.
- `src/ir/contract/frontend-contract.ts` `markFormWrites`: puts `sent.form` on the contract; adds `id: id` where `takesPageId`.
- `_walker/primitives/forms.ts` `emitFormOfWrite` -> `pushOperationForm` (one core for all three spellings);
  `recordOfWrite` picks the record by the id it was read with (`ctx.recordReadIds`, set in `controls.ts`).
- `_frontend/routes-module.ts`: `<Op>Request` schema and `useSend<Op>` for kinds other than `operation`.
- `designs/shadcn/v4/form-op-module.hbs`, `primitive-modal.hbs`: `given` prop; `givenFieldError` in `lib/form-failure.tsx`.
- A hand-written route requires every field, so a masked one is asked for, empty; only the aggregate's own update keeps an absent key.

## Piece 2 (not started)
1. #9085 first: merge main when it lands, before rewriting models.
2. Scaffold (`src/macros/stdlib/scaffold/_body-builders.ts`) writes `OperationForm { Api.op(id: id) }`.
3. Delete `takesPageId` and its three readers: `markFormWrites`, `checkOpFormRouteId`, `checkComponentRecordId`
   (`ui-page-structure-checks.ts`). A bare generated operation then asks for its id: in `emitFormOfWrite`, kind
   `operation` has no id field today, so it needs one (or goes through `routes.ts`).
4. `.ddd` with the bare form: `grep -rn "OperationForm *{[^}]*Api\."` (few), plus tests and docs ch. 15/16, `scaffold-macros.md`.
5. Restate `docs/decisions/D-FORM-BINDS-ACTION.md`: the action's input is the route's record. Its test (#6013): the
   form's fields are the record's minus the given ones; `test/generator/react/form-of-routed-write.test.ts` is the start.

## Piece 3 (not started)
Scaffold a routed hand-written command onto X's Detail page by its record's `id: X id` bound to `{id}`; a replaced
create or destroy keeps its place with its form (`OperationForm { Api.createOrder(…) }` already works).

## Running things here
- Browser proof: `cd test/behavioral && node run-ui.mjs form-write-ui` (about 1 min).
- The whole unit project takes over 40 min here. Pick files by grep and run them with `--project unit --reporter=verbose`.
- Do not edit `src/` during a run: the CLI tests refuse a stale build.
- Censuses that bit: frontend-contract-census, frontend-contract-layering (walker must not import `awaited-result`),
  form-spec-rederive, walker-core-framework, page-emitter baseline (`scripts/capture-baseline-fixture.mjs`).
