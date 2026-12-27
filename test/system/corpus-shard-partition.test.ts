// Gate: the sharded jobs of test.yml, `test (shard i/N)` and `test (corpus
// censuses i/N)`, run every test file in exactly one shard. Sharding is `vitest --shard` (a deterministic path-hash
// slice of the `corpus` project's files), so a file can only be dropped by
// the workflow disagreeing with the config — a shard missing from the matrix,
// a denominator that differs from the matrix size, or a project that stops
// being sharded. This test pins the workflow and replays vitest's own sharding
// against the project's real file list.
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createVitest } from "vitest/node";
import { loadShardWeights } from "../_helpers/weighted-shard-sequencer.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workflow = readFileSync(path.join(root, ".github/workflows/test.yml"), "utf8");

/** One job's body, up to the next top-level job. */
function jobBody(id: string): string {
  const m = new RegExp(`\\n {2}${id}:\\n([\\s\\S]*?)\\n {2}[a-z-]+:\\n`).exec(workflow);
  if (!m) throw new Error(`test.yml has no \`${id}\` job`);
  return m[1]!;
}

async function shardFiles(
  projects: readonly string[],
  spec: string | undefined,
): Promise<string[]> {
  const v = await createVitest("test", {
    watch: false,
    project: [...projects],
    reporters: [],
    ...(spec ? { shard: spec } : {}),
  });
  try {
    const specs = await v.globTestSpecifications();
    if (!spec) return specs.map((s) => path.relative(root, s.moduleId)).sort();
    const sequencer = new v.config.sequence.sequencer(v);
    const kept = await sequencer.sort(await sequencer.shard(specs));
    return kept.map((s) => path.relative(root, s.moduleId));
  } finally {
    await v.close();
  }
}

const JOBS = [
  { id: "test", projects: ["unit", "mocked"], check: "shard " },
  { id: "corpus", projects: ["corpus"], check: "corpus censuses " },
];

describe.each(JOBS)("test.yml `$id` runs every file in exactly one shard", (row) => {
  const job = jobBody(row.id);
  const matrix = /shard:\s*\[([^\]]*)\]/
    .exec(job)?.[1]
    ?.split(",")
    .map((s) => Number(s.trim()));
  const denominators = [...job.matchAll(/--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/g)].map((m) =>
    Number(m[1]),
  );
  const flags = row.projects.map((p) => `--project ${p} `).join("");

  it("workflow: matrix 1..N, `--project … --shard=<i>/N`, name carries i/N", () => {
    expect(matrix?.length).toBeGreaterThan(1);
    const n = matrix!.length;
    expect(matrix).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    expect(denominators, "the test step must pass --shard once").toEqual([n]);
    expect(job).toContain(`${flags}--shard=`);
    expect(job).toContain(`name: test (${row.check}\${{ matrix.shard }}/${n})`);
  });

  it("every file lands in exactly one shard", { timeout: 120_000 }, async () => {
    const n = matrix!.length;
    const all = await shardFiles(row.projects, undefined);
    expect(all.length).toBeGreaterThan(0);
    const per = [];
    for (let i = 1; i <= n; i++) per.push(await shardFiles(row.projects, `${i}/${n}`));
    expect(per.flat().sort(), "union of shards must equal the project, no duplicates").toEqual(all);
  });
});

it("a shard starts its slowest files first", { timeout: 60_000 }, async () => {
  const weights = loadShardWeights();
  const order = (await shardFiles(["unit"], "1/8")).map((f) => weights[f]).filter((w) => w);
  expect(order.length).toBeGreaterThan(100);
  expect(order).toEqual([...order].sort((a, b) => b! - a!));
});
