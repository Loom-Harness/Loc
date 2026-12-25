// `loom.union-position` on a handler whose result is a union of success
// variants: it may pass a union on, which arrives tagged, and may not build a
// variant itself, which would go out without a tag.  The tagged wire of the
// passed-on result is the `handler-union-result` corpus fixture.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

async function refused(body: string, result = "Small or Big"): Promise<string[]> {
  const model = await buildLoomModel(`
context C {
  payload Small { n: int }
  payload Big { n: int  extra: string }
  error Gone { n: int }
  aggregate T has crud {
    title: string
    operation size(n: int): Small or Big {
      return match { n > 9 => Big { n: n, extra: title }, else => Small { n: n } }
    }
  }
  domainService Calc {
    operation pick(n: int): Small or Big {
      return match { n > 9 => Big { n: n, extra: "x" }, else => Small { n: n } }
    }
  }
  command H { id: T id  n: int }
  commandHandler H(cmd: H): ${result} { ${body} }
}
language Domain { term T { plural: Ts } }`);
  return validateLoomModel(model)
    .filter((d) => d.code === "loom.union-position")
    .map((d) => d.message);
}

const GET = "let t = T.get(cmd.id)  let r = t.size(cmd.n)";

describe("a handler answering a union of success variants", () => {
  it.each([
    ["a bound operation result", `${GET}  return r`],
    ["an operation call", "let t = T.get(cmd.id)  return t.size(cmd.n)"],
    ["a domain service call", "return Calc.pick(cmd.n)"],
    ["one of two results", `${GET}  let q = t.size(1)  return cmd.n > 3 ? r : q`],
  ])("may pass on %s", async (_, body) => {
    expect(await refused(body)).toEqual([]);
  });

  it.each([
    ["one record", "return Small { n: cmd.n }"],
    [
      "a record per arm",
      'return match { cmd.n > 9 => Big { n: cmd.n, extra: "x" }, else => Small { n: cmd.n } }',
    ],
    [
      "a result in one arm only",
      `${GET}  return match { cmd.n > 9 => r, else => Small { n: cmd.n } }`,
    ],
    ["the arms of a matched result", `${GET}  return match r { Big b => b, Small s => s }`],
  ])("may not build %s", async (_, body) => {
    const [message, ...more] = await refused(body);
    expect(message).toContain("Return one record, or add an 'error' variant");
    expect(more).toEqual([]);
  });

  it("may build a variant beside an `error` one", async () => {
    expect(await refused("return Small { n: cmd.n }", "Small or Gone")).toEqual([]);
  });
});
