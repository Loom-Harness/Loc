// A part type contained more than once is stored apart by the live target in every shape
// (corpus fixture `repeated-part-tables`); a frozen one refuses it where only the row's
// keys, or a part built without its owner, tell the clauses apart.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const refused = async (platform: string, parts: string, shape?: "embedded" | "document") => {
  const { model } = await parseString(`system S {
    subdomain D { context C has handlers { aggregate A has crud { name: string  ${parts} } } }
    api P has routes(of: D)
    storage pg { type: postgres }
    resource st { for: C, kind: state, use: pg ${shape ? `, shape: { A: ${shape} }` : ""} }
    deployable d { platform: ${platform}, contexts: [C], dataSources: [st], serves: P, port: 4000 }
  } language L { term A { plural: As } }`);
  return validateLoomModel(enrichLoomModel(lowerModel(model))).some(
    (d) =>
      d.code === "loom.target-frozen-unsupported" && d.message.includes("contained more than once"),
  );
};

const Row = "entity Row { n: int }";
const ROOT = `contains one: Row?  contains two: Row?  ${Row}`;
const PARTS = `contains p: P?  contains q: Q?  ${Row}
  entity P { x: int  contains row: Row? }  entity Q { x: int  contains row: Row? }`;
const MIXED = `contains one: Row?  contains p: P?  ${Row}  entity P { x: int  contains row: Row? }`;

describe("a part type contained more than once", () => {
  it.each([
    ROOT,
    PARTS,
    MIXED,
  ])("is stored by node and refused by a frozen target: %s", async (p) => {
    expect(await refused("node", p)).toBe(false);
    expect(await refused("python", p)).toBe(true);
  });

  it.each([
    "embedded",
    "document",
  ] as const)("in the %s shape a frozen target refuses only the root beside a part", async (shape) => {
    expect(await refused("python", ROOT, shape)).toBe(false);
    expect(await refused("python", PARTS, shape)).toBe(false);
    expect(await refused("python", MIXED, shape)).toBe(true);
  });

  it("a part contained once is no matter of this", async () => {
    expect(await refused("python", `contains one: Row[]  ${Row}`)).toBe(false);
  });
});
