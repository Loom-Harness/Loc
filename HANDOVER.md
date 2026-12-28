# Handover TC4: decimal(p, s), word operators, version cut (27 Dec)

## 1. `decimal(p, s)` (#7062): built, waits for the re-mint
- Branch `claude/7062-decimal-size` @ c7a7f6b758, on top of `claude/8873-stored-columns` (merged to 9dfdd00906). It replaces `claude/7062-exact-decimal`; ignore that one. No PR; open one only when the coordinator gives the slot.
- Decision and rules: `docs/decisions/D-DECIMAL-SIZE.md`; design note: issue comment 8129462687 on #7062.
- Shape: `decimal(p, s)` lowers to the primitive `money` with `precision` / `scale`. Read the size with `sizeOf` / `ownSizeOf` / `isNumberSized` (`src/ir/util/codec.ts`). Up to 15 digits is a JSON number, above that a string.
- To review: `readExact` in `src/platform/hono/shared/emit.ts` (the 422), `storedExact` in `src/generator/typescript/numeric-codec.ts` (overflow).

Proven:
- Behavioural `exact-decimal`: node 6 checks on PGlite; MikroORM 3 on Postgres (before the last #8873 merge); goldens match.
- Browser `exact-decimal-ui`: a typed amount with too many decimals is refused, a computed one is rounded half-even, a form refuses at the field. Fails when the typed mark is removed.
- About 21,000 related tests; eight reverted pieces each fail a test.
- Full node leg, before the last #8873 merge: 439 cases, 0 golden divergences, no failure. Full browser leg: green (two cases on another installed Chromium). After the merge: 26,982 tests of system, conformance, React and behavioral pass; the only reds are the base's, below.

Left:
- Merge the final #8873 / #8825 and main. Red on the base too, not from this work: `census-reach` (stored-columns-census has no reach floor) and two tests of `diagnostic-message-hygiene` (two `column-name-checks.ts` sites are not listed).
- The frozen-output lock is recorded on this branch against that base; record it again after the last merge (`LOOM_FROZEN_OUTPUT_UPDATE=1`). Against the base, 246 of the 247 changed models were compared: only `field.decimal-range` and `field.decimal-scale` in the message list, plus node's working precision (76) in 21. The last one does not generate on its own.
- PR text must say: a page rounds only what it computed, half-even as the server does; a typed amount with too many decimals is an error, never rounded; the two texts reach frozen targets through the shared message list; no frozen emitter source changed.
- The corpus model uses `keyed by`; after #5826 the header rewrite script turns it into `key:`.

## 2. Word operators (#8923): `claude/8923-word-operators` @ bab22074d8
Finished and tested. Lands alone, after #8825 and #8866. When landing:
- `src/language/canonical-form.ts`: rename the `OPERATOR` / `PREFIX` keys `"&&"`, `"||"`, `"!"` to `and`, `or`, `not`. Add #8866's test row: one rule in both spellings has one id.
- Merge with #8960 (UI1): keep `CondExpr` in `CallableGates` when, in `observe … when` and in the header `requires` of Workflow and Projection, and `ContextQualifiedName` in `BuilderCall`. Add the row `operation x() when a and not b { go() }` to `test/language/print/gate-print.test.ts`.
- Never resolve `src/language/generated/` by hand: `npm run langium:generate`.
- Then run the branch's rewrite script over models that landed since.

## 3. Settings as `key: value` (#5826) and `claude/6235-settings`
`claude/5826-header-settings` @ b5796ec138 was handed to FIX3 for V13, after train R. Script commands: issue comment 8125112214 on #5826. Keep the branch for fixes.

## 4. Release rehearsal and cut (#6235)
- Cut branch `claude/6235-version-cut`; release pages `claude/hard1-v1-release-pages` @ 35c5c6ebb7. The cut branch still misses that last commit: merge the pages first.
- Rehearse: `node scripts/version-cut.mjs --rehearse <dir> <ref>…`; on a conflict resolve it, then `--rehearse <dir> --continue <ref>…`. Pushes nothing, about 5 minutes. The cut: `node scripts/version-cut.mjs 1`, only on the coordinator's word.
- Not in the script's `CODEMODS` list yet: the scripts of #8923 and #5826. Add them when those are on main.
- Done: main with train 10 (`claude/6235-rehearsal-2` @ 472b627daa, gate green, 6 behavioural cases); the same with #8923, #5826 and the settings (`claude/6235-rehearsal-3` @ 2f6ebb055d, gate green). Next: after #8825 and after the language pack.
- Checklist: comment 8065384876 on #6235. Survey: comment 8040678080 on #6842. Not yet updated there: `decimal(p, s)` is in v1, rehearsal 2 done, #5826 goes with V13, #8923 also waits for #8866.
- Docs test by a fresh agent: #8971 (parent), #8972 to #8975, all free to pick up. #8972 is decided: a hint before v1 that names `unique (…)`.

## 5. Facts for the release docs
- `docs/release-notes-v1.md` already says that frozen targets are experimental and outside the 1.x promise.
- Database roles (`docs/kubernetes.md`): node with Drizzle signs in twice: `DATABASE_URL` is the app's own role, `MIGRATOR_DATABASE_URL` the owner, for migrations and seeds. The start is refused when the app's role could change append-only rows. `persistence: mikroorm` uses `DATABASE_URL` alone.
- Sign-in claims are read in their declared type, and a malformed one refuses the token. Check that `docs/auth.md` and `docs/tenancy.md` say it for the tenant claim after #8825.
- `fetchOutside` / `OUTSIDE_FETCH_ALLOW` (#8821) is on `claude/leak1-8821-outside-fetch`, not on main; its docs are in `docs/extern.md` there. Check that it landed before the notes name it.
- `decimal(p, s)`: the row in the release pages says "coming"; it becomes "today" when #7062 is on main.

## 6. Traps
- `bin/cli.js` runs the compiled `out/`: `npx tsc -b` after every edit, or it refuses. Don't edit `src/` while a long test run is going.
- At most 3 vitest workers in all on 4 cores; more gives false timeouts.
- Browser leg: `node run-ui.mjs [case]` in `test/behavioral` calls `playwright install`. In the cloud container put an `npx` in front of `PATH` that skips it; the installed Chromium is found by itself.
- Cases with a broker need Docker. MikroORM: `DATABASE_URL=… node run-mikroorm.mjs <case>` with a real Postgres.
- A new diagnostic needs a message, a docs anchor, a firing fixture; a new AST slot also a name-slot row and a surface model. A new test model may need a typing allowance, keyed by a hash of its text: `LOOM_TYPING_DIFF_REKEY=<ref>` after editing it.
