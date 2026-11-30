#!/usr/bin/env bash
# Kill-and-restart scenarios A–E + the planted leak.  See README.md for setup.
# Needs: DATABASE_URL, GEN (the generated d/ dir with runs.ts + edited workflows.ts), S (a log dir).
set -u; export PORT=4100; . "$(dirname "$0")/helpers.sh"; : > $S/run.log
H='content-type: application/json'
echo "== A: background (on) run, SIGKILL after 'second', restart -> forward, want 106"
up second; ID=$(mk); curl -si -XPOST $B/workflows/transfer-bg -H "$H" -d "{\"acct\":\"$ID\",\"n\":5,\"fee\":1}" | grep -iE "^HTTP|^location"; sleep 1.5
psql -qAt $DATABASE_URL -c "select bal from ledger.accounts where id='$ID'" | sed 's/^/bal after crash=/'
up ""; sleep 3.5; echo bal after restart=$(bal $ID)
RID=$(psql -qAt $DATABASE_URL -c "select id from ledger._workflow_run where saved->>'acct'='$ID'"); curl -s $B/workflows/transfer/instances/$RID; echo; pkill -f "tsx index.ts"; sleep 1
echo "== B: create in request, SIGKILL after 'second', restart -> backward (row 406), want 0"
up second; ID=$(mk); curl -s -o /dev/null -w "http=%{http_code}\n" -XPOST $B/workflows/transfer -H "$H" -d "{\"acct\":\"$ID\",\"n\":5,\"fee\":1}"; sleep 0.5
up ""; sleep 3.5; echo bal after restart=$(bal $ID)
echo "== C: create, step third fails -> 422 with step member, want 0"
ID=$(mk); curl -si -XPOST $B/workflows/transfer -H "$H" -d "{\"acct\":\"$ID\",\"n\":5,\"fee\":-1}" | grep -E "^HTTP|step"; echo bal=$(bal $ID); pkill -f "tsx index.ts"; sleep 1
echo "== D: background run, third fails, SIGKILL after undo of 'second', restart, want 0"
up undo:second; ID=$(mk); curl -s -o /dev/null -XPOST $B/workflows/transfer-bg -H "$H" -d "{\"acct\":\"$ID\",\"n\":5,\"fee\":-1}"; sleep 1.5
up ""; sleep 3.5; echo bal after restart=$(bal $ID)
echo "== E: redelivered start message (known flaw: second answers 500)"
M=$(cat /proc/sys/kernel/random/uuid); for i in 1 2; do curl -s -o /dev/null -w "http=%{http_code} " -XPOST $B/workflows/transfer-bg -H "$H" -d "{\"acct\":\"$ID\",\"n\":1,\"fee\":1,\"messageId\":\"$M\"}"; done; echo; pkill -f "tsx index.ts"; sleep 1
echo "== LEAK: replay from ordinal 0 on restart (fixture must go red: want 106)"
cp $GEN/http/runs.ts $S/runs.good.ts
sed -i 's/for (let k = run.position + 1; k < TRANSFER.length; k++)/for (let k = (process.env.LEAK ? 0 : run.position + 1); k < TRANSFER.length; k++)/; s/await advance(tx, id, k - 1, k, "forward"/await advance(tx, id, process.env.LEAK ? run.position : k - 1, k, "forward"/' $GEN/http/runs.ts
up second; ID=$(mk); curl -s -o /dev/null -XPOST $B/workflows/transfer-bg -H "$H" -d "{\"acct\":\"$ID\",\"n\":5,\"fee\":1}"; sleep 1.5
(cd $GEN && LEAK=1 npx tsx index.ts >> $S/run.log 2>&1 &); sleep 5; echo "LEAK bal=$(bal $ID)"; pkill -f "tsx index.ts"; cp $S/runs.good.ts $GEN/http/runs.ts
grep SPIKE $S/run.log
