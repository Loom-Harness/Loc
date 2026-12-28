# Handover IMPORTS 2 (28 December). Do not merge this branch.

## State
| Branch | Head | Where it is |
|---|---|---|
| `claude/imports-2` | eb86b6cf0 | point 2 of #8689, finished, pushed. Contains `claude/imports-1` and `main` |
| `claude/imports-3` | 57a62f039 | point 3, finished, pushed. Contains `claude/imports-2`. This branch adds only this file and `tools/` |

Both merge into `main` of 28 December, 23:20, without a conflict. Points 4 to 6 are not started.

## Proof
| Check | `imports-2` | `imports-3` |
|---|---|---|
| Corpus output against `imports-1` + `main`, 1,592 cells | 0 differ, at the head | 0 differ, at the head |
| 106 web models on a user's own pack | not run | 0 differ, at the head |
| Unit suite, with the frozen-output lock | 64,380 tests, 1 failure (`walker-core-framework-census`), fixed in eb86b6cf0 and that file re-run green; the suite itself ran on fce4d1b93 and 47f5f0a57 | 48 of 48 shards, 64,382 tests, 0 failures, at the head |
| Compile sweep | 24/24, at the head | 24/24, before the last two refactors |
| Browser suite | not run (once, on point 3) | 57 passed, 0 failed, before the last two refactors |

The "last two refactors" are eb86b6cf0 and 57a62f039; the corpus output at the head is identical, so
the sweep and the browser suite read the same generated code.
Censuses: predicated imports 41 -> 40, names registered beside their text 63 -> 18, the `plain` option is gone.
The message of a39d2d808 says three `ApiError` imports were unused. That is wrong: shadcn's query
view writes the name. 4dc95f75f declares it, and no import disappears in points 2 and 3.

## How point 2 works
- `_walker/name-from.ts`: `nameFrom(scope, from, name)` and `typeFrom` register the import (that is
  the place of the line) and return `target.reference?.(from, name) ?? name`. The caller writes the
  returned text. Only `tsxTarget` has `reference`; a frozen frontend writes the bare name as before.
- `t` in pack fragments is written by `_packs/pack-chrome.ts`, by reference on the reference pair only.
- `aliasImports` (`react/walker/shadowing.ts`) renames a name the page declares itself, on the
  reference. Only `navigate` still goes through the text replacement in `unshadowShell`.
- `render-primitive.ts` re-exports `addImportToMap`, so the frozen page shells stay untouched.

## How point 3 works
- `_packs/template-references.ts`: when built-in shadcn is loaded, each name `pack.json` declares for
  a `primitive-*`, `field-input-*` or `form-*` template becomes its reference in the static text of
  the Handlebars tree. User text is never searched. A capitalised tag nobody declares throws.
- Names composed with a value come from the emitter as tokens: `requestSchema`, `mutationHook`,
  `optionsHook` (`formNames`, `idTargetNames` in `page-shell.ts`), `packName`, `partName`.
- `LoadedPack.references` is set only for built-in shadcn. For every other pack `viewSlots`
  (`react/react-symbols.ts`) writes the lines out as text: whole for a frozen pack, filtered for a
  user's own (the decision, one sentence in `docs/design-packs.md`).

## Traps
- A lower-case name a template writes without declaring it does not throw: it is simply not
  imported. `test/generator/_packs/template-references.test.ts` compares the text with `pack.json`.
- Declare a name at the template that writes it, not at the one that includes it.
- `ctx.imports` on the reference pair now only gives a line its place. A registered name that no
  reference uses gives no import.
- Whole-file templates (`App.tsx`, `app-shell`, the frames) are not finalized; their references are only spelled.
- Tests that call `tsxTarget` or a pack
  directly see markers, `spellMarkers` spells them.
- The fixtures in `test/fixtures/baseline-output` must not change. If one does, an import is missing.

## Left for points 4 to 6
- Finalize `App.tsx` and the shell; then `spelledWithImports` and the `navigate` replacement can go.
- The predicated imports in `react/public-pages.ts`, `react/org-switch.ts` and the shells: most of the 40.
- The 18 names still registered beside their text: `PLAIN_CEILING` in `import-predicate-census.test.ts` counts them.
- An unused `moneySchema` line stays because the frozen frontends share its emitter.

## Tools (`tools/`; set the paths at the top first)
- `cap.sh <root> <name>` captures 1,592 cells in parallel, `cap1.sh <root> <name> 4` one shard after
  another (use it beside a running suite); `capc1.sh <root> <name>` captures the user's own pack `tools/acme`.
- `cmp.py <before> <after>` groups the differences.
- `units.sh <root> <tag> 48 3` runs the unit suite in shards, `resume.sh` only those without a result.
  It needs about 2 hours here and a background command ends at 2 hours: plan on one `resume.sh`.
- Run the proof in a second worktree (symlink `node_modules`, copy `out/`); edits then miss a running suite.
