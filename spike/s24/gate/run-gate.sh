#!/usr/bin/env bash
# S24 spike gate: the model's e2e suite + the hand-derived probes against BASE.
#   BASE=http://localhost:4100 RESET_TOKEN=s24tok E2E_DIR=<bundle>/e2e spike/s24/gate/run-gate.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
E2E_DIR="${E2E_DIR:-$HERE/../bundle/e2e}"
echo "== tier a: model e2e ($E2E_DIR)"
( cd "$E2E_DIR" && E2E_D_BASE="$BASE" TEST_RESET_TOKEN="$RESET_TOKEN" E2E_RESET=per-test \
  E2E_DEV_CLAIMS='{"id":"11111111-1111-4111-8111-111111111111","tenantId":"acme","role":"agent"}' \
  npx vitest run --reporter=dot 2>&1 | grep -E "Tests |AssertionError|Error:|→ [0-9]{3}|expected" | head -8 )
echo "== tier b: tenant/authz/rule probes"
BASE="$BASE" RESET_TOKEN="$RESET_TOKEN" node "$HERE/probes.mjs" "$@" | grep -v '^PASS'
