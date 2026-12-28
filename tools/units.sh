#!/bin/bash
# units.sh <root> <tag> <of> [streams]: the unit suite as <of> shards, <streams> at a time, one worker each
S=/tmp/claude-0/s/826290172128/scratchpad; cd $1; rm -f $S/u-$2-*; date +%T > $S/u-$2.txt
export S T=$2 OF=$3 NODE_OPTIONS=--max-semi-space-size=64
one(){ i=$1; npx vitest run --shard=$i/$OF --maxWorkers=1 --reporter=json --outputFile=$S/u-$T-$i.json > $S/u-$T-$i.log 2>&1
python3 -I - $S/u-$T-$i.json $i >> $S/u-$T.txt 2>&1 <<'PY'
import json,sys,time
d=json.load(open(sys.argv[1])); o='shard %s total %d failed %d %s'%(sys.argv[2],d['numTotalTests'],d['numFailedTests'],time.strftime('%T'))
for f in d['testResults']:
  if f['status']!='passed': o+='\n   '+f['name'].split('/test/')[-1]+' '+str([a['fullName'][-100:] for a in f['assertionResults'] if a['status']=='failed'][:4])+(f.get('message') or '')[:150]
print(o)
PY
}
export -f one; seq 1 $OF | xargs -P ${4:-3} -I{} bash -c 'one {}'; echo done $(date +%T) >> $S/u-$T.txt
