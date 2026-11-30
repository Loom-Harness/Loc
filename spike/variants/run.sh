#!/usr/bin/env bash
# usage: run.sh <name> <marker> <text>  — splices text at //MARKER in base.ddd and parses
cd "$(dirname "$0")"
python3 - "$1" "$2" "$3" <<'PY'
import sys; n,m,t=sys.argv[1:]
s=open('base.ddd').read().replace('//'+m, t); open(f'v-{n}.ddd','w').write(s)
PY
echo "### $1: $3"
node ../../bin/cli.js parse "v-$1.ddd" 2>&1 | grep -v "auth-dev-login-only" | sed 's#.*/spike/variants/##' | cut -c1-300 | tail -6
