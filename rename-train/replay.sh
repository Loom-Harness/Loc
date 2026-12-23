#!/bin/bash
# Replays the rename train on another base.
#   replay.sh <old-base> <old-tip> <new-base> <branch>
# F(x) is x after both codemods.  The hand edits are the difference F(old-base) -> old-tip;
# they are merged three-way onto F(new-base).  Locks and generated files come from the new
# base and are re-minted afterwards.
set -euo pipefail
OB=$(git rev-parse "$1^{commit}") OT=$(git rev-parse "$2^{commit}") NB=$(git rev-parse "$3^{commit}") BR=$4
ROOT=$(git rev-parse --show-toplevel); W=${WORK:-$(mktemp -d)}
GEN=(src/language/generated test/system/frozen-output test/system/frozen-emitters.lock.json)
for s in window-1a-sweep rename-tenant; do git show "$OT:scripts/$s.mjs" > "$W/$s.mjs"; done
F() { # <base> <dir>
  git worktree add -q --detach "$W/$2" "$1"; ln -s "$ROOT/node_modules" "$W/$2/node_modules"
  ( cd "$W/$2"; npx tsc -b >&2
    cp "$W/window-1a-sweep.mjs" "$W/rename-tenant.mjs" scripts/
    node scripts/rename-tenant.mjs >&2; for _ in 1 2; do node scripts/window-1a-sweep.mjs --rows auditable,audited,optimistic --write; done >&2
    node scripts/rename-tenant.mjs >&2
    git add -A . >/dev/null 2>&1 || true; git reset -q node_modules 2>/dev/null || true
    git commit -qnm "Codemods: timestamped/attributed, changeAudited, optimisticallyConcurrent, tenant"
    git rev-parse HEAD ) > "$W/$2.sha"
}
F "$OB" old & a=$!; F "$NB" new & b=$!; wait $a; wait $b
FO=$(cat "$W/old.sha") FN=$(cat "$W/new.sha"); echo "F(old)=$FO F(new)=$FN"
T=$(git merge-tree --write-tree --merge-base="$FO" "$FN" "$OT" | tee "$W/merge.txt" | head -1) || true
git switch -q -C "$BR" "$FN" --no-track
git read-tree -m -u HEAD "$T"
for p in "${GEN[@]}"; do git checkout -q HEAD -- "$p" 2>/dev/null || true; done
if ! git grep -q "^<<<<<<< "; then git commit -qm "Rename train: hand edits"; fi
echo "--- conflicts (locks and generated files excluded):"
grep CONFLICT "$W/merge.txt" | grep -v -e language/generated -e frozen-output -e frozen-emitters.lock || echo none
echo "next: resolve, npx langium generate, npx tsc -b, re-mint the locks"
