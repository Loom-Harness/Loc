// Which values the lineage of a `provenanced` write lists
// (`src/ir/util/lineage-inputs.ts`) when its rule calls functions that read the
// same field, or each other.  `corpus/provenance-called.ddd` boots the values.

import { describe, expect, it } from "vitest";
import { lineageInputs } from "../../src/ir/util/lineage-inputs.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

async function paths(functions: string, value: string): Promise<string[]> {
  const { model, errors } = await parseString(`context C {
    aggregate Order {
      price: int
      lines: Line[]
      contains rows: Row[]
      entity Row { cost: int }
      total: int provenanced
      ${functions}
      operation order(q: int) { total := ${value} }
    }
    valueObject Line { n: int }
  }`);
  expect(errors).toEqual([]);
  const agg = toLoomModel(model).contexts[0]!.aggregates[0]!;
  const write = agg.operations[0]!.statements[0]!;
  if (write.kind !== "assign") throw new Error(write.kind);
  return lineageInputs(write.value, (n) => agg.functions.find((f) => f.name === n)).map((x) =>
    x.kind === "ref" ? x.name : x.kind === "member" ? x.member : x.kind,
  );
}

describe("lineage inputs through a function", () => {
  it("lists a field once however often it is read", async () => {
    expect(await paths("function calc(): int = price + price", "price + calc()")).toEqual([
      "price",
    ]);
  });

  it("ends on functions that call each other", async () => {
    const fns = "function a(n: int): int = n > 0 ? b(n) : price  function b(n: int): int = a(n)";
    expect(await paths(fns, "a(q)")).toEqual(["q", "price"]);
  });

  it("lists what a block body and a lambda read of the row, not their own names", async () => {
    const fns = "function sum(): int { let extra = price  return rows.sum(r => r.cost) + extra }";
    expect(await paths(fns, "sum()")).toEqual(["price", "rows"]);
  });
});
