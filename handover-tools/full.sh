#!/bin/bash
# full.sh <worktree> <tag>: the whole suite in 8 shards, one at a time
cd $1; for i in 1 2 3 4 5 6 7 8; do npx vitest run --shard=$i/8 --maxWorkers=3 --reporter=json --outputFile.json=${OUT:-/tmp}/$2-$i.json > ${OUT:-/tmp}/$2-$i.log 2>&1; echo "shard $i exit $? $(date +%T)"; done
node $(dirname "$0")/sum.mjs ${OUT:-/tmp}/$2-{1..8}.json | cut -c1-330
