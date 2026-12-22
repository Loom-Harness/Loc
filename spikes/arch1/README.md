# ARCH1 spike: typed exits

Not for merge. `typed.mjs` rewrites a generated node project so the serializers, the dispatch functions and the 2xx `json(...)` exits are typed; the other scripts type-check the result. The scripts need `gen.mjs` and `check.mjs` from branch `claude/arch1-spike` (`spikes/arch1`) beside them, `tcorp2.mjs` runs the node corpus, `tmask.mjs` the masked-value exits, `tretro.mjs` the emitters from before #7828.
