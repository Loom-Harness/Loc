#!/bin/bash
# cap.sh <root> <name> [OF] : full with OF=4, a sample with a larger one
S=/tmp/claude-0/s/198317749339/scratchpad; OF=${3:-4}
python3 -I $S/mk.py $1 $S/cap-$2.mjs
mkdir -p $S/$2; rm -f $S/snap-$2-*.json
for i in 0 1 2 3; do node --max-old-space-size=3000 $S/cap-$2.mjs $S/$2 $i $OF > $S/cap-$2-$i.log 2>&1 & done; wait
grep -h -v "^cells" $S/cap-$2-*.log | head -20
find $1 -name ".snap-*" -not -path "*/node_modules/*" -delete
