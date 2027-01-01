#!/bin/bash
# run.sh <name> <workers> <listfile> : vitest with a JSON report, then a summary
S=/tmp/claude-0/s/218241973012/scratchpad; cd ${TREE:-/home/user/Loc}
NODE_OPTIONS=--max-old-space-size=4096 npx vitest run --maxWorkers=$2 --reporter=json --outputFile.json=$S/$1.json $(cat $3) > $S/$1.log 2>&1
python3 - $S/$1.json $3 <<'P'
import json,sys
j=json.load(open(sys.argv[1])); want=set(open(sys.argv[2]).read().split())
got={};bad=[]
for f in j['testResults']:
    n=f['name'].split('/Loc/')[-1] if 0 and '/Loc/' in f['name'] else f['name']
    n=n[n.index('test/'):]; st=[a['status'] for a in f['assertionResults']]
    got[n]=st
    if f['status']!='passed' or 'failed' in st or not st or ('pending' in st and 'passed' not in st): bad.append((n,f['status'],st.count('failed'),[a['fullName'][:140] for a in f['assertionResults'] if a['status']=='failed'][:5],(f.get('message') or '')[:200]))
print('files',len(got),'of',len(want),'missing',sorted(want-set(got)))
for b in bad: print('BAD',b)
P
