# The `dataSource` to `resource` rename (#8903)

Not to be merged. To repeat the rename on a newer `main`:

```bash
mkdir /tmp/rename && git archive origin/claude/resource-names-script scripts/rename-resource | tar -x -C /tmp/rename
cp -r /tmp/rename/scripts/rename-resource .rr   # inside the checkout: the scripts load its `typescript`
bash .rr/run.sh && rm -r .rr
npx tsc -b && node scripts/test-typecheck.mjs && npm run lint
```

- `0-grammar.mjs` renames in the grammar; `run.sh` regenerates the parser.
- `1-identifiers.mjs` renames identifiers and the string literals that name them.
- `2-files-and-comments.mjs` moves files, fixes the paths that name them and rewrites comments.
- `3-rest.mjs` holds the exact edits the first two cannot decide (two variables that end with one name, test titles, docs). It stops with the file and text when one of them is gone: adapt that line.

Proof: `scripts/capture-corpus-snapshot.mjs` and `scripts/capture-frontend-snapshot.mjs`, before and after. The text of a thrown error holds the checkout's path.
