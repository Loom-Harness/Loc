#!/usr/bin/env bash
# Generates desk.ddd for both adapters, converts it, compiles it and boots every
# app against a real Postgres.  About a minute after the first npm install.
#   ./run.sh <pg url without database> <empty work dir> [--defects] [--cost]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../.." && pwd)
pg=$1; work=$2; shift 2
mkdir -p "$work"
port=4200
for orm in drizzle mikroorm; do
  dir="$work/$orm"; mkdir -p "$dir"
  if [ ! -d "$dir/out/d/node_modules" ]; then
    if [ $orm = mikroorm ]; then sed 's/platform: node$/platform: node { persistence: mikroorm }/' "$here/desk.ddd" > "$dir/desk.ddd"; else cp "$here/desk.ddd" "$dir/"; fi
    (cd "$dir"; for c in "scaffold desk.ddd -o out" "migrate add init desk.ddd" "generate system desk.ddd -o out"; do node "$root/bin/cli.js" $c > "$dir/cli.log" 2>&1 || { cat "$dir/cli.log"; exit 1; }; done
     cd out/d && npm install --no-audit --no-fund --silent)
  fi
  node "$here/convert.mjs" "$dir/out/d" "$dir/converted"
  node "$here/convert.mjs" "$dir/out/d" "$dir/repositories-only" --repositories-only
  for v in converted repositories-only; do ln -sfn "$dir/out/d/node_modules" "$dir/$v/node_modules"; done
  for v in out/d converted repositories-only; do cp "$here/hand/import-order-handler-impl.ts" "$dir/$v/sales/"; done
done
# The kit file by itself, against a fake handle.
cp "$here/kit/work.test.ts" "$work/drizzle/converted/platform/"
(cd "$work/drizzle/converted/platform" && node --import tsx --test --test-timeout=5000 work.test.ts | grep -E "^(not )?ok|^# (pass|fail)")
pids=()
for orm in drizzle mikroorm; do for v in converted repositories-only; do
  (cd "$work/$orm/$v"; node_modules/.bin/tsc --noEmit --preserveSymlinks && echo "tsc: $orm $v compiles") & pids+=($!)
done; done
for p in "${pids[@]}"; do wait "$p"; done; pids=()
for orm in drizzle mikroorm; do for v in out/d converted repositories-only; do
  port=$((port + 1)); name=${orm}_${v//[^a-z]/_}
  node "$here/boot.mjs" "$work/$orm/$v" "$pg/proto_$name" $port > "$work/$name.json" & pids+=($!)
done; done
for p in "${pids[@]}"; do wait "$p"; done
for orm in drizzle mikroorm; do for v in converted repositories_only; do
  echo "== $orm: today -> $v"; diff "$work/${orm}_out_d.json" "$work/${orm}_$v.json" || true
done; done
cmp "$work/drizzle_converted.json" "$work/mikroorm_converted.json" && echo "both adapters answer the same"
node "$here/tsc.mjs" "$work/drizzle/converted"
for arg in "$@"; do case $arg in
  --defects) node "$here/defects.mjs" "$work/drizzle/converted" "$work/drizzle_converted.json" "$pg" 4300
             node "$here/defects.mjs" "$work/mikroorm/converted" "$work/mikroorm_converted.json" "$pg" 4350 ;;
  --cost) for orm in drizzle mikroorm; do echo "$orm"; node "$here/cost.mjs" "$work/$orm/out/d" "$work/$orm/converted" "$pg"; done ;;
esac; done
