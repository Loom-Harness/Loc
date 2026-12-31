# Handover: page macros of #9163 (to the next worker)

| What | Branch | State |
|---|---|---|
| `actions` (#9287, draft) | `claude/9163-actions` (c8f1417b) | reviewed LAND at 6dd2b084, findings fixed since, with TRAIN-3 (session_01EvP37HyUvuVQn5pmzrW2P3) for train 7 |
| `has handlers(of: X)` (#9298, draft), on top of #9287 | `claude/9163-handlers-of` (5997025d) | in review by REVIEW-B30 (session_01EvP37HPEtwKaS74EZtLeKm), which writes to session_01EvP37KVK5cymrdxFdToMPS; that session fixes the findings |

Both sit on train 6 (#9286, e1c829f2). Issue #9163 stays open until `menu`, `columns`/`fields` over a workflow and `stats` are done or split off; #9264 and #9286 said `Fixes #9163` in their bodies.

## Next, in the coordinator's order
1. **`menu()` in `Nav`, and `columns` / `fields` over a workflow.** One PR, no plan round if the call form follows the existing ones.
2. The levels between `pages` and a finished page: the proposal is with the coordinator, for the owner. Do not build it before the answer.
3. `stats(of:, from:)`, only if it is small.

## What reading the code gave for item 1 (nothing is built)
- **`menu()`**: `navSections` in `src/macros/stdlib/scaffold/_frame.ts` builds the sections today. As a page macro it expands last, when every page is there, so it needs no list of added pages and no look ahead at `homePages`. `dropMenuMeta` still has to run with the frame.
  - `navSections` takes `apis` only to choose between two declarations of one name. `menu()` can use the apis of the ui.
  - It has no `of:`. `readArgs` and `PageMacroSite.declaration` in `page-macros.ts` / `page-macro-sites.ts` assume one, and rename and unfold read `site.declaration`.
  - An author who links a page by hand beside `menu()` needs `except: [Tasks.List]`, a list of page paths. `readArgs` refuses dotted names in `except:` today.
  - `Nav { menu(), testid: "nav-sidebar" }` has no syntax error today.
  - Unfolding `pages` then writes `nav: Nav { menu(), testid: … }`. The new page gets its link; `loom.page-unlinked` stops for it.
- **`columns(of: Ship)`**: the list is in `scaffoldInstanceList` (`_body-builders.ts`). The correlation column holds the link to the instance and stays written out, as the label column of an aggregate does; `pages` names it in `except:`. The columns do not sort.
- **`fields(of: Ship, from: …)`**: no scaffolded page needs it. The instance page is `InstanceView { of: … }`, which reads the state fields itself. It is for pages written by hand; ask whether it is wanted.
- `declarationNames` in `page-macros.ts` knows aggregates and parts only; a workflow has to be added, with the ambiguity rule.

## Rulings that hold
- A plain call; nothing hidden, nothing guessed. Unfold opens one level and changes no meaning.
- `except:` that names something never shown or offered (`secret`, `internal`, `private`) is an error, in every page macro. This replaces the opposite ruling in HANDOVER-forms.md.
- `actions`: `via:` is always a list; `id:` is the page's own id, because `can Api.x(id: data.id)` is refused on a page. Where a component is given the record, only `id: t.id` is taken.
- New rendering only for node and React with shadcn.

## Where things are
- `offeredActions` / `scaffoldOperations` (`_body-builders.ts`), `actionsOf` (`page-macros.ts`), `listPageOf` (`_links.ts`).
- `levels` on a macro definition (`src/macros/api/define.ts`): the smaller calls of itself a macro unfolds into. `has handlers` uses it; the levels of `pages` can.
- `writesHandlers(ctx, name)` and `handlersCalls` (`_operation-names.ts`): what the header says, per declaration.
- `test/_helpers/written-handlers.ts`: writes handlers out over both levels, and compares files in any order.

## Filed on the way
#9284 (rename of a routed command), #9292 and #9293 (both with session_01EvP37GFy4t4TqHUcFUJG4h), #9289 (by the reviewer).

## Not covered
The whole fast suite and the docker legs ran on neither branch.

## Running things here
- `rename-closure.test.ts` takes five minutes, the unfold gate and the frozen locks some more. Three vitest runs with `--maxWorkers=1` at once are what the machine takes; use a worktree per tree you edit while a suite runs.
- A new `loom.*` code needs a fixture file in `test/system/diagnostic-firing-fixtures/`; `diagMessage` takes its parameters as an object literal.
- `node scripts/test-typecheck.mjs` is a CI gate that vitest does not cover.
- The push hook checks the branch checked out in the main folder, not the worktree you push from.
- Browser proof: `(cd test/behavioral && npm ci)` once, then `node run-ui.mjs page-macros-ui`.
