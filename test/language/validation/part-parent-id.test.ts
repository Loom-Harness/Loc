// An entity part already carries `parentId`, the reference back to its owning
// aggregate (the `<parent>_id` foreign key), so a declared member of that name is
// a second property of it.  An aggregate root has none.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/index.js";

const errorsOf = async (members: string): Promise<string[]> => {
  const { errors } = await parseString(`
system S {
  subdomain Sub { context C has handlers {
    ${members}
  } }
}`);
  return errors.map(String);
};

describe("an entity part's `parentId`", () => {
  for (const [what, member] of Object.entries({
    field: "parentId: string",
    derived: "n: int  derived parentId: int = n",
    containment: "contains parentId: Leaf[]",
  })) {
    it(`is refused as a ${what}`, async () => {
      const errors = await errorsOf(
        `aggregate A has crud { name: string  contains lines: Line[]  entity Line { ${member} }  entity Leaf { n: int } }`,
      );
      expect(errors.join("\n")).toContain("already has a 'parentId'");
    });
  }

  it("is an ordinary name on an aggregate root", async () => {
    expect(await errorsOf("aggregate A has crud { parentId: string }")).toEqual([]);
  });
});
