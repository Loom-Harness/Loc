# Handover IMPORTS 4 (29 December). Do not merge this branch.

Work: `claude/imports-4` @ 1st commit on `main` 443142602, points 4 to 6 of #8689. This branch adds only this file and `tools/`.

## What changed
- `App.tsx` and `main.tsx`: the templates place each import with `{{{importFrom "<from>"}}}`; names stand in
  `pack.json` under `app-shell` / `main`. Live pack: a finalizer slot. A user's pack: `writeHeader`
  (`_packs/template-references.ts`) fills the line with the names the file says. Old user shells keep the `imports` list.
- Page names are references (`pageRef`, `placePages`), so are `navigate` (`NAVIGATE`, `placeNavigate`; the walker reads
  `target.navigator`) and the tags of frames. `spelledWithImports`, `unshadowShell`, `unshadowPages` are gone.
- `ts.ts`: slot option `withDefault` (`import React, { useState }`).
- `react/resolved-imports.ts`: on the live pack, an import no module or installed package provides stops the generation.
- `test/generator/_packs/template-free-names.test.ts`: lower-case names a template writes undeclared.
- `import-predicate-census.test.ts`: counts replaced by two lists with reasons (`PREDICATED`: 7 sites, `PLACED`: 18).

## Output against `main` (1,607 cells, 107 on the user's pack): only unused imports went
- `signOut` in `App.tsx` under a ui frame; with public pages also `useSession`
- `toast as sonnerToast` in `RealtimeHandlers.tsx` when no handler shows a toast
- `moneySchema` in `projections.ts` when no row names it

## Seeded defects, each caught
undeclared `cn` in the shell; `Outlet` missing under `primitive-frame`; `page-per-path.tsx` not written; a hand-written predicated import.

## Proof still to read
Unit suite in 48 shards, then compile sweep, then `run-ui.mjs`: `tools/units.sh`, `tools/chain.sh`. The session's report has the results; without one, run them again.

## Trap
`finalizeTsModule` reads a module that starts with `./` as the file's own (`tsLocal`): name project modules `~/src/...` or `~@api/...`.
