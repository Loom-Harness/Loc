#!/bin/bash
# For the text conflicts of a running merge: run the tenant codemod on the base and on the other
# side, then merge the three.  Most conflicts that are only the rename go away.  Run in the tree.
S=$(mktemp -d); U=$(git diff --name-only --diff-filter=U | grep -vE "lock.json|ledger|allowlist|generated")
for k in 1 3; do for f in $U; do mkdir -p "$S/$k/$(dirname "$f")"; git show ":$k:$f" > "$S/$k/$f" 2>/dev/null; done
  mkdir -p "$S/$k/scripts"; cp scripts/rename-tenant.mjs "$S/$k/scripts/"; (cd "$S/$k"; git init -q .; git add -A; node scripts/rename-tenant.mjs >/dev/null); done
for f in $U; do git show ":2:$f" > "$S/m"; git merge-file --diff3 "$S/m" "$S/1/$f" "$S/3/$f"; r=$?; cp "$S/m" "$f"; if [ $r = 0 ]; then git add "$f"; else echo "HAND: $f ($r)"; fi; done
