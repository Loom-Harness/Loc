// `auditable` is split into `timestamped` and `attributed`: applying,
// declaring or bypassing the old name answers with the split.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const model = (body: string, top = "") => `
system S {
  ${top}
  subdomain M { context C {
    ${body}
  } }
}`;

const codes = async (body: string, top?: string) => {
  const { errors } = await parseString(model(body, top));
  return errors;
};

describe("the retired `auditable` capability", () => {
  it.each<[string, string, string?]>([
    ["applied with `is`", "aggregate Order is auditable { code: string }"],
    ["declared", "aggregate Order { code: string }", "capability auditable { note: string }"],
    [
      "bypassed",
      `aggregate Order { code: string }
       query All { }
       queryHandler All(q: All): Order[] { let r = Order.all() ignoring auditable return r }`,
    ],
  ])("is refused when %s, naming the split", async (_what, body, top) => {
    const errors = (await codes(body, top)).join("\n");
    expect(errors).toContain("`auditable` is split into `timestamped`");
  });

  it("`timestamped` alone needs no principal", async () => {
    expect(await codes("aggregate Order is timestamped { code: string }")).toEqual([]);
  });
});
