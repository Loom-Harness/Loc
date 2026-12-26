// `LOOM_COMPILE_SHARD=i/N` (0-based): this process compiles one of N slices, so a
// compile leg can run as N parallel CI jobs.  Unset, it compiles everything.

import { parseShard, partition } from "../../behavioral/shard.mjs";

const VARIABLE = "LOOM_COMPILE_SHARD";

export interface JobShard {
  readonly index: number;
  readonly count: number;
}

export const jobShard = (spec = process.env[VARIABLE]): JobShard => parseShard(spec, VARIABLE);

/** This job's share of `ids`: round-robin over the sorted ids, each in one slice. */
export function ownIds(ids: readonly string[], shard = jobShard()): string[] {
  return partition(
    ids.map((name) => ({ name })),
    shard.count,
  )[shard.index]!.map((c) => c.name);
}
