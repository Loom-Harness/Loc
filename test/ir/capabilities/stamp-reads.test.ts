// What a stamp may read: no field another stamp of the same save sets, and no
// first value from the field itself.  Both also through a derived value or a
// function, and from a capability, a base or the context.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModel } from "../../_helpers/ir.js";

async function found(
  members: string,
  header = "is optimisticallyConcurrent",
  beside = "",
  inContext = "",
) {
  const loom = await buildLoomModel(`system S {
    ${beside}
    subdomain D { context C {
      ${inContext}
      aggregate Run ${header} { x: int  ${members} }
    } }
  }`);
  return validateLoomModel(loom)
    .filter((d) => d.code?.startsWith("loom.stamp"))
    .map((d) => `${d.code}: ${d.message}`);
}

describe("the first value of a stamped field", () => {
  it.each([
    ["itself", "stamp onCreate { n := n + 1 }"],
    ["this.n", "stamp onCreate { n := this.n + 1 }"],
    ["a derived value", "derived up: int = n  stamp onCreate { n := up }"],
    ["a function", "function next(): int = n + 1  stamp onCreate { n := next() }"],
  ])("is not computed from the field: %s", async (_how, members) => {
    const all = await found(`stamped n: int  ${members}`);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatch(/^loom\.stamped-without-stamp: .*'Run\.n'.*n := 0/);
  });

  it("is judged in a capability too", async () => {
    const cap = "capability counted { stamped n: int  stamp onCreate { n := n + 1 } }";
    expect(await found("", "is optimisticallyConcurrent, counted", cap)).toHaveLength(1);
  });

  it("is reported once for a base and its subtypes", async () => {
    const base =
      "abstract aggregate Base { stamped n: int  stamp onCreate { n := n + 1 } }  aggregate Other extends Base { y: int }";
    expect(await found("", "extends Base is optimisticallyConcurrent", "", base)).toHaveLength(1);
  });

  it("may count on when the row is saved again", async () => {
    expect(
      await found("stamped n: int  stamp onCreate { n := 0 }  stamp onUpdate { n := n + 1 }"),
    ).toEqual([]);
  });

  it("is not confused by a parameter of that name", async () => {
    expect(
      await found(
        "stamped n: int  function one(n: int): int = n + 1  stamp onCreate { n := one(x) }",
      ),
    ).toEqual([]);
  });
});

describe("a stamp and the other stamps of the save", () => {
  const two = (read: string) =>
    `stamped sum: int  stamped twice: int  stamp onCreate { sum := x  twice := 0 }  stamp onUpdate { sum := x + 1  twice := ${read} }`;

  it.each(["sum * 2", "this.sum * 2"])("does not read what they set: %s", async (read) => {
    const all = await found(two(read));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatch(/^loom\.stamp-reads-stamped: The stamp of 'Run\.twice' reads 'sum'/);
  });

  it("reads a field the body or an earlier save set", async () => {
    expect(await found(two("(x + 1) * 2"))).toEqual([]);
    expect(
      await found(
        "stamped first: int  stamped last: int  stamp onCreate { first := x  last := 0 }  stamp onUpdate { last := first }",
      ),
    ).toEqual([]);
  });
});
