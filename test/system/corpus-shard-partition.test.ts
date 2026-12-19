// Gate: the sharded `test (corpus censuses i/N)` job runs every census file in
// exactly one shard. Sharding is `vitest --shard` (a deterministic path-hash
// slice of the `corpus` project's files), so a census can only be dropped by
// the workflow disagreeing with the config — a shard missing from the matrix,
// a denominator that differs from the matrix size, or a project that stops
// being sharded. This test pins the workflow and replays vitest's own sharding
// against the project's real file list.
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createVitest } from "vitest/node";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workflow = readFileSync(path.join(root, ".github/workflows/test.yml"), "utf8");

/** The `corpus:` job body, up to the next top-level job. */
function corpusJob(): string {
  const m = /\n {2}corpus:\n([\s\S]*?)\n {2}[a-z-]+:\n/.exec(workflow);
  if (!m) throw new Error("test.yml has no `corpus` job");
  return m[1];
}

async function shardFiles(spec: string | undefined): Promise<string[]> {
  const v = await createVitest("test", {
    watch: false,
    project: ["corpus"],
    reporters: [],
    ...(spec ? { shard: spec } : {}),
  });
  try {
    const specs = await v.globTestSpecifications();
    const Sequencer = v.config.sequence.sequencer;
    const kept = spec ? await new Sequencer(v).shard(specs) : specs;
    return kept.map((s) => path.relative(root, s.moduleId)).sort();
  } finally {
    await v.close();
  }
}

describe("corpus censuses are sharded exactly once each", () => {
  const job = corpusJob();
  const matrix = /shard:\s*\[([^\]]*)\]/
    .exec(job)?.[1]
    ?.split(",")
    .map((s) => Number(s.trim()));
  const denominators = [...job.matchAll(/--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/g)].map((m) =>
    Number(m[1]),
  );
  const nameDenominator = /name: test \(corpus censuses \$\{\{ matrix\.shard \}\}\/(\d+)\)/.exec(
    job,
  )?.[1];

  it("workflow: matrix 1..N, `--project corpus --shard=<i>/N`, name carries i/N", () => {
    expect(matrix?.length).toBeGreaterThan(1);
    const n = matrix!.length;
    expect(matrix).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    expect(denominators, "the corpus test step must pass --shard once").toEqual([n]);
    expect(job).toMatch(/--project corpus --shard=/);
    expect(Number(nameDenominator)).toBe(n);
  });

  it("every corpus file lands in exactly one shard", { timeout: 120_000 }, async () => {
    const n = matrix!.length;
    const all = await shardFiles(undefined);
    expect(all.length).toBeGreaterThan(0);
    const per = [];
    for (let i = 1; i <= n; i++) per.push(await shardFiles(`${i}/${n}`));
    expect(per.flat().sort(), "union of shards must equal the project, no duplicates").toEqual(all);
  });
});
