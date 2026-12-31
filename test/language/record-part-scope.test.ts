// A record's field names an entity part of its own context, so a command carries what
// an aggregate's create takes; everywhere else outside the aggregate the part stays unseen.

import { describe, expect, it } from "vitest";
import { parseString } from "../_helpers/parse.js";

const errorsOf = async (own: string, other = ""): Promise<string[]> =>
  (
    await parseString(`system S { subdomain D {
      context Sales {
        aggregate Order { code: string  contains lines: Line[]  entity Line { sku: string } }
        ${own}
      }
      context Billing { aggregate Bill { code: string } ${other} }
    } }`)
  ).errors;

describe("an entity part in a record", () => {
  it("resolves in a record of the part's context", async () => {
    expect(await errorsOf("command AddLines { order: Order id  lines: Line[] }")).toEqual([]);
  });

  it.each([
    ["a record of another context", "", "command AddLines { lines: Line[] }"],
    ["an event", "event LinesAdded { lines: Line[] }", ""],
    ["a value object", "valueObject Box { lines: Line[] }", ""],
    ["another aggregate", "aggregate Cart { lines: Line[] }", ""],
  ])("does not resolve in %s", async (_where, own, other) => {
    expect((await errorsOf(own, other)).join("\n")).toContain("Unknown type 'Line'");
  });
});
