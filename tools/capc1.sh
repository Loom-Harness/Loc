#!/bin/bash
# capc.sh <root> <name>: every web model on a user's own pack (scratchpad/acme)
S=/tmp/claude-0/s/826290172128/scratchpad
python3 -I $S/mk.py $1 $S/cap-$2.mjs
python3 -I - $S/cap-$2.mjs <<'PY'
import sys,re
p=sys.argv[1]; s=open(p).read()
i=s.index('  const cells = ['); j=s.index('  ];',i)+4
s=s[:i]+'''  const cells = tracked
      .filter((file) => WEB_FRONTEND.test(fs.readFileSync(path.join(repoRoot, file), "utf8")))
      .map((file) => ({ key: file, file, pack: "/tmp/claude-0/s/826290172128/scratchpad/acme" }));'''+s[j:]
s=s.replace('`.snap-${c.pack.replace("@", "-")}-','`.snap-acme-')
open(p,'w').write(s)
PY
mkdir -p $S/$2; rm -f $S/snap-$2-*.json
for i in 0 1 2 3; do node --max-old-space-size=3000 $S/cap-$2.mjs $S/$2 $i 4 > $S/cap-$2-$i.log 2>&1 ; done
grep -h -v "^cells" $S/cap-$2-*.log | head -20
find $1 -name ".snap-*" -not -path "*/node_modules/*" -delete
