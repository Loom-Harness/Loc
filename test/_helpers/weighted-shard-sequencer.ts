// `vitest --shard=i/N` placement by measured file cost instead of path hash.
//
// The default sequencer sorts files by a hash of their path and cuts N equal
// COUNT slices, so a handful of 30–95 s corpus censuses (or a cluster of slow
// generator files) can land in one shard and set the whole job's wall-clock.
// This sequencer keeps the same contract — every file runs in exactly one
// shard, the assignment is a pure function of (file list, weight table, N) —
// but fills shards by longest-processing-time-first over `shard-weights.json`
// (seconds per file, measured).  A file missing from the table costs the
// table's median, so a new file is placed deterministically without a
// re-measure.  Refresh the table with `node scripts/measure-shard-weights.mjs`
// from a vitest JSON report.
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { TestSpecification } from "vitest/node";
import { BaseSequencer } from "vitest/node";

const here = path.dirname(fileURLToPath(import.meta.url));

export type ShardWeights = Record<string, number>;

export function loadShardWeights(): ShardWeights {
  return JSON.parse(readFileSync(path.join(here, "shard-weights.json"), "utf8"));
}

/** Pure LPT partition of `files` (repo-relative paths) into `count` shards; returns shard `index` (1-based). */
export function partitionByWeight(
  files: readonly string[],
  weights: ShardWeights,
  index: number,
  count: number,
): Set<string> {
  const known = Object.values(weights).sort((a, b) => a - b);
  const fallback = known.length ? known[Math.floor(known.length / 2)] : 1;
  const items = files
    .map((f) => ({ f, w: weights[f] ?? fallback }))
    .sort((a, b) => b.w - a.w || (a.f < b.f ? -1 : 1));
  const load = new Array<number>(count).fill(0);
  const mine = new Set<string>();
  for (const it of items) {
    let s = 0;
    for (let i = 1; i < count; i++) if (load[i] < load[s]) s = i;
    load[s] += it.w;
    if (s === index - 1) mine.add(it.f);
  }
  return mine;
}

export default class WeightedShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const root = this.ctx.config.root;
    const rel = (s: TestSpecification) => path.relative(root, s.moduleId).split(path.sep).join("/");
    const mine = partitionByWeight(files.map(rel), loadShardWeights(), index, count);
    return files.filter((s) => mine.has(rel(s)));
  }
}
