# Spike S21 — window 2 sweep inventory and dry run

Never merged. Base: `origin/main` @ `f51343a1` (2026-11-30). Report: issue #6251.

## Files

| File | What | RAN / READ |
|---|---|---|
| `inventory.mjs` | Regex site counts per bucket (examples, web, journey, corpus, other fixtures, other `.ddd`, inline `test/**/*.ts`, docs ```` ```ddd ```` blocks, `ddd new` templates) | RAN → `out/inventory.json` |
| `ast-inventory.mjs` | AST counts over every tracked `.ddd` (authored nodes only — macro-synthesised nodes skipped via `originOf`); links resolved against the lowered page routes; bare cross-context references; timer tick fields; same-kind storages | RAN → `out/ast-inventory.json` |
| `printer-roundtrip.mjs` | `printStructural` whole-file round trip (print → reparse → reprint) with comment loss | RAN → `out/printer-roundtrip.json` |
| `sweep.mjs` | The two sweeps whose new form parses today (`extern-infix`, `dir-layout`), span-splicing raw text in `.ddd`, inline TS and docs | RAN |
| `out/money-shapes.txt` | Field sets of the 78 user `valueobject Money` declarations | RAN |
| `out/pinned-spellings.txt` | Old spellings named in the diagnostic catalog, `src/` files and test assertions | RAN |
| `out/dry-run.md` | Byte-diff results of the two sweeps | RAN |

## Repro

```bash
git checkout spike/s21-window2-sweep && npm install && npx tsc -b
node spike/inventory.mjs      > spike/out/inventory.json
node spike/ast-inventory.mjs  > spike/out/ast-inventory.json        # ~5 min on 4 cores
node spike/printer-roundtrip.mjs > spike/out/printer-roundtrip.json

# dry run, one worktree per sweep (base = this commit minus spike/ is identical to f51343a1)
W=$(mktemp -d); git worktree add --detach $W/x HEAD; ln -s $PWD/node_modules $W/x/node_modules
node spike/sweep.mjs $W/x extern-infix     # or dir-layout
(cd $W/x && npx tsc -b)
node scripts/capture-corpus-snapshot.mjs   /tmp/corpus-before.json      # in the base checkout
(cd $W/x && node scripts/capture-corpus-snapshot.mjs /tmp/corpus-after.json)
node scripts/capture-corpus-snapshot.mjs --diff /tmp/corpus-before.json /tmp/corpus-after.json
# same with scripts/capture-frontend-snapshot.mjs for sweeps touching non-corpus .ddd
```

Corpus fixtures are templates over `__PLATFORM__`; the AST scripts substitute `node`.
