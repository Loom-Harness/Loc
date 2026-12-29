# Handover: BUGS-2

State on 29 December. Session: https://claude.ai/code/session_01EvP37KC4FH3u1wJcRCchAg

## Landed
Bug train 14, PR #9034 (18a2b1d85). Closed: #9011, #9002, #8972, #8975, #9004, #9010, #8529, #8836, #9018, #9013, #8998, #8689, and with evidence #8644, #8879. #8924 stays open: its first part is on main.

## Open: bug train 15
Draft PR #9047, branch `claude/bug-train-15`, head d959ac2ab. It fixes #9027, #9025, #9021 and #9020; all four are claimed.

Next steps, in order:
1. The coordinator says when to mark it ready: `gh api -X POST repos/Loom-Harness/Loc/pulls/9047/ccr/ready_for_review`.
2. CI proves it. Merge `main` only on a conflict; one push per batch of fixes (landing rules of 29 December, last comment on #6842).
3. Arm it only when the coordinator names it next, `pr-gate` is green and the queue is empty: `gh api -X PUT repos/Loom-Harness/Loc/pulls/9047/ccr/auto_merge -f merge_method=squash`.
4. After the merge, check that the four issues closed and tell the coordinator.

`claude/field-rules-everywhere` works on patch handling too. It merged with this branch without a conflict when last tried. If it lands first, run `test/ir/operation-patch.test.ts`, `test/ir/mask-*.test.ts` and the `operation-patch` fixture on the combined tree.

Where the fixes are:
- #9027: `src/language/typing/patched-fields.ts`, `bindPatchedCommands` in `elaborate.ts`.
- #9025: `wideningCast` in `src/generator/typescript/filter-operand.ts`, read by both adapters.
- #9021: `tracedRule` in `src/generator/typescript/render-stmt.ts`.
- #9020: `collectUiMessages` in `src/generator/_walker/i18n-extract.ts`.

## Not started
#9030, #9031, #9032: only once `claude/8825-schema` is on main, which rewrites that storage code. Not claimed.

## Not done
- The frozen targets' runtime legs were not run for either train.
- A misfit message on a patched field says `string?` for a field the command declares `string`, and does not say why. The language reference explains it (chapter 6, `patch(…)`).

## Traps
- `bin/cli.js` runs `out/`: run `npx tsc -b` after an edit in `src/`, and edit nothing there while a CLI-based run is going.
- After the container resumes, Postgres (`service postgresql start`) and `dockerd` are down; the MikroORM runs and two apps of the leak sweep need them.
- A new corpus fixture needs a caller for each route it serves (`api-caller-census`) and a typing-ledger row for each bare `null` literal (`typing-differential`, in the slow `corpus` project).
