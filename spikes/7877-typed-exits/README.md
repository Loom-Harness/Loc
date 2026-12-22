# Step 0 of #7877: typed exits

The emitters on this branch type the serializer, the dispatch returns and the exits; this folder counts what `tsc` then says over the node corpus. Results: the report on #7877.

```bash
export OUT=/tmp/typed-exits
for s in 0 1 2 3; do SPIKE_OUT=$OUT/gen SPIKE_SHARD=$s npx vitest run --config spikes/7877-typed-exits/vitest.config.ts & done; wait
node spikes/7877-typed-exits/install.mjs $OUT/gen $OUT/deps          # one npm install per dependency set
for s in 0 1 2 3; do node spikes/7877-typed-exits/check.mjs $OUT/gen $OUT/deps $s 4 $OUT/$s.jsonl & done; wait
cat $OUT/[0-3].jsonl > $OUT/errors.jsonl
node spikes/7877-typed-exits/group.mjs $OUT/errors.jsonl $OUT/gen
```

Each exit carries `//@<site>`, its place in the emitters. `ONLY=<id>,<id>` narrows the check.
