#!/bin/bash
# Merge origin/main into the train and redo the codemods.  Stops when a conflict needs a hand.
set -uo pipefail; export NO_COLOR=1; cd "$(git rev-parse --show-toplevel)"; H=$(dirname "$(readlink -f "$0")")
if [ -z "${NOMERGE:-}" ] && ! git rev-parse -q --verify MERGE_HEAD >/dev/null; then git fetch -q origin main; git merge origin/main --no-commit >/dev/null 2>&1; fi
for f in $(git diff --name-only --diff-filter=U); do case $f in
  *.ddd|*.ddd.txt) git checkout --theirs -- "$f";;
  src/language/generated/*|test/system/node-api-unit-import-census.allowlist.txt|test/system/frozen-output/*) git checkout --theirs -- "$f";;
  test/system/frozen-emitters.ledger.json) python3 "$H/ledger-union.py";;
  *) echo "HAND: $f"; continue;; esac; git add "$f"; done
[ -n "$(git diff --name-only --diff-filter=U)" ] && { echo "resolve these, git add, rerun"; exit 1; }
node scripts/rename-tenant.mjs
npx langium generate >/dev/null 2>&1; npx tsc -b || exit 1
for _ in 1 2; do node scripts/window-1a-sweep.mjs --rows auditable,audited,optimistic --write; done; node scripts/rename-tenant.mjs
npx langium generate >/dev/null 2>&1; npx tsc -b || exit 1
npx biome check --write . 2>&1 | grep -aE "Fixed|errors"; npx tsc -b; bash "$H/registers.sh" origin/main | grep -v ' :: '
node "$H/noop.mjs" origin/main; git status --short | grep -v '^[AMDR]  ' | head -40
