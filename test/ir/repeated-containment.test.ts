// A part type contained more than once (`loom.containment-part-repeated-unsupported`): refused
// where the parts share one table, and in every shape for one in the root beside one inside
// another part.  What stays legal is booted in the corpus fixture `repeated-parts`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const refusals = async (parts: string, shape?: "embedded" | "document" | "eventLog") => {
  const log = shape === "eventLog";
  const body = log
    ? "create open() { emit Opened { a: id } } apply(e: Opened) { }"
    : "name: string";
  const { model } = await parseString(`system S {
    subdomain D { context C has handlers {
      event Opened { a: A id }
      aggregate A ${log ? "persistedAs: eventLog" : "has crud"} { ${body}
        ${parts}
      }
    } }
    storage pg { type: postgres }
    resource st { for: C, kind: ${log ? "eventLog" : "state"}, use: pg ${shape && !log ? `, shape: { A: ${shape} }` : ""} }
    deployable d { platform: node, contexts: [C], dataSources: [st], port: 4000 }
  } language L { term A { plural: As } }`);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.containment-part-repeated-unsupported")
    .map((d) => d.message);
};

const Row = "entity Row { n: int }";
const ROOT = `contains one: Row?  contains two: Row?  ${Row}`;
const LISTS = `contains one: Row[]  contains two: Row[]  ${Row}`;
const PARTS = `contains p: P?  contains q: Q?  ${Row}
  entity P { x: int  contains row: Row? }  entity Q { x: int  contains row: Row? }`;
const MIXED = `contains one: Row?  contains p: P?  ${Row}  entity P { x: int  contains row: Row? }`;
const SHAPES = ["embedded", "document", "eventLog"] as const;

describe("a part type contained more than once", () => {
  it.each([
    ["twice in the root", ROOT, "'A.one', 'A.two'"],
    ["two lists in the root", LISTS, "'A.one', 'A.two'"],
    ["in two parts", PARTS, "'P.row', 'Q.row'"],
    ["in the root and in a part", MIXED, "'A.one', 'P.row'"],
  ])("is refused in an aggregate stored as tables: %s", async (_what, parts, sites) => {
    const [message, ...more] = await refusals(parts);
    expect(more).toEqual([]);
    expect(message).toContain(sites);
    expect(message).toContain("one table");
  });

  it.each(SHAPES)("is legal in the %s shape, in the root or in other parts", async (shape) => {
    for (const parts of [ROOT, LISTS, PARTS]) expect(await refusals(parts, shape)).toEqual([]);
  });

  it.each(SHAPES)("is refused in the %s shape for the root beside a part", async (shape) => {
    const [message] = await refusals(MIXED, shape);
    expect(message).toContain("both itself and inside another part");
  });

  it("a part contained once is no matter of this", async () => {
    expect(await refusals(`contains one: Row[]  ${Row}`)).toEqual([]);
  });
});
