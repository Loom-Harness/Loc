// `LOOM_COMPILE_SHARD` splits the node compile legs over CI jobs.  Each project and
// each sweep cell must be compiled by exactly one job, and no job may be empty.
import { describe, expect, it } from "vitest";
import { ownIds } from "../e2e/support/job-shard.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";
import { caseId } from "../pairwise/axes.js";
import { pairwiseCover } from "../pairwise/cases.js";
import {
  contextCells,
  nodeTypeCells,
  pageCells,
  principalCells,
  reactTypeCells,
  returnCells,
  storageCells,
} from "../sweeps/axes.js";
import { corpusIds } from "../sweeps/corpus.js";
import { sweptHere } from "../sweeps/sweep-leg.js";

const SWEEP_FILES = [1, 2, 3, 4];
const jobs = (count: number) => Array.from({ length: count }, (_, index) => ({ index, count }));

const PROJECTS = {
  corpus: CORPUS.filter((f) => f.backends.includes("node")).map((f) => f.id),
  pairwise: pairwiseCover("node").map(caseId),
};

const CELLS = {
  react: [...reactTypeCells(), ...pageCells()].map((c) => c.id),
  corpus: corpusIds(),
  node: [
    ...nodeTypeCells(),
    ...storageCells(),
    ...returnCells(),
    ...principalCells(),
    ...contextCells(),
  ].map((c) => c.id),
};

describe("compile jobs share out the work exactly once", () => {
  for (const count of [1, 2, 3]) {
    it.each(Object.entries(PROJECTS))(`%s projects over ${count} job(s)`, (_name, ids) => {
      const slices = jobs(count).map((job) => ownIds(ids, job));
      expect(slices.flat().sort()).toEqual([...ids].sort());
      expect(Math.min(...slices.map((s) => s.length))).toBeGreaterThan(0);
    });

    it.each(Object.entries(CELLS))(`%s cells over ${count} job(s)`, (_name, ids) => {
      const slices = jobs(count).map((job) =>
        SWEEP_FILES.map((file) => ids.filter((id) => sweptHere(id, file, SWEEP_FILES.length, job))),
      );
      expect(slices.flat(2).sort()).toEqual([...ids].sort());
      expect(Math.min(...slices.flat().map((s) => s.length))).toBeGreaterThan(0);
    });
  }

  it("refuses a shard outside the count, naming the variable", () => {
    process.env.LOOM_COMPILE_SHARD = "2/2";
    try {
      expect(() => ownIds(["a"])).toThrow(/LOOM_COMPILE_SHARD must be "i\/N"/);
    } finally {
      delete process.env.LOOM_COMPILE_SHARD;
    }
  });
});
