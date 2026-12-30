# Handover: land #9074 (three spellings), then #3844

Coordinator: session_01EvP37FWE341sRCpTfaKYhK. Run the landing on its go; arm only on its word.
#9074 waits for #9054, #9070 and #9064. This branch holds the PR's three commits, split right:

- C1 `ad512243b` compiler, kit, docs, hand-edited tests, the four rewrite scripts
- C2 `ac18a973f` only what the script writes. Proved: remade from C1 it is byte-identical
- C3 `4855bcca7` goldens and locks

Same tree as the PR head `bc821c094`, whose own commit 2 wrongly holds the scripts. Use the commits here.
Never merge `HANDOVER.md` or `handover/`.

## Final run
Mark #9074 ready FIRST (#9072: no push after that = it may never enter the queue). REST: `gh api -X POST repos/loom-harness/loc/pulls/9074/ccr/ready_for_review`.

    git fetch origin main claude/rewrite-spellings claude/handover-rewrite
    git switch -C claude/rewrite-spellings origin/main && git cherry-pick ad512243b
    git archive origin/claude/handover-rewrite handover | tar x     # untracked helpers; delete before lint and push
    # conflict: keep main's side, redo the rename in it, `git cherry-pick --continue` BEFORE any --amend.
    # generated parser: take any side, the next line rebuilds it
    npm run langium:generate && npx tsc -b
    node handover/ledger.mjs             # frozen ledger: main's reason + "Comments only", new hash
    git add -A ':!handover' && git commit --amend --no-edit
    # C2
    node scripts/rewrite-pass.mjs apply all    # exit 2 is normal: "417: read as the old form" (test/sweeps/axes.ts)
    npx biome format --write $(git diff --name-only | grep -E '\.(ts|tsx|mjs)$')
    git add -A ':!handover' && git commit -C ac18a973f
    node scripts/rewrite-pass.mjs dry-run all | grep -c '^write'      # 0
    # C3
    git checkout 4855bcca7 -- test/behavioral/wire-golden/{audit-two-contexts,audit-two-databases,change-audited,lifecycle-guard-scaffolded,read-audit,read-audit-cache,read-audit-dead-letter,read-audit-tenant,row-rules-without-tenant-history,shared-audit-no-tenant,tenant-membership,tenant-with}.json
    git rm test/fixtures/baseline-output/docs/datasources.md; git checkout 4855bcca7 -- test/fixtures/baseline-output/docs/resources.md
    npx tsc -b; (cd test/behavioral && LOOM_WIRE_UPDATE=1 node run.mjs <those 12 + each new one from the grep>)
    grep -rl subjectId test/behavioral/wire-golden                    # must be empty; a hit is a new audit fixture
    LOOM_FROZEN_OUTPUT_UPDATE=1 npx vitest run test/system/frozen-output-lock
    LOOM_TYPING_DIFF_REKEY=origin/main npx vitest run test/system/typing-differential.test.ts
    git add -A ':!handover' && git commit -C 4855bcca7
Checks: `node scripts/test-typecheck.mjs`, `npx biome ci .`, suites touched by main or by hand, `frozen-emitter-census`, `diagnostic-firing-census`.
Parse: `node handover/parse-all.mjs <built checkout> <tree> 0 1` here and in a main worktree, then diff.
MikroORM corpus, not run yet, once: `cd test/behavioral && DATABASE_URL=… node run-mikroorm.mjs` (real Postgres; other variables in `behavioral-e2e-mikroorm.yml`).
Then one `git push --force-with-lease`, CI, report, wait for the word to arm.

## What may change, anything else is a finding
- 12 audit goldens lose `subjectType`/`subjectId`; `read-audit` and `read-audit-dead-letter` have 7 fewer disclosures.
- Frozen lock: one input, `d1881423ebc6a4fd` in shard 3 (Flutter `AuditEntry`). Typing ledger: keys only, same `n` and `why`.
- Parse: only the fixtures `loom.field-access-line`, `loom.removed-sensitive-of` added, `loom.disclosure-subject-field`, `loom.sensitive-subject-missing` removed.

## #3844 (`internal operation`), own PR after #9074 is on main
Do not merge `claude/lang1-internal-operation`: it carries an older #8913 (35 conflicts). Take its own change:

    git switch -c claude/internal-operation origin/main
    git diff --binary 477e941c4 e91c5df8d | git apply --3way      # 55 files, tried: 13 conflict
Conflicts: docs 06, target-language.md, target-language-rules.txt, messages/behavior.ts, typescript/emit/aggregate.ts, lower-members.ts, types/members.ts, api-checks.ts, ui-page-structure-checks.ts, generated/ast.ts (regenerate), ddd-hover.ts, patch-calls.ts, rate-limit.ts.
Its fixture and test still say `dataSources:`: run `rewrite-pass.mjs apply all`. Build and tests of it on this base: not tried.

## Traps
- Rebuild (`npx tsc -b`) after every `src/` edit, or CLI tests fail as stale. Do not edit `src/` while a suite runs.
- Keeping main's side of a test drops hand edits (`secret-flow.test.ts`, `repeated-clause.test.ts`, `rule-flow/calls.mjs`).
- The fast suite in one run passes 1 h: use `--shard=i/8`, about 14 min each. `web/` was never typechecked here.
