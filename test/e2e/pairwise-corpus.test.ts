// The generation sweep runs as one test file per backend and persistence adapter
// (`test/pairwise/generation-leg.ts`).  A part of the matrix with no file would be
// swept by nobody and fail nowhere, so this check runs in the fast suite.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generationParts, partFile } from "../pairwise/generation-leg.js";
import { GENERATION_WAIVERS, waiverReaches } from "../pairwise/waivers.js";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "../pairwise");
const parts = generationParts();

describe("the generation sweep leaves no crossing out", () => {
  it("every backend and persistence adapter has its file, and no file is left over", () => {
    const files = readdirSync(DIR).filter((f) => f.startsWith("generation-sweep-"));
    expect(files.sort()).toEqual(parts.map(partFile).sort());
  });

  it("each file sweeps the part it is named after", () => {
    for (const p of parts) {
      const call = `describeGenerationSweep("${p.platform}", "${p.persistence}");`;
      expect(readFileSync(join(DIR, partFile(p)), "utf8"), partFile(p)).toContain(call);
    }
  });

  it("every waiver reaches a part, so some file judges whether it is stale", () => {
    const lost = GENERATION_WAIVERS.filter(
      (w) => !parts.some((p) => waiverReaches(w, p.platform, p.persistence)),
    );
    expect(lost.map((w) => w.reason)).toEqual([]);
  });
});
