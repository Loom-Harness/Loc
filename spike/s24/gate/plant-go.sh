#!/usr/bin/env bash
# Plant one defect into a copy of the foreign Go server, boot it on :4203, run the gate.
#   plant-go.sh <server dir> <name> '<sed script>'
set -u
SRC="$1"; NAME="$2"; SED="$3"; HERE="$(cd "$(dirname "$0")" && pwd)"
W=$(mktemp -d); cp -r "$SRC"/. "$W"; sed -i "$SED" "$W/main.go"
cmp -s "$SRC/main.go" "$W/main.go" && { echo "PLANT DID NOT APPLY: $NAME"; exit 3; }
( cd "$W" && PATH=$PATH:/usr/local/go/bin GOTOOLCHAIN=local go build -o "$W/plant-bin" . ) || exit 4
PGPASSWORD=pg psql -q -h localhost -p 55432 -U postgres -c 'DROP DATABASE IF EXISTS plant' -c 'CREATE DATABASE plant' >/dev/null
( cd / && PORT=4203 DATABASE_URL=postgres://postgres:pg@localhost:55432/plant DEV_AUTH=1 TEST_RESET=1 TEST_RESET_TOKEN=s24tok setsid "$W/plant-bin" >"$W/log" 2>&1 & )
for i in $(seq 1 30); do curl -s -o /dev/null -w '%{http_code}' localhost:4203/ready | grep -q 200 && break; sleep 1; done
echo "######## go(run1) + planted: $NAME"
BASE=http://localhost:4203 RESET_TOKEN=s24tok "$HERE/run-gate.sh"
pkill -f "$W/plant-bin"; sleep 1; rm -rf "$W"
