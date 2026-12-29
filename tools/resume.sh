#!/bin/bash
# resume.sh <root> <tag> <of> <streams>: the shards <tag> has no result for
S=/tmp/claude-0/s/826290172128/scratchpad; cd $1
sed -n '/^export S T/,/^export -f one/p' $S/units.sh | sed "s/T=\$2 OF=\$3/T=$2 OF=$3/; s/; seq.*//" > $S/one-$2.sh; . $S/one-$2.sh
touch $S/u-$2.txt
for i in $(seq 1 $3); do grep -q "^shard $i " $S/u-$2.txt || echo $i; done | xargs -P $4 -I{} bash -c 'one {}'
echo done $(date +%T) >> $S/u-$2.txt
