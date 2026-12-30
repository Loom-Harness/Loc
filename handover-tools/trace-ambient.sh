#!/bin/bash
# trace-ambient.sh <case>...: who reads the stranger the ambient-caller run puts in the frame.
# Run from the repo root after `npx tsc -b`. The runner is edited and put back.
set -u; OUT=${OUT:-/tmp/ambient-reads}; F=test/behavioral/ambient-caller.mjs
rm -rf "$OUT"; mkdir -p "$OUT"; cp $F "$OUT.orig"; trap 'cp "$OUT.orig" $F' EXIT
OUT=$OUT python3 - <<'P'
import os
p='test/behavioral/ambient-caller.mjs'; s=open(p).read(); o=os.environ['OUT']
a="frame.currentUser = { ...frame.currentUser, ...${JSON.stringify(STRANGER)} };"; assert a in s
s=s.replace(a,"frame.currentUser = new Proxy({ ...frame.currentUser, ...${JSON.stringify(STRANGER)} }, { get(t, k, r) { if (typeof k === 'string') appendStranger('"+o+"/${dir.split('/').slice(-2).join('__')}.txt', k + ' ' + (new Error().stack ?? '').split('\\\\n').slice(2, 7).map((l) => l.trim().replace(/^at /, '')).join(' < ') + '\\\\n'); return Reflect.get(t, k, r); } }) as any;")
b='from "../obs/als";\\n'; assert b in s
s=s.replace(b,b+'import { appendFileSync as appendStranger } from "node:fs";\\n'); open(p,'w').write(s)
P
(cd test/behavioral && node run-ambient-caller.mjs "$@") | tail -4
for f in "$OUT"/*; do echo "== $(basename "$f")"; grep -v " holdWork" "$f" | sed -E 's/\([^)]*\)//g; s/file:[^ ]*//g' |
  cut -d' ' -f2- | sort | uniq -c | sort -rn | head -20; done
