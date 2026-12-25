// `loom.reserved-union-field`: a union value carries its variant's name under
// `type`, beside the variant's fields, so a variant may not declare one.

import { describe, expect, it } from "vitest";
import { diagText } from "../_helpers/diagnostics.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.reserved-union-field";

async function hits(members: string): Promise<string[]> {
  const { diagnostics, doc } = await parseString(`
system S {
  context Orders {
    error Missing { }
    command Pick { sku: string }
    ${members}
  }
}`);
  expect(doc.parseResult.parserErrors).toEqual([]);
  return diagnostics.filter((d) => d.code === CODE).map(diagText);
}

describe(CODE, () => {
  it("refuses it on an error once, wherever the error is used", async () => {
    const found = await hits(`error Gone { type: string }
    commandHandler P(c: Pick): string or Gone extern;`);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("Rename the field (`kind`)");
  });

  it.each([
    ["a payload", "payload Tag { type: string }", "Tag"],
    ["a value object", "valueObject Tag { type: string }", "Tag"],
    ["an aggregate", "aggregate Tag { type: string }", "Tag"],
  ])("refuses %s as a variant of a result", async (_n, decl, name) => {
    expect(
      await hits(`${decl}\n commandHandler P(c: Pick): ${name} or Missing extern;`),
    ).toHaveLength(1);
  });

  it("refuses a variant of a named union, in any place", async () => {
    expect(
      await hits("payload A { n: int }  payload B { type: string }  payload Either = A or B"),
    ).toHaveLength(1);
  });

  it("accepts the field outside a union, and a list variant", async () => {
    expect(
      await hits(`payload Tag { type: string }
    queryHandler Q(c: Pick): Tag extern;
    commandHandler P(c: Pick): Tag[] or Missing extern;`),
    ).toEqual([]);
  });
});
