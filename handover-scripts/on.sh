S=/tmp/claude-0/s/218241973012/scratchpad; cd /home/user/Loc
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:56789/postgres
step(){ n=$1; shift; echo "$n start $(date +%T)"; "$@" > $S/l-$n.log 2>&1; echo "$n exit $? $(date +%T)"; }
step on-sweep env LOOM_SWEEP_ROW_SECURITY=on npm run -s test:leaks
step on-sweep-mikro env LOOM_SWEEP_ROW_SECURITY=on npm run -s test:leaks-mikroorm
step on-conform env LOOM_CONFORM_ROW_SECURITY=on npm run -s test:conform-corpus
step on-gate env LOOM_CONFORMANCE_ROW_SECURITY=on LOOM_CONFORMANCE_DATABASE_URL=$DATABASE_URL npm run -s test:conformance-gate
cd test/behavioral
step on-bh-mikro env LOOM_BH_ROW_SECURITY=on node run-mikroorm.mjs
step on-bh-drizzle env LOOM_BH_ROW_SECURITY=on LOOM_BH_PERSISTENCE=drizzle node run-mikroorm.mjs
