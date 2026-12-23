#!/bin/bash
# Merges a main that has the renames into a branch that does not.
#   branch-onto-renames.sh <branch-tip> <renamed-main>      (run in a clean checkout with node_modules)
# Both codemods run on the branch's merge base and on its tip, so the three-way merge sees only the
# branch's own change.  Leaves a merge of <renamed-main> in progress on a detached HEAD at <branch-tip>.
set -euo pipefail
TIP=$(git rev-parse "$1^{commit}") MAIN=$(git rev-parse "$2^{commit}"); BASE=$(git merge-base "$TIP" "$MAIN")
ROOT=$(git rev-parse --show-toplevel); W=$(mktemp -d)
for s in window-1a-sweep rename-tenant; do git show "$MAIN:scripts/$s.mjs" > "$W/$s.mjs"; done
F() { # <commit> <dir>
  git worktree add -q --detach "$W/$2" "$1"; ln -s "$ROOT/node_modules" "$W/$2/node_modules"
  ( cd "$W/$2"; npx tsc -b; cp "$W/window-1a-sweep.mjs" "$W/rename-tenant.mjs" scripts/
    node scripts/rename-tenant.mjs
    for _ in 1 2; do node scripts/window-1a-sweep.mjs --rows auditable,audited,optimistic --write; done
    node scripts/rename-tenant.mjs
    git add -A . 2>/dev/null || true; git reset -q node_modules || true
    git commit -qm "codemods" ) > "$W/$2.log" 2>&1
  git -C "$W/$2" rev-parse HEAD > "$W/$2.sha"
}
F "$BASE" base & a=$!; F "$TIP" tip & b=$!; wait $a; wait $b
git merge-tree --write-tree --merge-base="$(cat "$W/base.sha")" "$(cat "$W/tip.sha")" "$MAIN" > "$W/merge.txt" || true
T=$(head -1 "$W/merge.txt")
git switch -q --detach "$TIP"; git merge -q --no-commit --no-ff "$MAIN" >/dev/null 2>&1 || true
git read-tree --reset -u "$T"
# Locks and generated files: main's, re-minted below.
git checkout -q "$MAIN" -- src/language/generated test/system/frozen-output test/system/frozen-emitters.ledger.json 2>/dev/null || true
for d in base tip; do git worktree remove --force "$W/$d"; done
echo "conflicts (search for <<<<<<<):"; grep CONFLICT "$W/merge.txt" | grep -vE "language/generated|frozen-output|frozen-emitters" || echo none
