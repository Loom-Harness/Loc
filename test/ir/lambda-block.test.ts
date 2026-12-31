// `loom.statement-in-lambda`: a lambda in a body of a context is one expression.  A block
// would be rendered as a comment, so its statements would never run.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const refusals = async (members: string, order = ""): Promise<string[]> => {
  const { model, errors } = await parseString(`system S { subdomain D { context C has handlers {
    event Seen { n: int }
    aggregate Order is optimisticallyConcurrent { amounts: int[]  ${order} }
    ${members}
  } } }`);
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.statement-in-lambda")
    .map((d) => `${d.severity} ${d.source}`);
};

const EMIT = "let k = [1].map(n => { emit Seen { n: n }  return 1 })";

describe("loom.statement-in-lambda", () => {
  it.each([
    ["a reaction", `workflow t { on(e: Seen) { ${EMIT} } }`, "", "t"],
    [
      "a branch of a handler",
      `command Go { n: int }
      commandHandler Go(c: Go) { if c.n > 1 { ${EMIT} } }`,
      "",
      "Go",
    ],
    [
      "a domain service",
      "domainService Sums { operation all(): int { let k = [1].map(n => { return n }) return k.count } }",
      "",
      "Sums.all",
    ],
    ["an operation", "", `operation go() { ${EMIT} }`, "Order.go"],
    [
      "a derived field",
      "",
      "derived size: int = amounts.map(n => { return n }).count",
      "Order.size",
    ],
    [
      "a lambda in a lambda",
      "",
      "derived size: int = amounts.map(n => amounts.map(m => { return m }).count).count",
      "Order.size",
    ],
  ])("refuses a block in %s", async (_what, members, order, place) => {
    expect(await refusals(members, order)).toEqual([`error C/${place}`]);
  });

  it("admits an expression, and the loop the message names", async () => {
    expect(
      await refusals(
        "",
        `derived size: int = amounts.map(n => n + 1).count
         operation go() { for n in amounts { emit Seen { n: n } } }`,
      ),
    ).toEqual([]);
  });
});
