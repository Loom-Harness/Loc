// `loom.exists-create-gate-own-rows`: a create gate that asks its own aggregate for a
// free key sees the caller's rows only, so the compiler names `unique (…)`.

import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

const CODE = "loom.exists-create-gate-own-rows";

async function warnings(gate: string, members = ""): Promise<string[]> {
  const { diagnostics } = await validate(`system S {
  subdomain D { context C has handlers {
    aggregate Seal { tool: string  create(tool: string) requires true { tool := tool } }
    aggregate Loan {
      tool: string
      returned: bool = false
      open: bool?
      ${members}
      create(tool: string) requires ${gate} { tool := tool  open := true }
      operation swap(to: string) requires not exists Loan as o where o.tool == to { tool := to }
    }
  } }
}`);
  expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return diagnostics.filter((d) => d.code === CODE).map((d) => d.message);
}

const TAKEN = "exists Loan as o where o.tool == tool and o.returned == false";

describe(CODE, () => {
  it.each([
    ["the gate alone", `not ${TAKEN}`],
    ["in parentheses", `not (${TAKEN})`],
    ["beside another test", `tool != "" and not (${TAKEN})`],
    ["behind two negations of a group", `not (tool == "" or (${TAKEN}))`],
  ])("names `unique` for %s", async (_name, gate) => {
    const found = await warnings(gate);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("unique (…)");
    expect(found[0]).toContain("'Loan' rows the caller may read");
  });

  it.each([
    ["a gate that needs the row", TAKEN],
    ["a doubly negated one", `not (not (${TAKEN}))`],
    ["another aggregate", "not exists Seal as z where z.tool == tool"],
  ])("says nothing about %s", async (_name, gate) => {
    expect(await warnings(gate)).toEqual([]);
  });

  it("says nothing once a `unique` holds fields the gate tests", async () => {
    const gate = "not exists Loan as o where o.tool == tool and o.open == true";
    expect(await warnings(gate, "unique (tool, open)")).toEqual([]);
    expect(await warnings(gate, "unique (tool, returned)")).toHaveLength(1);
  });
});
