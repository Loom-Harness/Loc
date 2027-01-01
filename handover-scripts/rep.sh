#!/bin/bash
# rep.sh <tree> <db> <port> <n>: the two fixtures n times, counts order differences
S=/tmp/claude-0/s/400924061999/scratchpad; cd $1/test/behavioral
for i in $(seq 1 $4); do LOOM_BH_MIKRO_LANES=1 LOOM_BH_MIKRO_PORT=$3 DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/$2 node run-mikroorm.mjs optional-default tenant-with > $S/rep-$2-$i.log 2>&1; echo "$2 #$i exit $? $(grep -a '✗ wire' $S/rep-$2-$i.log | grep -ao 'golden/[a-z-]*' | tr '\n' ' ')"; done
