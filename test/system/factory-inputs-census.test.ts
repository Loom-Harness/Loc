// What a workflow / handler `Agg.create(…)` takes is decided once, in
// `src/ir/plan/factory-inputs.ts`: the aggregate's create-input fields, or an
// event-sourced aggregate's create action parameters.  The emitters that render
// the call (`factory-let`) read that fact; one that re-derives the input list
// from `createInputFields` hands an event-sourced create the folded field set
// instead of the creation command.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const repo = path.resolve(__dirname, "../..");

/** The files that render a workflow / handler `factory-let`. */
const FACTORY_LET_RENDERERS = [
  "src/generator/dotnet/workflow-emit.ts",
  "src/generator/java/emit/workflow.ts",
];

const code = (rel: string): string =>
  fs
    .readFileSync(path.join(repo, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

describe("factory input census", () => {
  it("the factory-let renderers read the plan, not the derived create input", () => {
    expectReach("factory-let renderers", FACTORY_LET_RENDERERS.length, 2);
    const offenders = FACTORY_LET_RENDERERS.filter((f) => /\bcreateInputFields\b/.test(code(f)));
    expect(offenders).toEqual([]);
  });

  it("each renderer reaches the plan fact", () => {
    for (const f of FACTORY_LET_RENDERERS) {
      expect(code(f), f).toMatch(/\bfactory(InputNames|OmittableFields)\b/);
    }
  });
});
