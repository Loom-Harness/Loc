#!/usr/bin/env bash
# Runs the two spike models on the node behavioural tier (PGlite, in-process).
# Temporarily registers them as example cases in test/behavioral/corpus.json,
# then restores it.  The "no golden" wire line is expected (spike cases have none).
set -e
cd "$(dirname "$0")/.."
npx tsc -b
(cd test/behavioral && npm ci --silent)
cp test/behavioral/corpus.json /tmp/corpus.json.bak
trap 'cp /tmp/corpus.json.bak test/behavioral/corpus.json' EXIT
node -e '
const fs=require("fs");const p="test/behavioral/corpus.json";const d=JSON.parse(fs.readFileSync(p));
d.cases.push({name:"s20-probe",ddd:"spike/models/s20-tenancy-probe.ddd",api:true});
d.cases.push({name:"s20-proto",ddd:"spike/models/s20-builtin-proto.ddd",api:true});
fs.writeFileSync(p,JSON.stringify(d,null,2));'
cd test/behavioral && node run.mjs s20-probe s20-proto 2>&1 | grep -E "^\s+(✓|✗|expected|The test)|passed"
