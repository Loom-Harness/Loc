# Handover IMPORTS (28 December). Do not merge this branch.

## State
| Branch | Head | Where it is |
|---|---|---|
| `claude/imports-1` | e4e6faa76 | point 1 of #8689, finished, pushed. Contains train 12 @ 9220127b6, which is in `main` now; merges cleanly |
| `claude/imports-2`, `-3` | none | not started in code; the design is below |

Four unread commits: see my comment on #8689. Left of them: the store's `t`, an uncounted `plain` (point 2).

## Proof of `claude/imports-1`
All on e4e6faa76. Full unit suite: 1 failure of about 61,000, `repeated-clause.test.ts`; it fails on
train 12 alone too and `main` fixed it in 1aff660cd (merge `main` first). Frozen-output lock unchanged.
Output, train tip against this head, 1,589 cells: only an unused `toast` import gone (3 cells of one
model). Compile sweep 24/24. Browser suite: 57 passed, 0 failed.

## How point 1 works
- `WalkerTarget` has two optional seams, `componentTag` and `importedCallee`. React answers with a
  reference; a frozen frontend has neither, so the walker writes the bare name as before.
- `jsExprLeavesFor(decimal)`, `defaultInitForJs(type, decimal)`, `storeFieldInitJs(field, decimal)`:
  the target spells decimal.js's class. The frozen ones pass the bare name.
- `componentPropTsType` takes `PropNames`; React's is `RecordTypes` in `react/react-symbols.ts`.
- `finishView` in `react/walker/page-shell.ts` writes the head of a page and of a component. A user
  component is `~@component/<Name>` until then: the file is finalized once without its components,
  and a name that is already bound makes the tag `<Name>View`. No second render.
- `aliasEffects` (`shadowing.ts`) renames `toast` / `signOut` on the reference. `t` and `navigate`
  still go through the text replacement in `unshadowShell`.
- Census ceilings: predicated imports 56 -> 41, plain names still 63 (the train added code that raised both).
- `R.signIn` sits beside `R.signOut` (`aliasEffects` renames it `startSignIn`); `reactLeavesFor(decimal)` is React's leaf table.

## Point 2: names the walker primitives write
- Add one function beside `addImport` in `_walker/render-primitive.ts`, for example
  `nameFrom(ctx, from, name)`: it registers the import as today and returns
  `ctx.target.reference?.(from, name) ?? name`; a `typeFrom` twin for types. The caller writes the
  returned text. Only `tsxTarget` gets `reference` (`oneHopRef`, `refType`).
- `plainSlots(imports, code)` then gives a name as `plain` only where `code` holds no reference to
  it. The registration is only the place and order of the line, so the output stays identical.
- Written by the walker, so they convert: `showRefusalToast`, `ApiError`, `useAction`,
  `EarlierSave`, `WriteAnswer`, `getLocale`, `BoolValue`, `ReadFailure`, `fieldErrorText`,
  `MoneyDraft`, `RefLabel`, `LocaleSwitcher`, `OrgSwitch`, `Apps`, the data-grid child, the gate
  hooks, the form state types, and `t` / `tRich`. New with train 12: `SortHeader` / `ariaSort`,
  `useCell`, the enum labels from `lib/enums`.
- Code that searches the text for these names must search for the reference: `liftActionRuns`
  (`useAction(`), `PICKER_FAILURE_TAG` and `FIELD_ERROR_TEXT` in `forms.ts`, `CHROME_T_CALL`,
  `PACK_CHROME_T_CALL`, and `t` in `unshadowShell` (move it to `aliasEffects`).
- `t` is written by the walker and by the pack helpers (`_packs/pack-chrome.ts`). Convert both at
  once, but not for whole-file templates (`app-shell`), which nothing finalizes.

## Point 3: names the design-pack templates write
- Most of `forms.ts` registers names a template writes (`useForm`, `zodResolver`, `Dialog`,
  `FormFailure`, `useFormWrite`). Proposal: when shadcn's `primitive-*`, `field-input-*` and
  `form-*` templates are loaded, replace each name `pack.json` declares for that template in the
  static parts of the Handlebars tree (`ContentStatement`) with its reference. User text is never
  searched. A capitalised tag the template does not declare throws.
- `pack.json` then has to declare per template what `forms.ts` registers now; `form-op-module`'s
  names stand under `primitive-modal`.
- Composed names (`use{{opPascal}}{{aggregateName}}`, `use{{this.name}}Options`,
  `Create{{aggregateName}}Request`) need a token from the emitter.
- Frozen React packs import whole declared sets, used or not, and their output is locked: they keep
  `ctx.imports` and get plain import lines as text. The reference pair then ignores `ctx.imports`,
  and the `plain` option can be deleted.
- Not decided, ask ARCHLEAD: a pack that is neither shadcn nor built in. The proposal treats it like
  a frozen pack, with today's filter for names it never writes (`importsSaidIn`).

## Traps
- One module may have three lines in one file (pack names, read hooks, mutation hooks). Each slot is
  `exclusive` with its own `order`; a reference no slot claims goes after the last import.
- `App.tsx` is a template and is not finalized: `spelledWithImports` turns a frame's references into
  its import list. That goes with point 4,
  as do the predicated imports train 12 added in `react/public-pages.ts`, `react/org-switch.ts` and the shells.
- Keep `R.Decimal` a value reference even for a type (React writes `import Decimal`; the routes module writes `import type`).
- Tests that call `tsxTarget` directly see references; `spellMarkers` spells them.
- Run the proof in a second worktree (symlink `node_modules`, copy `out/`); edits then miss a running suite.

## Comparing output
`tools/` on this branch: `cap.sh <root> <name> [shards]` captures 1,589 cells (every tracked model,
the React packs, each web model on the other frontends) in about 5 minutes; `cmp.py <before> <after>`
groups the differences. Set the paths at the top first.
