// Every planted leak still edits the text it names.  The gate and the attack sweep run once
// a night (`exit-proof.test.ts`, `run-leaks.mjs`), so without this a change to the emitter that
// moves the text, or leaves it only at another rule's gate, turns that run red a
// day later.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { exitGateSource } from "./exit-model.js";
import { memberGateSource } from "./member-model.js";
import { MEMBER_PLANTED_LEAKS, PLANTED_LEAKS, type PlantedLeak } from "./planted-leaks.js";
import { SWEEP_KINDS, SWEEP_PLANTS, sweptSource } from "./sweep-plants.js";

/** The edits that do not change exactly the text they name. */
const misplaced = (
  files: ReadonlyMap<string, string>,
  { name, edits }: Pick<PlantedLeak, "name" | "edits">,
  app = "d",
): string[] =>
  edits.flatMap((e) => {
    const places = (files.get(`${app}/${e.file}`) ?? "").split(e.find).length - 1;
    return places === 1 || (e.everywhere && places > 1)
      ? []
      : [`${name}: ${e.file} has ${places} place(s) with ${e.find}`];
  });

describe.each([
  { model: "exit", file: "exit-proof", source: exitGateSource, leaks: PLANTED_LEAKS },
  {
    model: "member",
    file: "exit-proof-member",
    source: memberGateSource,
    leaks: MEMBER_PLANTED_LEAKS,
  },
])("the planted leaks on the $model model", ({ model, file, source, leaks }) => {
  // vitest passes over a named file that is gone, so the nightly run would not miss it.
  it("run in a file of their own, which the nightly script names", () => {
    const path = `test/conformance/${file}.test.ts`;
    const root = join(__dirname, "../..");
    expect(readFileSync(join(root, path), "utf8")).toContain(`describeExitProof("${model}")`);
    const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(scripts["test:conformance-gate"].split(" ")).toContain(path);
  });

  it("each edit the one place they name in the generated node app", async () => {
    const files = await generateSystemFiles(source());
    const wrong = leaks.flatMap((leak) => misplaced(files, leak));
    expect(wrong).toEqual([]);
  });
});

describe("the planted defects of the attack sweep", () => {
  it.each(SWEEP_PLANTS)("$name ($model): each edit the one place it names", async (plant) => {
    const files = await generateSystemFiles(sweptSource(plant.model));
    expect(misplaced(files, plant, plant.app)).toEqual([]);
  });

  it("cover every rule and side a finding can have", () => {
    const planted = new Set(SWEEP_PLANTS.map((p) => p.finding.split(" ").slice(0, 2).join(" ")));
    const kinds = Object.entries(SWEEP_KINDS).flatMap(([r, sides]) =>
      sides.map((x) => `${r} ${x}`),
    );
    expect([...planted].sort()).toEqual(kinds.sort());
  });
});
