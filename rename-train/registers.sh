#!/bin/bash
# The registers the renames move.  registers.sh <base-ref>
set -uo pipefail; export NO_COLOR=1; cd "$(git rev-parse --show-toplevel)"; H=$(dirname "$(readlink -f "$0")")
node "$H/rekey.mjs" "$1"
node --input-type=module -e '
import fs from "node:fs"; import {hashFrozenSources} from "./scripts/frozen-emitters.mjs";
const p="test/system/frozen-emitters.ledger.json", cur=hashFrozenSources(); const l=JSON.parse(fs.readFileSync(p,"utf8"));
for(const e of l) for(const f of Object.keys(e.files)) if((cur[f]??null)!==e.files[f]) delete e.files[f];
fs.writeFileSync(p,JSON.stringify(l.filter(e=>Object.keys(e.files).length),null,2)+"\n")'
node scripts/frozen-emitters.mjs --declare flow-through "one word, tenant (#7204): the header, log fields, OpenAPI text and comments a frozen backend spells follow the shared names; nothing else in the emitted code changes"
sed -i '/^generator\/hono\/lifecycle-audit-route.test.ts$/d' test/system/with-plurals-ratchet.allowlist.txt
LOOM_UPDATE_ALLOWLIST=1 npx vitest run --maxWorkers=1 test/system/node-api-unit-import-census.test.ts >/dev/null 2>&1
git diff --stat -- test/system/node-api-unit-import-census.allowlist.txt | tail -1
