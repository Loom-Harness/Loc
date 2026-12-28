# Handover ARCH2 (28 December). Do not merge this branch.

## State: nothing of mine is unpushed

| Branch | Head | Where it is |
|---|---|---|
| `claude/arch2-constant-imports` | a498a3d0b3 | on `main` with train R (#8959): node part of #7873, #8733, #8505 |
| `claude/arch2-react-imports` | 6f6d8d4334 | #8689, first six emitters. Not on `main`, no PR |
| `claude/arch2-frontend-collectors` | f85f9ff163 | done: its commit is in `claude/arch2-react-imports` |

`claude/arch2-react-imports` = `claude/write-draft` (9182ac3062) + my commits + `main` with
train R. It can only land after or with `claude/write-draft` (bug train 11, FIX2). That branch
conflicts with `main` in three files, which are already resolved here:
`_frontend/workflows-module.ts`, `test/behavioral/corpus.json`, `test/behavioral/run-ui.mjs`.

ARCHLEAD cleared the design of the first three steps (shared schema names, `api-module`,
`page-shell`). The later four commits (`workflows-module`, `projections-module`,
`routes-module`, `store-builder`) are not design-read yet.

## What is proven

Checked on 68d056a068; 6f6d8d4334 on top of it only deletes comments in one message file.
- Full suite: 60,023 passed, 1 failed (`behavior.ts` over 600 lines). 6f6d8d4334 fixes that; its
  test file, the build and lint pass there. The full suite was not repeated on it.
- Output of 1,247 models compared with `claude/write-draft` + `main`: unchanged except for
  unused imports gone (`api/customer.ts` in two examples, `api/accessRecord.ts` in one model,
  `api/projections.ts` in two) and one store importing another by the shorter path (`./till`
  for `../stores/till`).
- Frozen-output lock passes unchanged; the Svelte files are declared byte-identical.
- Not run: browser suite (`test/behavioral/run-ui.mjs`), corpus `tsc`, compile sweep, boots.

## How it works now

- `src/generator/_frontend/ts-frontend-symbols.ts`: symbols and slots shared by React, Vue and
  Svelte, and `finalizeFrontendModule`. `~@api/x` is a module beside the api modules (Svelte
  keeps them under `src/lib/api`).
- `src/generator/react/react-symbols.ts`: the symbols of a page, component or store.
- An import slot may carry `plain`: names a template or walker primitive still writes as text.
  It is scaffolding. ARCHLEAD's terms: its uses are counted, the count falls with each step,
  and the last step deletes the option.
- `test/system/import-predicate-census.test.ts` holds both counts for React: 55 predicated
  imports, 58 plain-name sites. Node must have none.

## Left in #8689 (all of it is in v1, one emitter file per PR, output byte-identical)

1. The names the page shell still imports by hand: `Decimal`, `toast`, `signOut`, user
   components, extern functions, the DTO types of `component-prop-type.ts` / `StateTypes`.
   Convert them where they are written (`_walker/walker-core.ts`, `_walker/js-expr-leaves.ts`,
   `react/walker/tsx-target.ts`), not in the shell. Those files are shared with frozen
   frontends, so each of their finalizers must take the markers first.
2. The walker primitives (`addImport`, `addPageImport`, … : the 58 sites; `forms.ts` has most).
3. The design-pack templates (`designs/shadcn/v4`): they need a way to write a ref.
4. `react/frames-emitter.ts` with the `app-shell` template, then `emit-templates`, `org-switch`,
   `write-runtime`, `realtime-handlers-builder`, `ref-label-runtime`, and `_frontend/auth-ui.ts`,
   `extern-functions.ts`, `realtime.ts`.
5. The Playwright side: `page-objects-builder`, `workflow-page-object`, `e2e-harness`.
6. Three api-module leftovers: `import { z }` is a constant line; `routes-module` adds it only
   if the text says `z.`; `projections-module` keeps an unused `moneySchema` import for the
   frozen frontends (React writes it too).

## Other open threads

- #7873 stays open. The node imports are done; check its second half (a call to a generated
  read takes its arguments from that read's signature) against `main` before closing it.
- #8713 (ARCHA2) builds on a498a3d0b3, which is on `main` now.
- #8950: ten corpus fixtures fail ruff or mypy on Python. Filed, frozen, nobody on it.

## Traps

- `bin/cli.js` refuses to run while a `src/` file is newer than `out/`. Restoring a mutated file
  by copy makes it newer: run `npx tsc -b` after, or every CLI test in a suite run fails.
- Finalize a page before `unshadowShell` / `componentAliases`: they read the import lines.
- A `plain` name that another module's import takes must still be written, or the component
  alias is never made (a user component called `Fragment`).
- Vue keeps its hand-written query import: its frozen output imports hooks it does not call.
- Text searches over unfinalized text also see marker text (`hasMarkers`, `/\bz\./`).
- Do not set `run-frozen` on a train: `main` itself is red there (#8950, #8442, #8448).
- Elixir's corpus leg needs `LOOM_HEX_MIRROR=1` and small batches here; Java's needs the
  Gradle mirror script in `~/.gradle/init.d`.
