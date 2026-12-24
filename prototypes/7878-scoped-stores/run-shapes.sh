#!/usr/bin/env bash
# The tenant switch with its access record (the corpus fixture access-record.ddd) and
# shapes.ddd on both adapters: today against converted repositories and projection
# stores, then six planted defects.  Uses the node_modules run.sh installed.
#   ./run-shapes.sh <pg url without database> <work dir of run.sh>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../.." && pwd); pg=$1; work=$2
boot() { node "$here/boot-shapes.mjs" "$1" "$pg/shapes_$2" "$3"; }
for orm in drizzle mikroorm; do (
  dir="$work/registry-$orm"; rm -rf "$dir"; mkdir -p "$dir"; platform=node; port=4901
  if [ $orm = mikroorm ]; then platform='node { persistence: mikroorm }'; port=4903; fi
  sed "s/__PLATFORM__/$platform/" "$root/test/fixtures/corpus/access-record.ddd" > "$dir/a.ddd"
  cd "$dir"; for c in "migrate add init a.ddd" "generate system a.ddd -o out"; do node "$root/bin/cli.js" $c > cli.log 2>&1 || { cat cli.log; exit 1; }; done
  node "$here/convert.mjs" out/d converted --repositories-only; node "$here/convert-registry.mjs" converted
  for v in out/d converted; do ln -sfn "$(readlink -f "$work/$orm/out/d/node_modules")" $v/node_modules; done
  (cd converted && node_modules/.bin/tsc --noEmit --preserveSymlinks)
  node "$here/boot-registry.mjs" "$dir/out/d" "$pg/registry_${orm}_a" $port > today.json & a=$!
  node "$here/boot-registry.mjs" "$dir/converted" "$pg/registry_${orm}_b" $((port + 1)) > converted.json; wait $a
  cmp today.json converted.json && echo "registry, $orm: compiles, answers as today"
) & done; wait
port=4700; pids=()
for orm in drizzle mikroorm; do
  dir="$work/shapes-$orm"; rm -rf "$dir"; mkdir -p "$dir"
  if [ $orm = mikroorm ]; then
    sed 's/context Books has handlers, multitenancy {/context Books has handlers {/; s/event \(Opened\|Paid\) is tenantOwned/event \1/; s/platform: node$/platform: node { persistence: mikroorm }/' "$here/shapes.ddd" > "$dir/shapes.ddd"
  else cp "$here/shapes.ddd" "$dir/"; fi
  (cd "$dir"; for c in "migrate add init shapes.ddd" "generate system shapes.ddd -o out"; do node "$root/bin/cli.js" $c > cli.log 2>&1 || { cat cli.log; exit 1; }; done)
  node "$here/convert.mjs" "$dir/out/d" "$dir/converted" --repositories-only
  for v in out/d converted; do
    ln -sfn "$(readlink -f "$work/$orm/out/d/node_modules")" "$dir/$v/node_modules"; port=$((port + 1))
    boot "$dir/$v" "${orm}_${v//[^a-z]/_}" $port > "$dir/${v//[^a-z]/_}.json" & pids+=($!)
  done
  (cd "$dir/converted" && node_modules/.bin/tsc --noEmit --preserveSymlinks && echo "tsc: $orm compiles")
done
for p in "${pids[@]}"; do wait "$p"; done
for orm in drizzle mikroorm; do cmp "$work/shapes-$orm/out_d.json" "$work/shapes-$orm/converted.json" && echo "$orm: answers as today"; done
defect() { # name, adapter, file, perl edit
  local from="$work/shapes-$2/converted" dir="$work/shapes-defect-$5"; rm -rf "$dir"; cp -r "$from" "$dir"; perl -0pi -e "$4" "$dir/$3"
  if cmp -s "$from/$3" "$dir/$3"; then echo "NOT PLANTED  $1"; return; fi
  boot "$dir" "defect_$5" $((4800 + $5)) > "$dir.json"
  if cmp -s "$work/shapes-$2/converted.json" "$dir.json"; then echo "MISSED  $1"; else echo "caught  $1"; fi
}
defect "MikroORM filters get no caller" mikroorm host/entities.ts 's/for \(const filter of \[[^\n]*\n//' 1 &
defect "a stream read without its scope" drizzle books/read-scopes.ts 's/eq\(schema\.booksEvents\.tenantId, [^\n]*?\)\),?\n/undefined,\n/' 2 &
defect "a document list without its filter" drizzle shop/cart.repository.ts 's/x\.tenantId === currentUser\.operatingTenant/true/g' 3 & wait
defect "a SQL projection without its scope" drizzle host/query-projections.ts 's/\.where\(itemScope\(work\.caller\)\)//' 4 &
defect "a fold in the wrong tenant" drizzle host/projections.ts 's/tenantScope\(__tenant,/tenantScope("globex",/' 5 &
defect "a MikroORM projection on the bare handle" mikroorm host/query-projections.ts 's/scopedRows\(handle, work\.caller\)/sqlOf<EntityManager>(handle)/' 6 & wait
