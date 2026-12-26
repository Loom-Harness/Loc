// `vitest --shard=i/N` placement by measured file cost instead of path hash.
//
// The default sequencer sorts files by a hash of their path and cuts N equal
// COUNT slices, so a handful of 30–95 s corpus censuses (or a cluster of slow
// generator files) can land in one shard and set the whole job's wall-clock.
// This sequencer keeps the same contract — every file runs in exactly one
// shard, the assignment is a pure function of (file list, weight table, N) —
// but fills shards by longest-processing-time-first over `shard-weights.json`
// (seconds per file, measured), and runs each shard's slowest files first.  A file missing from the table costs the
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

/** What a file the table does not name is taken to cost. */
function medianWeight(weights: ShardWeights): number {
  const known = Object.values(weights).sort((a, b) => a - b);
  return known.length ? known[Math.floor(known.length / 2)]! : 1;
}

/** `items` by falling weight; equal weights keep their order. */
export function slowestFirst<T>(items: readonly T[], weight: (item: T) => number): T[] {
  return [...items].sort((a, b) => weight(b) - weight(a));
}

/** Pure LPT partition of `files` (repo-relative paths) into `count` shards; returns shard `index` (1-based). */
export function partitionByWeight(
  files: readonly string[],
  weights: ShardWeights,
  index: number,
  count: number,
): Set<string> {
  const fallback = medianWeight(weights);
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

  /** A shard starts its slowest files first.  A worker takes the next file when it
   *  is free, so a long file near the end of the list would run on alone.  Without
   *  this, a runner that has no timing cache orders the files by their size. */
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const ordered = await super.sort(files);
    if (!this.ctx.config.shard) return ordered;
    const weights = loadShardWeights();
    const unlisted = medianWeight(weights);
    const cost = (s: TestSpecification) =>
      weights[path.relative(this.ctx.config.root, s.moduleId).split(path.sep).join("/")] ??
      unlisted;
    // Projects keep the order the base class gave them.
    const projects = [...new Set(ordered.map((s) => s.project.name))];
    return projects.flatMap((p) =>
      slowestFirst(
        ordered.filter((s) => s.project.name === p),
        cost,
      ),
    );
  }
}
