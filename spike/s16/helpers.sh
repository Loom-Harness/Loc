B=localhost:4100/api
mk(){ curl -s -XPOST $B/accounts -H 'content-type: application/json' -d '{"name":"a","bal":0,"last":0}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).id'; }
bal(){ curl -s $B/accounts/$1 | node -pe 'JSON.parse(require("fs").readFileSync(0)).bal'; }
up(){ (cd $GEN && CRASH_AFTER=$1 npx tsx index.ts >> $S/run.log 2>&1 &); for i in $(seq 1 30); do curl -sf localhost:4100/health >/dev/null 2>&1 && return; sleep 0.5; done; }
