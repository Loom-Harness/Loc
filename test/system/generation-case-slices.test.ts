// The whole-corpus generation censuses run as N slice files each.  This pins
// that every census has the full 1..N, each file defining its own slice, and
// that the slices together are the corpus, so no case can silently lose its run.
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generationCases, GENERATION_SLICES as N, sliceOf } from "../_helpers/generation-cases.js";

const dir = path.dirname(fileURLToPath(import.meta.url));

const CENSUSES = [
  { base: "emission-sink-corpus", define: "defineEmissionSinkCorpus" },
  { base: "generated-name-uniqueness", define: "defineGeneratedNameUniqueness" },
];

describe.each(CENSUSES)("$base", ({ base, define }) => {
  it("slice files are exactly 1..N and each defines its own slice", () => {
    const files = readdirSync(dir)
      .filter((f) => f.startsWith(`${base}-`) && f.endsWith(".test.ts"))
      .sort();
    expect(files).toEqual(Array.from({ length: N }, (_, i) => `${base}-${i + 1}of${N}.test.ts`));
    files.forEach((f, i) => {
      expect(readFileSync(path.join(dir, f), "utf8")).toContain(`\n${define}(${i + 1}, ${N});`);
    });
  });
});

it("every case is in exactly one slice", () => {
  const labels = generationCases().map((c) => c.label);
  // The censuses' floors are shares of their slice, so the population needs its own.
  expect(labels.length, "the tracked corpus shrank").toBeGreaterThan(2_500);
  expect(new Set(labels).size).toBe(labels.length);
  const sliced = Array.from({ length: N }, (_, i) => sliceOf(labels, i + 1, N)).flat();
  expect(sliced.sort()).toEqual([...labels].sort());
});
