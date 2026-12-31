# Handover: forms and page macros (FORMS-5 to the next worker)

| What | Branch | State |
|---|---|---|
| Unset form fields (#9252), `CreateForm` for a create that answers `T or E`: **#9258** (draft) | `claude/9252-forms-unset` (cf62792b) | reviewed: LAND. Its browser proofs ran before the last merge of main, `form-write-ui` after it |
| Page macros `columns`, `fields`, `cards` (#9163, first part): **#9264** (draft) | `claude/9163-body-macros` (4003dafa) | reviewed: LAND at 632de23b. 4003dafa adds the reviewer's three leftovers, not re-reviewed; its 121 related test files, lint and `page-macros-ui` pass |

Both stay drafts and leave in a train (TRAIN-2). Both touch `test/system/frozen-output/*.lock.json`: after a conflict there, take main's files and rewrite them with `LOOM_FROZEN_OUTPUT_UPDATE=1 npx vitest run test/system/frozen-output-lock-`, once `npx tsc -b` has run. Reviewer of both: session_01EvP37GisZso2sySu3JET9e.

## Next, in this order
1. **#9270**: an explicit null and a default. A hand-written command drops the default when the form sends null. Taken out of #9258; the acceptance is on the issue.
2. **`actions` and `handlers(of:)` of #9163.** A plan of at most 20 lines to the coordinator first, no code before the answer. `menu` and `stats` come after. The levels between `pages` and a finished page: not at all.

## Rulings that hold
- The spelling is a plain call inside the page body. An unfolded page keeps following the model; unfold opens one level.
- `columns` leaves nothing out by itself. `pages` names in `except:` what the label column shows already, the audit bookkeeping, and the columns past the sixth.
- An `except:` that has no effect is an error. A hidden field named there is allowed, so that hiding a field later does not break the page.
- Hidden fields follow the page rules, with a test per kind of field.

## Where things are
- `src/language/page-macro-sites.ts`: which calls are page macros. `src/macros/page-macros.ts`: what they become. The lists of columns and fields come from `_body-builders.ts` (`columnEntries`, `fieldEntries`, `cardEntries`), which `pages` uses too.
- `expandPageMacros` runs last in the expander. `unfoldPageMacro` is in `src/language/lsp/unfold-macro.ts`.
- `form-helpers.ts` (`initialValueTs`, `memberSeedTs`): the value a field starts with. `createdIdOf` (`src/ir/plan/form-write.ts`): the id in the answer of a create.
- `isDeclaredError` (`kit/react/src/platform/draft.ts`): a declared error is an answer, whatever its status; the draft is not kept as unclear.

## Filed on the way
#9261 (a field added in another file reaches a page only when the page's own file is edited), #9262, #9263, #9265, #9266, #9267, #9270.

## Not covered
- The whole fast suite and the docker legs ran on neither branch; the train runs them.
- The new page macros are not checked in a browser for a signed-in user.

## Running things here
- Vitest reads `src/` live: do not edit a tree while its suite runs. Use a second worktree.
- `bin/cli.js` and `run-ui.mjs` run the compiled `out/`: `npx tsc -b` first.
- Three vitest runs with `--maxWorkers=1` are what this machine takes. More, or a `git push` beside them, can end in a lost worker (`Errors 1 error`).
- Browser proof: `(cd test/behavioral && npm ci)` once, then `node run-ui.mjs page-macros-ui` or `form-write-ui`, about a minute. It typechecks the app too.
- Mutations: copy the file aside, never `git checkout`.
- `typing-differential` needs an entry per new fixture and runs for more than ten minutes.
