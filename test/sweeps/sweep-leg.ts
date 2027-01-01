// The compile sweeps as a gate: one shard of every sweep.
//
// A cell that validates clean must compile.  The exceptions are
// `known-failures.ts`, and that list only shrinks: a cell that fails and is not
// on it fails the gate, and so does a cell on it that no longer fails the way
// its group says.
//
// What the sweeps cannot see: generated node code casts at its seams
// (`as unknown as …`, `unknown` results), and `tsc` does not look behind a cast.
// A cell that compiles is therefore not proof that the value is right, and the
// sweeps undercount until the casts go.

import { afterAll, describe, expect, it } from "vitest";
import { type JobShard, jobShard } from "../e2e/support/job-shard.js";
import {
  type Cell,
  contextCells,
  filledCells,
  lambdaCells,
  nodeTypeCells,
  pageCells,
  portCells,
  principalCells,
  reactTypeCells,
  returnCells,
  storageCells,
} from "./axes.js";
import { corpusIds, sweepCorpus } from "./corpus.js";
import {
  disposeChecker,
  type Outcome,
  sweep,
  sweepLandings,
  sweepLowered,
  sweepNames,
} from "./harness.js";
import { KNOWN_FAILURES } from "./known-failures.js";
import { disagreements, expand } from "./register.js";

/** Whether `id` is swept by file `shard` of `shards` in this job.  Both choices
 *  read one hash of the id, so a cell keeps its place when cells are added. */
export function sweptHere(id: string, shard: number, shards: number, job: JobShard): boolean {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % shards === shard - 1 && Math.floor(h / shards) % job.count === job.index;
}

export function describeCompileSweeps(shard: number, shards: number): void {
  const job = jobShard();
  const mine = (id: string): boolean => sweptHere(id, shard, shards, job);
  const own = (...cells: Cell[][]): Cell[] => cells.flat().filter((c) => mine(c.id));

  const agrees = (outcomes: readonly Outcome[]): void => {
    // A sweep that compiles nothing would agree with an empty register.
    const compiled = outcomes.filter((o) => o.verdict === "ok").length;
    expect(compiled, "cells that compile").toBeGreaterThan(outcomes.length / 3);
    expect(disagreements(outcomes, KNOWN_FAILURES)).toEqual([]);
  };

  describe.skipIf(process.env.LOOM_COMPILE_SWEEP !== "1")(
    `what validates clean compiles (${shard} of ${shards})`,
    () => {
      // Removing an install takes a while on a busy machine.
      afterAll(disposeChecker, 120_000);

      // These two first: the sweeps after them share one install.
      it("React on shadcn: types in the positions a page renders, and hand-written pages", async () => {
        agrees(await sweep(own(reactTypeCells(), pageCells()), "react"));
      }, 900_000);

      it("node on MikroORM: the behavioural corpus", async () => {
        agrees(await sweepCorpus(corpusIds().filter(mine)));
      }, 900_000);

      it("node: types in positions, storage shapes, returns, currentUser, two contexts", async () => {
        agrees(
          await sweep(
            own(
              nodeTypeCells(),
              storageCells(),
              returnCells(),
              principalCells(),
              contextCells(),
              portCells(),
              lambdaCells(),
              filledCells(),
            ),
            "node",
          ),
        );
      }, 900_000);

      it("node: an author's names against the emitters' own", async () => {
        const known = KNOWN_FAILURES.flatMap((k) => k.cells.flatMap(expand));
        agrees(
          await sweepNames(
            mine,
            known.filter((id) => id.startsWith("name/")),
          ),
        );
      }, 900_000);

      it("node: a declaration bound in lower case, under reserved words and its modules' names", async () => {
        const known = KNOWN_FAILURES.flatMap((k) => k.cells.flatMap(expand));
        agrees(await sweepLowered(mine, known));
      }, 900_000);

      it("node: an author's type under the names of the modules it lands in", async () => {
        const known = KNOWN_FAILURES.flatMap((k) => k.cells.flatMap(expand));
        agrees(await sweepLandings(mine, known));
      }, 900_000);
    },
  );
}
