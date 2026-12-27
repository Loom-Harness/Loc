# Handover: CODEMOD (lane C of #8825), 27 December

## State in one line
The rewrite runner is built and pushed; **nothing has run wide**. The run waits for ARCHLEAD's word
(planned 2 January), for lane B (tenant field) and for train V13 on `main`.

## Branch
`claude/8825-codemod` @ `cc416ed478`. No PR. Never force-pushed.
**Take only `scripts/` from it.** It also holds sample rewrites under `test/` (three corpus
fixtures and `test/behavioral/principals.mjs`) that do not parse without lane B.

Other inputs: `claude/lang1-resources-clause` @ `7477c484ec` (#5811), `claude/lang1-field-access-front`
@ `477e941c4f` (#8913), `claude/5826-header-settings` @ `b5796ec138` (#5826 + #6235, in V13),
`claude/8825-tenant-field` (lane B; the tenant step has never run against it).

## How it runs (`npm run build` first)
    node scripts/rewrite-pass.mjs list|dry-run|apply <step|all>
    node scripts/rewrite-pass.mjs check-order [n] [file…]     # both orders, compare
`all` = `tenant`, `resources` (#5811), `schema` (#8878), `access-word` (#8913).
`header-settings` and `removed-settings` run only by name: they land with V13; lanes use them to rebase.
Exit 2 = items listed for a person. Each script's header says what it edits and what it only lists.

After `apply all`:
    LOOM_TYPING_DIFF_REKEY=origin/main npx vitest run test/system/typing-differential.test.ts
then re-record goldens, re-initialise migration snapshots, re-mint the locks. Read why each golden
changed; a change other than names, types or NULL is a finding for ARCHLEAD.

## Proven
- Order check, the four steps of `all`: 120 files, 0 differ.
- Tenant values on the old compiler: five fixtures, node behavioural run; the only failure was from
  seeded rows, which the script no longer adds by default.
- On an older joined tree (LANG1 + TC4 `src/`, then `resources`, `header-settings`,
  `removed-settings`, `schema`): frozen-output lock matched TC4's; 2646 models had no refused setting left.
- `resources` on LANG1's grammar: frozen lock 8/8, test typecheck clean.

## Not proven
- The `tenant` step against lane B's compiler: renamed models have never been parsed with a `tenant`
  field (the macros still wrote `tenantId`), and the claim retype has never compiled.
- Its rewrite of models inside `.ts` tests (trial only, never compiled or tested).
- A joined trial with `access-word`, or one on current `main`. The full test suite.

## Left
1. When V13 is on `main`: rerun `check-order` and a joined trial (ARCHLEAD pings). Recipe: detached
   worktree of `main`, merge or apply the open heads' `src/`, `npm run langium:generate && npm run build`,
   copy this branch's `scripts/`, apply the steps, run `test/system/frozen-output-lock` and
   `node scripts/test-typecheck.mjs`. Apply `tenant` only with lane B in the tree.
2. The common pass, on ARCHLEAD's word. Hand lists and verdicts for odd tenant values:
   #8825, comment 8117379125 (made before later changes; regenerate with `dry-run`).
3. #8903 (compiler `dataSource*` names to resource words, byte-identical output, Langium output
   regenerated; frozen emitters need their ledger entry). Start once the pass and LANG1's #3844 are
   on `main`; on `main` about 12 January. Not claimed on the issue. LANG1's #8924/#8063 rebase on it.

## Traps
- #8825 has since grown: the owner put the full version in v1 (child tables carry `tenant_id`).
  No change to the scripts is known to follow; check before the run.
- Tenant step: `--seed` adds a registry row only for an authored `with currentTenant` or
  `organizationContext`; `--retype-claim` is on. It never edits comments, docs or goldens.
- `test/behavioral/two-tenancies.ddd`: two registries read one claim, so it has no `<Registry> id`
  type. Lane B's to answer.
- Tenant values with no table id are listed, not edited; `not-a-guid` is malformed on purpose.
- A step that renames what the parser reads needs a pair in `scripts/rewrite/spellings.mjs`.
- A tenant dry run over all `.ddd` takes about 7 minutes.
- `git checkout origin/main -- test` in a trial tree leaves newer files behind as untracked.
- The push hook refuses a merge-only push, and a refusal skips the whole Bash call. A push takes
  about 10 minutes of preflight.
- Test sources that build model text from string pieces are invisible to the text steps; they show
  up as parse errors in their own test.
- The one stash in this session's checkout is an old copy of committed work; ignore it.
