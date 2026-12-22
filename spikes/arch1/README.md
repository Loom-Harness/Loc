# ARCH1 spike: sweeps behind the comment on #6842

Not for merge. Throwaway scripts, kept so the numbers can be repeated.

Setup: `npx tsc -b`, then install one generated node project's dependencies in `$SWEEP_WORK/deps/node` and one React/shadcn project's in `$SWEEP_WORK/deps/web` (for node, add `decimal.js amqplib @types/amqplib ioredis kafkajs`).

| Script | What it does |
|---|---|
| `sweep.mjs <shard> <n> node\|web` | value type x position: validate, generate, `tsc` with the generated project's own dependencies |
| `names.mjs <shard> <n>` | every local the node emitters write, used as a user's binding name in 11 positions |
| `who.mjs` | `currentUser` in each position that can read it |
| `mask.mjs` | every way a masked field can leave a route, checked in the route's own generated block (`genm.mjs` is `gen.mjs` pointed at the build under test) |
| `bdiff.mjs <shard> <n>` | byte diff of two builds over the corpus, examples and the sweep cells (`gen2.mjs` is `gen.mjs` pointed at the other build) |
| `sum.mjs node\|web` | groups the failures |
| `classes.py`, `last40.py` | the issue classification and the last 40 fixes |
