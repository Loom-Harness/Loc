#!/bin/bash
# The whole rename, from the repository root of a clean tree that does not have it yet.
set -e
d=$(dirname "$0")
node $d/0-grammar.mjs; npm run -s langium:generate | tail -1
node $d/1-identifiers.mjs > /dev/null; node $d/2-files-and-comments.mjs > /dev/null; node $d/3-rest.mjs
npx biome check --write $(git diff HEAD --name-only --diff-filter=AMR | grep -E '\.(ts|tsx|mjs|mts)$' | grep -v generated/) | tail -4
node scripts/frozen-emitters.mjs --declare byte-identical "the compiler's own dataSource names say resource (#8903); emitted text unchanged" | tail -1
