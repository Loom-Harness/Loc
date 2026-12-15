#!/usr/bin/env bash
# Parse the worked example's ```ddd block and fail on any error or warning.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
tmp=$(mktemp -d)
awk '/^```ddd$/{f=1;next} /^```$/{f=0} f' "$root/.claude/skills/loom-model-author/references/worked-example.md" > "$tmp/shop.ddd"
out=$(node "$root/bin/cli.js" parse "$tmp/shop.ddd" 2>&1) || { echo "$out"; exit 1; }
echo "$out" | tail -2
echo "$out" | grep -q '0 error(s), 0 warning(s)' || { echo "$out"; exit 1; }
if [ "${1:-}" = "--generate" ]; then
  node "$root/bin/cli.js" generate system "$tmp/shop.ddd" -o "$tmp/out" >/dev/null
  (cd "$tmp/out/api" && npm install --silent >/dev/null && npx tsc --noEmit -p .)
  echo "generated + typechecked"
fi
