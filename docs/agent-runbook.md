# Agent runbook — how a session executes one issue

*The standing protocol for any work item. The kickoff prompt is two lines (below). Work state lives in GitHub issues; this file is the protocol only, and changes only when the protocol does.*

## 0. Inputs
You were given an issue (`#N`), or asked to find one. Everything else is discoverable:
- The issue: goal, acceptance, `area:` labels, links — and its **comments**, which carry scope changes, blockers and earlier attempts. The issue is the work's only status record: there is no second copy to update in a doc.
- A legacy `M-Tx.y` mission is picked up through an issue too. **Search first** — issues open *and* closed whose title or body names the id — and use the one you find; file a new one (title `M-Tx.y: …`) only when none exists. Owner decisions still pending are collected in #3316. Design records the issue links into the legacy record (removed from the tree; [browse it in history](https://github.com/Loom-Harness/Loc/tree/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs)) still apply.
- Repo ground rules: `CLAUDE.md` and `experience_gathered.md`; the rulings a reviewer enforces by reading are in [`docs/review-checklist.md`](review-checklist.md).
- Pinned decisions: `docs/decisions/<D-TAG>.md`, one file per tag — a `D-*` tag wins; re-open it explicitly rather than diverging.

## 1. Verify the issue still stands — before any code
Issues rot like mission statuses did: fixed by a neighbouring PR, half-done by a session that stopped, or duplicated by an issue filed an hour later. Every check below is cheap next to building something twice.

1. **Sync.** `git fetch origin main && git switch -c <branch> origin/main`.
2. **Still open, still the same work?** Read the issue body and every comment. A comment that narrows scope or names a blocker wins over the body.
3. **Held by someone?** It is held when any of these is true; then stop and pick something else:
   - an assignee, or the `in-progress` label, with a claim comment or a branch push in the last 24h;
   - an open PR — draft included — that says `Fixes #N` / `Refs #N`, or a train PR that lists it (search open PRs for `#N`).
   An assignee or label with nothing newer than 24h is a stale claim: take it over by saying so in a comment (§2).
   - **Waiting on a rework?** The `waits-on-rework` label means an architectural rework is rewriting the code or surface the issue touches. A `⏸ Waits on #X` comment names the slice and the reason. Don't start it while `#X` is open; pick something else, or work on `#X` itself. When `#X` merges, re-check the premise (step 4), since the issue may now be done, moot, or smaller. Then remove the label.
   - **Needs an owner decision?** Under the `needs-owner` label the issue isn't claimable. Pending decisions are collected in #3316.
4. **Premise on fresh `main`.** Code-verify what the issue says is broken or missing: grep the gates / emitters / tests it names, check `git log --oneline -30` for the area.
   - **Already done** → close it with the evidence (commit or `file:line`), `state_reason: completed`.
   - **Partly done** → comment what is done (with evidence) and what remains, edit *Acceptance* down to the remainder, then claim that.
   - **Premise wrong** (the behaviour is intended, or the repro no longer reproduces) → comment why and close as `not_planned`.
5. **Duplicate?** Search open issues for the same `loom.*` code, error text, files and `M-Tx.y` id. Two issues for one piece of work: keep the older (or the better-specified), close the other as `duplicate` with a link, and move anything new from it into the survivor.

## 2. Claim on the issue
Assign yourself, add the `in-progress` label, and comment:

```
Claimed — session <link>, branch <branch>.
Touches: <files / area>. Plan: <one line>.
```

Re-read the issue; if another claim landed first, back off — the earliest claim comment wins. Update the comment when the scope changes. A claim with no update or branch push for 24h is stale — a new session may take it over by saying so in a comment.

**No draft PR, no doc edit to claim.** A claim is the issue's assignee, label and comment, nothing else. (A draft PR is how a train member hands over finished work — see "Trains" — not a claim.)

**Letting go.** If you stop before the acceptance is met — blocked, out of time, re-scoped — release the claim: comment what is done and what remains (with branch and evidence), edit the body so the next session inherits reality, unassign yourself and remove `in-progress`. An abandoned claim with no comment costs the next session a day.

## 3. Design before code (when the issue says so)
Grammar-touching or `design` work: read the linked design records, follow the matching skill (`language-feature-developer`, `dependency-upgrade`, `generated-stack-verifier`, `parity-auditor`), and put the resolved open questions in the issue (a decision that will hold goes in a new `docs/decisions/<D-TAG>.md` with the code PR). A decision is not recorded until its gate is named: the record ends with `**Enforced by:** `<test path>`, …`, each named test mentioning the tag, or with `**Enforced by:** none, tracked by #N — <why>` (a live fence), or — where a hard gate is impractical — `**Enforced by:** review — `docs/review-checklist.md#<tag>` — <why>`, with a section in [`docs/review-checklist.md`](review-checklist.md) that names the tag. A not-built record also joins `NOT_BUILT` in `test/system/decision-gates.test.ts`.

## 4. Implement to the repo's bar
- Every target, or an honest `loom.*` gate on the rest — never a silent gap, crash or emitted TODO. A new `*-unsupported` gap cites its owning issue as `mission: "#NNNN"` in `src/diagnostics/unsupported-register.ts`.
- New behavior: a parsing test, a negative validator test, a generator test per affected backend, completeness-pin updates.
- Run the gates locally before pushing (`docs/testing.md` → "Running any CI gate locally"). Never push to see a check's verdict.

## Frozen targets
The reference pair is `platform: node` (Hono) and React with the `shadcn` design pack. Every other target is frozen: .NET, Java, Python and Elixir; Vue, Svelte, Angular, Feliz, Flutter and LiveView/HEEx; every other design pack. Each target states it as its `frozen` fact in `src/platform/target-facts.ts` (a design pack in `PACK_FAMILY_FACTS`, `src/util/builtin-formats.ts`), and code reads the fact, never a target name.

1. **A frozen emitter changes in four ways only:**
   - a refactor whose output is byte-identical over the corpus (`scripts/capture-corpus-snapshot.mjs --diff` and `scripts/capture-frontend-snapshot.mjs --diff`, before and after);
   - a change decided in shared code that flows into it mechanically, proved by one run of that target's existing wire-golden leg;
   - an honest refusal, where the target would need new rendering;
   - a security or dependency version bump, declared in the ledger with the reason naming the bump and proved by that target's existing legs.

   No new rendering and no ordinary bug fixes. A frozen target keeps compiling: its typecheck and the byte-identical corpus diff hold on every change.
2. **A new construct lands its decisions once** — grammar, validators, lowering, `src/ir/plan/` facts — and renders on the reference pair only:
   - list it in `src/util/post-freeze-constructs.ts`, with its detector in `POST_FREEZE_ROWS` (`src/ir/validate/checks/frozen-target-checks.ts`); phase ⑦ then refuses it on every frozen platform, ui framework and design pack with `loom.target-frozen-unsupported`;
   - put a new leaf on the live half of its contract — `LiveExprLeaves`, `LiveStmtLeaves`, `PostFreezeWorkflowKind`, `LiveWalkerSeams` — which only the node and React tables are typed with, so they fail to typecheck until they render it and no frozen table changes;
   - a new pack primitive template joins `POST_FREEZE_PRIMITIVES`, which the required-template gate asks of the live packs only.
3. **A change under a frozen target's directory is declared.** `test/system/frozen-emitter-census.test.ts` hashes every frozen generator, platform surface and design pack against `test/system/frozen-emitters.lock.json` and fails on any other content. Declare it with `node scripts/frozen-emitters.mjs --declare <byte-identical|flow-through|refusal> "<why>"` and put the proof in the PR body. Each declared source file gets its own declaration file under `test/system/frozen-emitters.ledger/`, so declarations of different files never conflict. A declaration names the exact content it covers: a later change needs a new one, a declaration the tree has moved past fails as stale, and one past its review date (at most 30 days) fails until `--fold` moves the ledger into the lock.

   **A frozen target's output is locked too.** `test/system/frozen-output-lock-<k>.test.ts` generates the committed inputs under `test/fixtures/frozen-output/` (`*.ddd.txt`, kept out of the `.ddd` censuses) and compares each frozen deployable's emitted tree against `test/system/frozen-output/shard-<k>.lock.json`. So a shared change (lowerer, `ir/plan`, `_expr`, `_walker`, the SQL renderer) that alters a frozen target's output fails, even when no frozen file changed. If the change is a mechanical flow-through, re-lock with `LOOM_FROZEN_OUTPUT_UPDATE=1 npx vitest run test/system/frozen-output-lock` and say in the PR body what changed. If it would be new rendering, refuse the construct instead (rule 2). The inputs are the smallest set that reaches every frozen-emitter code block the frozen targets' generator tests reached.

   **A frozen target's test directory takes no new string-tier assertion.** `test/system/string-tier-ratchet.test.ts` holds each frozen directory at its exact count: an addition fails, and a drain lowers the ceiling to the new count. The output lock, not a `toContain` pin, is what watches a frozen target's emitted text.
4. **A fixture leaves a frozen backend's manifest row only when rule 1 ends in a refusal**, and its sidecar names that backend under `frozenRefused`. The count per backend is the **unfreeze debt**: `test/system/unfreeze-debt.test.ts` computes it from the sidecars, prints it and proves each refusal fires; no total is written down.
5. **A bug on a frozen target** is filed with the `frozen-target` label and waits; a fix that would change frozen output lands on node and the shared layer only. Known isolation leaks on frozen backends are listed on their issues, not fixed. The docs mark frozen targets experimental.
6. **A target is unfrozen by passing the conformance gate on the corpus.** Its fact flips, its `frozenRefused` entries return to its rows, and it renders every post-freeze construct.

## 5. Stay inside the issue — file what you find
Anything you discover that the issue's acceptance does not need is **filed, not fixed**:
1. Search for a duplicate (code, error text, file). If found, comment your repro there.
2. Otherwise open a *Found while working* issue (`found-in-flight` + `area:` labels): where you found it, smallest repro you already have, observed vs expected, suspect `file:line` only if seen. Two minutes, no root-causing.
3. Fix it in your PR only if your own acceptance gate cannot pass without it — minimally, and file the remainder.

Too big for one session? Split the issue into sub-issues, finish one, leave the rest unclaimed.

**Reworks hold their dependents.** If an issue you're filing or reading would be rewritten or deleted by an open rework issue (a per-backend fix that a shared plan replaces, or a bug in a surface being removed), don't fix it in place. Add `waits-on-rework` and comment `⏸ Waits on #X: <the concrete overlap>`. If it's really a requirement of the rework, make it a sub-issue of `#X` instead. When a rework slice merges, its author re-checks every issue labelled for it: close the moot ones with evidence, and unlabel the rest.

## 6. Close the loop
- Open the PR ready-for-review when it is built and green locally, body `Fixes #N` plus what changed and the gates you ran. Use `Fixes` only when the PR meets the whole acceptance; for part of it use `Refs #N` and say on the issue what remains, so the merge does not close unfinished work.
- If the work turned out bigger, smaller or different than the issue says, edit the issue (body and *Acceptance*) so the next reader inherits reality — the issue, not a doc, is the record.
- Docs that describe behavior (reference docs, `docs/decisions/`, `experience_gathered.md`) change in the same PR as the code. Status, progress notes and handoffs go in issue comments — never a PR of their own.
- **Merge it yourself — never leave the merge to the owner.** Once the PR is ready for review, enable auto-merge on it, so it enters the merge queue the moment it is green. A stacked PR gets auto-merge too and lands after its base (retarget it to `main` once the base merges). Then drive it: a red check, a conflict or a queue ejection on it is your work until it has merged. A train worker's draft member is the exception: the coordinator queues the train.
- **Done** = acceptance met, PR green or queued, discoveries filed. The final report lists the PR and every issue you filed. Then stop — don't take the next issue unless you were asked to.

## Waves and evals
- A wave is a parent issue; each packet is a sub-issue with disjoint `Touches:`. A coordinator files and orders them; workers claim one each.
- An eval / audit session's deliverable is a parent issue with one sub-issue per finding. Fix sessions claim those.

## Trains — how a fleet lands its work

A fleet does not send one PR per worker through the merge queue. Each queue entry re-runs the whole queue gate set (~75 jobs, ~240 runner-minutes); an entry ejected for a conflict or a red check costs that again plus a round trip; and parallel PRs in one area conflict with each other in the queue, one ejection at a time. A **coordinator** stacks the workers' changes into one **train** and puts only the train through the queue.

**Workers**
- Work the issue as above (§1–§5), but open the PR as a **draft**, based on `main`, with no `run-*` labels. A draft runs only the seconds-cheap lane (`langium-generated`, `workflow-lint`, `pr-gate`); the fan-out and the fast suite are draft-gated (`docs/ci-gating.md` → "Draft PRs and the runner queue"), so a member push costs almost no runner time.
- Run the gates locally — the fast suite, the push preflight (typecheck + censuses on `origin/main + HEAD`), and the heavy gates for your area. CI will not run them for you until the train does.
- **Never mark a member ready for review** — that fires the full fan-out on it. Tell the coordinator the branch is done (issue comment or message).

**Coordinator**
1. Branch the train from fresh `main`. Merge each finished member in with a **merge commit** — never squash or rebase — so each member's commits survive, `git bisect` can walk them, and a member PR based on `main` is closed as merged when the train lands.
2. **3–8 members**, preferably one `area:`. Resolve conflicts between members once, here, instead of in the queue.
3. Before queueing: merge `origin/main` once, run the push preflight, then `npm run prequeue` — it runs the fast queue gates on `origin/main` + the train in a throwaway worktree (`tsc -b`, test typecheck, lint, the whole vitest suite, langium-generated) and lists every queue gate it did not run, with the reason; `--heavy` adds the generated-project builds the diff reaches and `--runtime` the docker legs (`docs/testing.md` → "Running any CI gate locally" has the tier table). Read the not-run list: each gate on it still runs in the queue. Then open **one** ready-for-review PR (title `Train: #a #b #c`, members listed in the body, each `Fixes #N` carried over), push **once**, enable auto-merge.
4. **Red, in CI or after a queue ejection:** read which check failed and find the member from the log; when that is not obvious, `git bisect` over the member merges **locally** — never re-run CI to bisect. Rebuild the train without that member (do not revert on top), push once, and hand the member back to its worker on its draft.
5. A member that keeps conflicting with `main` lands first, alone: ask the owner to jump it to the front of the queue rather than syncing it again.

**Rules learned the hard way**
- No pushes while the train is queued — GitHub refuses them (GH006), and a sync of a queued PR re-runs everything for nothing.
- **Pulling a queued train to fix it.** A session has no dequeue button, and a push to a queued PR is refused with GH006. The lever is: close the PR (closing removes it from the queue), push the fix, reopen it, mark it ready for review, and enable auto-merge again. Closing and reopening keeps the PR number, its `Fixes #N` lines and its review history.
- **Rebuild before a mutation run.** `bin/cli.js` runs the compiled `out/`, so a mutation made in `src/` reaches no CLI-driven leg until `npx tsc -b` has run. The CLI refuses to start while a `src/` file is newer than the last build.
- A member PR whose base is another member (a stacked PR) is **not** auto-closed when the train lands; close it by hand.
- One push per fix. A conflict with `main` is the only reason to sync an open train.
- **A queue timeout drops auto-merge.** When the merge queue removes a train for exceeding its checks timeout (a `removed_from_merge_queue` event, not a failed check), auto-merge is switched off. Re-enable it by hand once the cause is clear, or the train sits ready and never re-enters the queue.
- **A conflicted PR runs no workflows.** GitHub starts no `pull_request` workflow on a PR that conflicts with its base, so nothing reports on its head; the scheduled `pr-gate` sweep marks it failed with "PR conflicts with main". Merge `main` and push.

## Merge queue and conductor rules

- **Holds.** A hold has a cause. Find it and report it to the coordinator; never reopen the PR or recreate its commits to get past it.
- **Arming.** Request squash when arming (the PR rule allows only squash). A queue entry that reads `merge_method: merge` is expected: the queue's own method is MERGE. It is not a fault and not a stall cause.
- **Stuck gate.** When a queue head has every check finished and `pr-gate` still `in_progress`, the queue stalls. Re-run that SHA's "PR gate" run.
- **Retargets.** Retargeting a stacked PR's base cancels its running checks; re-run them after the retarget.
- **Docker jobs.** Docker Hub refuses runner pulls, so every job that runs docker or compose uses `.github/actions/docker-mirror` (`mirror.gcr.io`).
- **New workflows.** A new workflow is added to the `workflow_run` list in `pr-gate.yml`, to the `ci-red-alarm.yml` list when it is scheduled, and to the skip-gate and local-run-mapping censuses; its on-demand waiver goes once it is wired. The owner-approval request for a workflow edit lists all of these.
- **Ratchets.** Growing one (allowlist, ceiling, unfreeze debt) needs a reason in the PR body and a payback issue.
- **A ratchet that grows with features holds one line per item, never a total.** Two totals edited in parallel always conflict. Where the items are not already lines of their own, keep a file per owner (`test/_helpers/line-files.ts`, as `test/conformance/probe-census.not-probed/`).
- **Hand-offs.** Workers send hand-offs to the coordinator, which relays them to the conductor; sibling sessions can't always message each other.
- **Shared Postgres.** A test on a shared CI cluster tolerates cluster-wide leftovers such as roles (`DROP ROLE IF EXISTS`).
- **Conductor context.** A conductor near 500k context stops acting; rotate it at about 400k.

## The kickoff prompt

> Work issue **#N** in Loom-Harness/Loc. Follow `docs/agent-runbook.md` end to end — verify on fresh `main`, claim on the issue, file anything you discover instead of fixing it, and stop when the PR is green.

To let a session pick its own work: replace the first sentence with *"Pick the highest-priority unassigned open issue labelled `area:<x>` (or none)."*
