// The corpus-mutation gate runs as N slice files; each feature lands in exactly
// one by construction (manifest index mod N).  This pins that the file set is
// the full 1..N, each calling `defineCorpusMutation(i, N)`, so a slice cannot
// be deleted or mis-numbered without a feature silently losing its mutation run.
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { CORPUS } from "../fixtures/corpus/manifest.js";
import { CORPUS_MUTATION_SLICES as N } from "./corpus-mutation-gate.js";

const dir = path.dirname(fileURLToPath(import.meta.url));

it("slice files are exactly 1..N and each defines its own slice", () => {
  const files = readdirSync(dir)
    .filter((f) => /^corpus-mutation-\d+of\d+\.test\.ts$/.test(f))
    .sort();
  expect(files).toEqual(
    Array.from({ length: N }, (_, i) => `corpus-mutation-${i + 1}of${N}.test.ts`),
  );
  files.forEach((f, i) => {
    expect(readFileSync(path.join(dir, f), "utf8")).toContain(
      `defineCorpusMutation(${i + 1}, ${N});`,
    );
  });
  for (let i = 0; i < N; i++) expect(CORPUS.some((_, j) => j % N === i)).toBe(true);
});
