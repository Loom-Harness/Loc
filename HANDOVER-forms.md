# Handover: #9073, forms over any routed write (FORMS-4 to the next worker)

| What | Branch | State |
|---|---|---|
| The scaffold offers the author's commands: **#9202** (draft) | `claude/9073-scaffold-commands` (e65850ad) | reviewed at c56305ce: FIX FIRST. Findings 2 to 5 are fixed in e65850ad and need a short re-check. Points 1 to 3 below are open |
| Quickstart, README, sales, storefront-system: **#9254** (draft, `Fixes #9073`) | `claude/9073-models-command` | holds #9202 and main. Not reviewed |

Both stay drafts. #9202 leaves in one train with #9235 (UNFOLD, session_01EvP37J4bkKQqTgYE641BqP, for #9204), which is stacked on it: tell UNFOLD when the head moves.

Next: points 2 and 3 below, then one re-check by the same reviewer (session_01EvP37G4XEdvYfysA2AohUd) of findings 1 to 3 and the new `CreateForm`.

## Open points of #9202
1. **An operation with a two-word name** (`closeNow`), unfolded: the button loses its `can closeNow` probe, moves behind the one-word ones, and its text key changes. #9204 keeps the short name of an unfolded handler (`_operation-names.ts`), the likely cause; not checked. The coordinator agreed that it stays with UNFOLD. The unfold test wants multi-word operations, a `when`, two languages, and the button order compared.
2. **A create that answers `T or E`** stands on the New page as an `OperationForm` behind a button. **Decided: `CreateForm` takes it**, with the refusal inline at the form, and success opens the new record. What it needs:
   - `authoredCreateOf` (`_walker/authored-create.ts`): `answersId` also for a union whose success variant is the id, and the form must read the id out of the tagged answer (it went to `/orders/[object Object]`);
   - `unmatchedApiFormsOf` (`src/ir/plan/form-write.ts`) leaves `CreateForm` alone;
   - `scaffoldNewForm` drops its `answersError` branch, and `OfferedWrite.creates` goes;
   - its test in `pages-of-api.test.ts` ("opens a create that answers an error …") and `docs/scaffold-macros.md` change with it.
   The reviewer saw the refusal shown in the form with the input kept.
3. **An untouched optional enum in an operation dialog sends its first value** (#9252, older, writes wrong data). Decided: fixed as a commit of its own.

## Where things are
- `RouteOperation.creates` / `.destroys` (`src/ir/util/route-operations.ts`): read off the method, the path and the fields, never the handler's body. `formTarget` and `authoredOperandOf` (`api-forms.ts`) read them.
- `authoredCreateOf`, `bindDestroyWrite` (`_walker/data-access.ts`): what the two forms send in place of the aggregate's own write.
- `writeLocal` (`_walker/primitives/forms.ts`): the one place a form's hook gets its name on the page.
- `ownCommands` (`_routed-commands.ts`): which command goes where, and why a create has no form.

## Not covered
- Given values on a `CreateForm` are refused, as before.
- A command at the create's route is not checked in the browser against the aggregate's invariants.
- The docker legs were not run, nor signed-in users in a browser.
- A label no translator can reach is #9049 (BUGS-9 has it).

## Running things here
- The whole fast suite takes about three hours on this machine, and a shell job is stopped after two. Run it in parts, and write down which files have reported.
- Vitest beside a `git push` (typecheck and censuses) can run out of memory: a lost worker shows only as `Errors 1 error`, and the totals do not add up.
- Censuses that bit: `form-spec-rederive-census`, `walker-core-framework-census`, `import-predicate-census`, `ir-types-budget` (lists in `test/system/ir-types-optional/`), `frontend-contract-census`, `typing-differential` (an entry per fixture).
- Browser proof: `(cd test/behavioral && npm ci)` once, then `node run-ui.mjs form-write-ui`, about a minute. It typechecks the app too.
- Mutations: one backup file per mutation. Two runs that shared one wrote a file over another.
