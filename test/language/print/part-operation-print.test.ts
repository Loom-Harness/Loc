// An operation of an entity part prints as it was written, gates and result included.

import { AstUtils } from "langium";
import { expect, it } from "vitest";
import { isEntityPart, isPartOperation } from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { parseString } from "../../_helpers/index.js";

const source = (part: string) => `
system S { subdomain D { context C {
  error TooFew { left: int }
  aggregate Order { contains lines: Line[]  ${part} }
} } }`;

const PART = `entity Line {
  qty: int
  operation take(n: int): int or TooFew requires qty > 0 when qty < 9 {
    precondition small: n < 5
    if n > qty { fail TooFew { left: qty } }
    qty -= n
    return qty
  }
  operation twice() { this.half()  half() }
  operation half() { }
}`;

async function part(text: string) {
  const { model, errors } = await parseString(source(text));
  expect(errors).toEqual([]);
  return [...AstUtils.streamAst(model)].find(isEntityPart)!;
}

it("a part and its operations survive a round trip", async () => {
  const printed = printStructural(await part(PART));
  const again = await part(printed);
  expect(printStructural(again)).toBe(printed);
  const ops = again.members.filter(isPartOperation);
  expect(ops.map((o) => [o.name, o.gates.length, o.when !== undefined, o.body.length])).toEqual([
    ["take", 1, true, 4],
    ["twice", 0, false, 2],
    ["half", 0, false, 0],
  ]);
  expect(printed).toContain(
    "operation take(n: int): int or TooFew requires qty > 0 when qty < 9 {",
  );
});
