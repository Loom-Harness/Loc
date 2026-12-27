# BUG9 hand-over: the open serious bugs

State of 27 December, about 15:10 UTC, `origin/main` at `315509118e`. Highest issue number seen: **#8927**.

## What counts

**Serious:** an accepted model that doesn't build or crashes the generator; a wrong answer or a wrong refusal; lost or doubled data; security; a page that doesn't do what it says.

**Not serious:** speed, looks, wording, CI and tooling, internal cleanup, pure features and docs. (`ddd conform`, `ddd snapshot` and the skeleton count when they give a wrong verdict or can't handle an accepted model.)

**Frozen targets are left out:** the reference pair is `platform: node` + React with the `shadcn` pack. Skip the label `frozen-target`, and any issue whose remaining part is only about another backend, frontend or pack.

**Classes:** M = on `main`, issue still open. B = fix on a pushed branch, not on `main`. H = no fix pushed, claimed (comment or push in the last 24 h). U = unheld.

## The list

Format: `class|branch or commit|holder|issues|note`. "conflicts" = `git merge-tree` against `main` fails.

```
M|45ed84aa74|LANG1|7542|refusal fixed; the rename is on lang1-builtin-names
M|56a5befc83|-|8664 8665|
M|6d6b040f0e|-|8712|refused; rendering it is on write-draft
B|train-v12 (PR 8912)|V12 train|6318 8716 8738 8739 8749 8751 8754 8756 8757 8758 8761 8775 8776 8789|PR open, not yet mergeable
B|bug9-group9 @41277f88f5|BUG9, sent to FIX2|8773 8774 8815 8816 8830 8831 8835 8841|merges clean; in no train yet
B|bug9-group8|BUG9|8778 8781|conflicts
B|bugx-group10|BUGX|3771 7035 8780 8786 8798 8838 8839 8840 8845 8871 8872 8877 8880 8881 8882 8885 8889|3771: no booted test
B|bugx-group11|BUGX|8891 8894 8895 8898|contains group10
B|bugx-group12|BUGX|8920 8921 8922|on group11
B|bugx-rows2|BUGX|8852|
B|write-draft|shared write path|8728 8770 8908|8728: next-page half not checked
B|8905-page-per-record|shared write path|8905|
B|web1-page-reads|WEB1|8847 8853 8857|
B|web1-page-names|WEB1|8850|
B|web1-two-reads|WEB1|8867|
B|tool1-mikro-ctx-tests-8569|TOOL1|8569|
B|tool1-skeleton-exits-8595|TOOL1|8595|
B|tool1-skeleton-write-only-8772|TOOL1|8772|
B|tool1-skeleton-shapes-8863|TOOL1|8863|
B|tool1-stamped-invariant-8901|TOOL1|8901|
B|tool1-workflow-po-8619|TOOL1|8619|conflicts
B|tool1-conform-lengths-8771|TOOL1|8702 8771|conflicts
B|tool1-conform-patterns-8779|TOOL1|8762 8777 8779|conflicts
B|tool1-conform-reference-8869|TOOL1|8869|conflicts
B|leak1-8699-sweep|TOOL1 (waits on LEAK1)|8879|conflicts
B|tool1-8788-route-order|TOOL1|8788|conflicts
B|lang1-builtin-names|LANG1|8729 8730 8833|conflicts
B|6235-settings|TC4|8811|
B|5966-cron-node|EVT2|5966|waits for a design read
B|7731-envelope-sentfrom|EVT2|7731|no claim comment on the issue
B|8345-broker-dead-letters-evt2|EVT2|8345|conflicts
B|8806-erase-per-tenant|EVT2|8806|conflicts
B|8834-parked-operator-job|EVT2|8834|conflicts; covers the operator job, not the in-app half
B|page1-public-pages|PAGE1|8750|verification unfinished
B|long-bigint-4707|own session|4707|verification unfinished
B|bug11-group4|released|8298|conflicts; old, anyone may redo it
B|PR 8559|draft, no owner|8554|conflicts; never verified
B|8713-criterion-names|ARCH2|8713|conflicts
B|arch2-constant-imports|ARCH2|8733|conflicts
B|8793-port-args|see issue|8793|conflicts
B|8797-nested-read|ARCHA2|8797|conflicts
B|8848-page-bodies|ARCHA2|8848|conflicts
B|8808-memberships-second-database|see issue|8808|
B|8843-partner-check-database|see issue|8843|stacked on the 8808 branch
B|8865-snapshot-branches|see issue|8865|
B|8900-cron-never-fires|see issue|8900|
B|-|LEAK1|8783 8821|
H|-|waits on 8825|8300 8878|
H|-|see issue|8862 8866|claimed, branch not pushed
H|-|WEB1|8884 8886 8907 8909 8925|not pushed
H|-|TOOL1|8899 8902|not pushed
H|-|BUG15|8914 8915 8926 8927|at most failing tests pushed
U|-|-|8065|claim of 25 December is stale; one name left in test/sweeps/known-failures.ts
U|-|-|8906 8916|
U|-|being agreed (EVT2 side)|8919|decided, nobody claimed it
U|-|LEAK1|8870 8893|
```

## Daily count

```bash
git fetch origin --prune
d=$(mktemp -d)
p=1; while :; do
  gh api "repos/Loom-Harness/Loc/issues?state=open&per_page=100&page=$p" > $d/p$p.json || break
  [ "$(jq length $d/p$p.json)" -lt 100 ] && break; p=$((p+1))
done          # page by hand: `gh api --paginate` can stop without saying so
jq -r '.[]|select(.pull_request==null)|[.number,([.labels[].name]|join(",")),.title]|@tsv' $d/p*.json | sort -n > $d/open.tsv

# listed here but closed since (drop them)
awk -F'|' '/^[MBHU]\|/{n=split($4,a," ");for(i=1;i<=n;i++)print a[i]}' HANDOVER-BUG9.md | sort > $d/listed
comm -23 $d/listed <(cut -f1 $d/open.tsv | sort)
# new since last time (read each one; set LAST to the number at the top)
awk -F'\t' -v LAST=8927 '$1>LAST && $2!~/frozen-target|vision|design/' $d/open.tsv
# reopened
jq -r '.[]|select(.pull_request==null and .state_reason=="reopened")|.number' $d/p*.json
# the numbers to report, after editing the list
awk -F'|' '/^[MBHU]\|/{c[$1]+=split($4,a," ")} END{for(k in c)print k, c[k]}' HANDOVER-BUG9.md
```

For every H and U, read the newest comment before counting it: claims change by the hour.

## Does a branch really contain its fix?

A commit message that names the issue proves nothing. Check all of these (`b` = branch, `n` = issue):

```bash
git log --no-merges --format='%h %s' origin/main..origin/$b -E --grep="#$n\b"  # only a starting point
git merge-base --is-ancestor <sha> origin/main && echo "on main"
git cherry -v origin/main origin/$b                   # + not on main, - same patch is there
git cherry -v origin/<train> origin/$b origin/main    # + not in that train
git diff origin/main...origin/$b -- src kit designs packages test
git merge-tree --write-tree --name-only origin/main origin/$b   # exit 1 = conflicts
```

Then read the diff: there must be real code for this issue and a test that reaches it. A branch with only tests, docs or re-recorded output is not a fix. A train may adapt a commit, so `+` can be a false alarm: compare the diffs (`git range-diff`) before calling it missing.

## Who takes what

| Kind | Session |
|---|---|
| security | LEAK1 |
| React pages and forms | WEB1 |
| general bug groups | BUGX |
| events | EVT2 |
| tools | TOOL1 |
| language | LANG1 |
| bug trains | FIX2 |

Once a day, send the coordinator only the four numbers and the unheld issue numbers.
