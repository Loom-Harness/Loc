#!/usr/bin/env bash
# Run the three node plants, then leave a clean node control up on :4100 and gate it.
G="$1"; HERE="$(cd "$(dirname "$0")" && pwd)"
for d in floor requires invariant; do "$HERE/plant-node.sh" "$G" "$d" 2>&1 | grep -E "####|FAIL|probes pass|Tests|PLANT|AssertionError"; done
fuser -k 4100/tcp >/dev/null 2>&1; sleep 1
cd "$G" && { env DATABASE_URL=postgres://postgres:pg@localhost:55432/nodectl PORT=4100 DEV_AUTH=1 SECURE_TRANSPORT=false TEST_RESET=1 TEST_RESET_TOKEN=s24tok nohup npx tsx index.ts > /tmp/claude-0/node.log 2>&1 < /dev/null & disown; }; cd - >/dev/null
for i in $(seq 1 40); do curl -sf localhost:4100/ready >/dev/null && break; sleep 1; done
echo "######## node clean"; BASE=http://localhost:4100 RESET_TOKEN=s24tok "$HERE/run-gate.sh" | grep -E "Tests|FAIL|probes pass"
