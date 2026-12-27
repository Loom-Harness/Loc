// The node behavioral leg's CI shard split (shard.mjs): every case runs on
// exactly one shard, and the soundness check run.mjs makes before each shard
// catches a split that drops or repeats a case.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkDealer, coverageProblems, parseShard, partition, shardOf } from "./shard.mjs";

const named = (...names: string[]) => names.map((name) => ({ name }));
const CASES = named(
  ...Array.from({ length: 286 }, (_, i) => `case-${String(i).padStart(3, "0")}`).reverse(),
);

describe("behavioral shard split", () => {
  it("parses i/N and refuses a shard outside the count", () => {
    expect(parseShard(undefined)).toEqual({ index: 0, count: 1 });
    expect(parseShard("3/4")).toEqual({ index: 3, count: 4 });
    expect(() => parseShard("4/4")).toThrow(/0 <= i < N/);
    expect(() => parseShard("1/0")).toThrow();
    expect(() => parseShard("1")).toThrow();
  });

  it.each([1, 2, 4, 6])("%i shards cover 286 cases exactly once", (count) => {
    const slices = partition(CASES, count);
    expect(slices).toHaveLength(count);
    expect(coverageProblems(CASES, slices)).toEqual([]);
    expect(slices.reduce((n, s) => n + s.length, 0)).toBe(286);
    // Round-robin: slice sizes differ by at most one.
    const sizes = slices.map((s) => s.length);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    // shardOf agrees with the slice each case landed in.
    const names = CASES.map((c) => c.name);
    slices.forEach((slice, i) => {
      for (const c of slice) expect(shardOf(c.name, names, count)).toBe(i);
    });
  });

  it("the coverage check names a dropped, a repeated and a foreign case", () => {
    const slices = partition(CASES, 4);
    const dropped = slices.map((s, i) => (i === 2 ? s.slice(1) : s));
    expect(coverageProblems(CASES, dropped)).toEqual([`${slices[2][0].name} runs on no shard`]);
    const repeated = slices.map((s, i) => (i === 3 ? [...s, slices[0][0]] : s));
    expect(coverageProblems(CASES, repeated)).toEqual([
      `${slices[0][0].name} runs on shard 0 and shard 3`,
    ]);
    const foreign = slices.map((s, i) => (i === 1 ? [...s, { name: "ghost" }] : s));
    expect(coverageProblems(CASES, foreign)).toEqual([
      "shard 1 runs ghost, which is not in the case list",
    ]);
  });

  it("refuses a repeated case name, and gives an unknown name to shard 0", () => {
    expect(() => partition(named("a", "b", "a"), 2)).toThrow(/a appears twice/);
    expect(shardOf("gone", ["a", "b", "c"], 3)).toBe(0);
  });

  it.each([1, 4, 6])("%i shards run every run-level check exactly once", (count) => {
    const checks = Array.from({ length: 38 }, (_, k) => k);
    const shares = Array.from({ length: count }, (_, index) => {
      const runs = checkDealer({ index, count });
      return checks.filter(() => runs());
    });
    expect(shares.flat().sort((a, b) => a - b)).toEqual(checks);
    const sizes = shares.map((s) => s.length);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
  });

  it("run.mjs asks about each run-level check once, at top level, on every shard", () => {
    const src = readFileSync("test/behavioral/run.mjs", "utf8");
    const names = [...src.matchAll(/^if \(runsCheck\("([\w-]+)"\)\) \{$/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(30);
    expect(new Set(names).size).toBe(names.length);
    // A question behind a condition would shift the later owners on some shards.
    expect(src.match(/runsCheck\(/g)).toHaveLength(names.length);
  });

  it("the workflow's matrix and run.mjs agree on the shard count", () => {
    const yml = readFileSync(".github/workflows/behavioral-e2e.yml", "utf8");
    const shards = /shard:\s*\[([\d,\s]+)\]/
      .exec(yml)?.[1]
      .split(",")
      .map((s) => Number(s.trim()));
    const spec = /LOOM_BH_SHARD:\s*\$\{\{\s*matrix\.shard\s*\}\}\/(\d+)/.exec(yml)?.[1];
    expect(shards, "behavioral-e2e.yml matrix.shard").toBeDefined();
    expect(shards).toEqual(Array.from({ length: Number(spec) }, (_, i) => i));
  });
});
