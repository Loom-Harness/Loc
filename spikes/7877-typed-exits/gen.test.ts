import { it } from "vitest";
import { gen } from "./gen-lib.ts";

// One shard per run: SPIKE_OUT=<dir> SPIKE_SHARD=<0..3>
it("generates the node corpus", async () => {
  await gen(process.env.SPIKE_OUT!, Number(process.env.SPIKE_SHARD ?? 0), 4);
}, 600_000);
