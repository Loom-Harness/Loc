# ARCHC handover (27 December 2026)

Role: reviews that try to break a branch, plus assigned bug fixes. Node only.
Findings about access rules go to the coordinator by message, not here and not on GitHub.

## Handed over, waiting for a train

| Branch | Head | Work | State |
|---|---|---|---|
| `claude/8862-one-copy-per-row` | `983dc02242` | #8862, one copy per row read twice (RS-41) | for train S; main merged in |
| `claude/archc-context-labels` | `315f65b62a` | field access across contexts | cleared by ARCHLEAD and LEAK1; train S or V13 |

### #8862: proven
- The 48 failures train S found are fixed. The four `authz` census files (node, dotnet, others,
  gate census) pass with 8,035 tests at `22874d0922`, the commit before main was merged in.
- After the merge: the node census, `test/kit` and the store tests pass (3,340 tests). The four
  RS-41 fixtures pass on Drizzle and on MikroORM and match their goldens.
- The updated check on the unscoped row read fails when `openAside` is taken out.

### #8862: not proven
- The dotnet and others census files were not run again after the merge.
- The full `test/system` tier has not finished in one run on this branch.
- A merge with other work: `noteStored(work)` belongs after `assertPassed`'s early `return false`.

### Field access: proven
- 8,109 tests in `test/ir` and its neighbours pass; 0 of 940 models are newly refused.

## Reviews finished

| Branch | Head | Result |
|---|---|---|
| `claude/8918-lineage-reads` (MASK1) | `2ccb24ea51` | cleared; also fixes #8982. MASK1 was told |
| `claude/8825-reference-columns` (ARCHB10, lane A step 2) | `6cd441b873` | cleared. ARCHB10's session had ended, so it was not told |

## Reviews owed

1. #8345, EVT2: `claude/8345-broker-dead-letters-evt2` @ `402a8978e3`. Not started. FIX2 waits for it.
2. #5179, ARCHA2: `claude/5179-part-writes`. `68e315a4f7` is cleared; the change that copies every
   stored part put in a second place is not reviewed. Try the cases that must not copy: a part that
   stays in its own list, a part the body built and stores once. Also `l.qty += 1` on a part.
3. #5824, LANG1: `claude/lang1-enum-match` @ `0db20d4f20`. Not started.
4. #8825 lanes B (tenant field), D (read before write), C (fixtures), then the joined head. These
   come before the other reviews once they are pushed.

## Left to do

- When `claude/archc-context-labels` is on main, tell LEAK1 (it adds its models to the sweep). The
  coordinator has the text of the follow-up issue.

## Issues filed

#8942 (derived field through an `X id` does not compile), #8966 (abstract base loses parts),
#8977 (`ddd diff` against the chain compares no wire), #8982 (fixed by the #8918 branch).

## How to test a model quickly

- Check: `node bin/cli.js parse <model.ddd>`. Rebuild with `npx tsc -b` after any `src` change.
- Every `auth: required` system needs `auth { provider: keycloak  enforcement: opt }`.
- Boot fixtures: `cd test/behavioral; source /opt/loom-tc/env.sh; node run.mjs <case>`, and
  `run-mikroorm.mjs <case>` with `DATABASE_URL` on a Postgres 18 container.
- `LOOM_WIRE_UPDATE=1` records a golden again. Read the diff before you commit it.
- If `dockerd` stops at once, delete a stale `/var/run/docker/containerd/containerd.pid`.
- Run one test suite at a time with `--maxWorkers=3`. Two at once ran out of memory twice.
