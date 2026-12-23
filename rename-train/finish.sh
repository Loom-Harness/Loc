#!/bin/bash
# After replay.sh and any conflict resolution: regenerate, format, re-mint, check.
set -uo pipefail; export NO_COLOR=1; cd "$(git rev-parse --show-toplevel)"; L=${LOGS:-$(mktemp -d)}
npx langium generate >"$L/langium.log" 2>&1 || { tail -5 "$L/langium.log"; exit 1; }
npx tsc -b || exit 1
npx biome check --write . 2>&1 | grep -E "Fixed|errors" ; npx tsc -b || exit 1
LOOM_FROZEN_OUTPUT_UPDATE=1 npx vitest run test/system/frozen-output-lock >"$L/lock.log" 2>&1; tail -4 "$L/lock.log"
LOOM_NOT_PROBED_UPDATE=1 npx vitest run test/conformance/probe-census.test.ts >"$L/probe.log" 2>&1; tail -4 "$L/probe.log"
git diff --stat -- test/system/frozen-output test/conformance | tail -20
node scripts/test-typecheck.mjs | grep -E "TS[0-9]+|FAILED|OK"
npx biome ci . 2>&1 | grep -E "^Found|Checked"
