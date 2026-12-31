# Handover: #9073, forms over any routed write (FORMS-3 to the next worker)

Piece 1 (#9158) is on main. Three PRs are stacked on it, plus one branch without a PR.

| What | Branch | State |
|---|---|---|
| Piece 2, `OperationForm` names its record: **#9186** | `claude/9073-form-names-id` (e89e55ede) | reviewed LAND, CI green, coordinator armed it |
| `DestroyForm` names its record: **#9197** (draft) | `claude/9073-destroy-names-id` (79164b77b) | reviewed LAND, wording points fixed. Lands in the train of session_01EvP37GAQgreMkoZb7KBBSP: leave it a draft |
| Piece 3, the scaffold offers the author's commands: **#9202** (draft) | `claude/9073-scaffold-commands` (db910eefe) | reviewed: DO NOT LAND YET. **Two lists to do, below**, then one push and one re-check |
| Quickstart, sales, storefront-system on `command AddProduct` | `claude/9073-models-command` | no PR. Sits on #9202 + main + #9185. Open it last, as a draft, with `Fixes #9073` |

We land in trains: every PR stays a draft. When #9202 and the models are reviewed, tell the coordinator.

Each branch holds the commits of the one above it. After a merge: `git rebase --onto origin/main <old base>`.

## First list for #9202: the New page stays (coordinator, 31 December)
Unfolding `has handlers` must not change the pages. Today a create the author wrote (an unfolded `CreateOrder`
too) opens from a dialog on the list and the New page goes away. Wanted:
- The New page always stays, and the list's button goes there, whatever wrote the create.
- Delete stays on the record's page: the same button and confirm for an unfolded `DestroyOrder`, a dialog
  (`OperationForm … then: navigate(Orders.List())`, as now) for a command of another name.
- Proof: generate a model before and after unfolding its handlers; the pages differ in nothing a user sees. Also keep
  the reviewer's Dock case: one statement more in the create or the destroy, and the pages still build.

What stands in the way: `CreateForm` / `DestroyForm` take only a write of kind `create` / `destroy`, and the kind comes from
the handler's body (`handlerAction`, `routed-api-operations.ts`). It also decides the route's gates, so leave it alone.
With one statement more the kind is `route`, the aggregate's api module has no hook for it, and the form is refused.

### A way to do it (worked out, not started)
1. `RouteOperation` (`src/ir/util/route-operations.ts`), beside `startsWorkflow`: `creates?: <Agg>` for a route in the slot of
   `createOperation(agg)` whose handler answers that aggregate's id or nothing, and `destroys?: <Agg>` for `Destroy<Agg>` in the
   destroy's slot with `id` as its only field. Carry both onto `pageApiOp` in `routeOpCall` (`lower-expr.ts`), with a
   rule in `src/ir/contract/ui-spec.ts`.
2. `formTarget` (`api-forms.ts`) answers them. `nameFormOperands` marks such an operand `bare`; for a `CreateForm` only with
   nothing given, or a given value would be dropped without a word.
3. `page-call-checks.ts`: `sentTo` is `id` for `destroys` too. `checkCreateFormOf` and `checkDestroyFormOf` leave an operand with
   `creates` / `destroys` alone (the aggregate's own create may be internal).
4. `lower.ts`: `dropNonConstructibleNewPages` keeps a New page whose form names a resolved write;
   `stripNonConstructibleListCreate` strips the button only when the ui has no New page.
5. `frontend-contract.ts` `markFormWrites`: also `CreateForm` / `DestroyForm` over kind `route`.
6. Emitters (`_walker/primitives/forms.ts`): with `pageApiOp.sent`, take request and hook from `../api/routes`
   (`<Op>Request`, `useSend<Op>`). `emitFormOfAggregate`: the hook answers the id itself, so `created`, not `created.id`,
   and the same for `create.earlier.saved`; an unfolded `Create<Agg>` keeps `createRequestFields`, a command of another name
   uses its own payload. `renderFormOfWiring` (`page-shell.ts`) hardcodes `Create<Agg>Request`, `useCreate<Agg>` and the module.
   `emitDestroyForm`: check how `click` of a routed write takes the id (an input field, not `to`).
7. Scaffold: `_pages.ts` writes the New page again. A command that answers `T or E` cannot go through `CreateForm`: use
   `OperationForm` with arms and `then:`. Drop `opts.create` in `scaffoldList` and `creates` in `OfferedWrite`. `ownCommands`
   counts a `Destroy<Agg>` as the aggregate's own.

I would let `CreateForm` take **any** command in the create's slot (`CreateForm { SalesApi.placeOrder }`): a page with one button
that opens a dialog is a poor New page. The coordinator wrote `OperationForm` there; ask.

Tests to change with it: `pages-of-api.test.ts` ("keeps the write's place", "offers the commands over internal writes",
"offers the same forms …"), `form-write-ui.mjs` (Tray and Crate create from the list today), `docs/scaffold-macros.md`, the
PR body.

## Second list for #9202: the review (session_01EvP37JRQQ4KxTm6B8mgogT), as the coordinator ruled
1. HIGH. A command's name can break the page. `DeleteOrder` beside a `DestroyForm` declares `const deleteOrder` twice;
   `Navigate` declares `const navigate` twice; `Window` hides `window.confirm`. A model that builds today breaks. Name a
   form's hook local apart from the page's own names (`navigate`, `window`, `delete<Agg>`, the reads) in one place, so
   that a hand-written form is safe too. The local is `opCamel` in `_walker/op-dialog.ts` (`opDialogNames`); the page and the dialog's
   use of it both read that function. `storeReservedNames` is the like for stores. Prove it with `DeleteOrder`, `Navigate` and `Window`.
2. `then: Text { "x" }` parses and does not compile. A diagnostic says what `then:` takes, on every form that has it.
3. `then:` replaces the default success toast (today both show). `form-op-module.hbs`, `hasThen`.
4. Warn when the aggregate's create cannot be made from any page, and say why (a header-bound command at `POST /orders`).
5. List in `docs/scaffold-macros.md` what gets no form: a create at another path, `{order}` with `order: Order id`, a command a
   workflow catches, a command of an api the pages are not built from.
6. An old link to `/orders/new` opened the Detail page: goes away with the New page.

## Afterwards
- `claude/9073-models-command`: quickstart, README (byte-identical to it), `sales.ddd`, `storefront-system.ddd` with its wire
  golden, and a new browser case `quickstart-ui`. Passed: `ddd test examples/quickstart.ddd`,
  `run.mjs storefront-system`, `run-ui.mjs quickstart-ui`, and the 2,744 tests that name these models. Not run: the docker legs.
- The comment on #6013: `D-FORM-BINDS-ACTION` has its gate with #9186; tick its row.
- Open: #9164 (a `use` handle's record does not prefill), #9194 (a page without `route:`).
- A command's button shows for a user its `requires` refuses; the form shows the refusal. Said in #9202.

## Running things here
- `npx vitest run --reporter=verbose` to a file: the default reporter prints nothing until the end. About 180 files a batch, 4
  workers; a batch takes 5 to 15 minutes. Do not edit `src/` meanwhile: the CLI refuses a stale build and its tests fail.
- `git push` runs the census hook and takes about 10 minutes.
- Browser proof: `(cd test/behavioral && npm ci)` once, then `node run-ui.mjs form-write-ui form-record-ui`, one run at a time.
- Suites that bite: `typing-differential` (keyed by the text of an inline model, so a changed test model needs a new key),
  `frozen-target-refusal` (key order), `diagnostic-catalog` (600 lines a family; `system.ts` has 598), `decision-gates`, `ir-types-budget`,
  `pack-chrome-i18n`, `page-form-unrouted`, `walker-query-view`, `frozen-output-lock-*`, `ddd parse` over every tracked model with a
  page, and `LOOM_COMPILE_SWEEP=1 npx vitest run --maxWorkers=3 test/e2e/compile-sweep- -t "React on shadcn"` (4 min).
- After a form change: `node scripts/capture-baseline-fixture.mjs`.
