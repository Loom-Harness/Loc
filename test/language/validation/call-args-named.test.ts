// Named call arguments bind by NAME, not position.  `g(b: 1, a: 2)` is the call
// `g(2, 1)`: the lowered IR carries the arguments in parameter order, a name
// that is no parameter is `loom.call-arg-unknown`, and a parameter given twice
// is `loom.call-arg-duplicate`.

import { describe, expect, it } from "vitest";
import { callArgOrder } from "../../../src/language/call-args.js";
import { lspCodes } from "../../_helpers/diagnostics.js";
import { buildLoomModel, enrichedAggregates } from "../../_helpers/ir.js";
import { parseString } from "../../_helpers/parse.js";

const sys = (members: string) => `
system Demo {
  subdomain S {
    context C has handlers {
      aggregate Order has crud {
        qty: int
        function g(a: int, b: int): int = a - b
        operation tick(a: int, b: int) { qty := a - b }
        ${members}
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 3000  serves: none }
}`;

const codes = async (members: string) =>
  lspCodes((await parseString(sys(members), { validate: true })).diagnostics);

describe("named call arguments", () => {
  it("callArgOrder maps arguments to parameter order", () => {
    expect(callArgOrder(["a", "b"], [{ name: "b" }, { name: "a" }])).toEqual([1, 0]);
    expect(callArgOrder(["a", "b"], [{}, {}])).toBeUndefined();
    expect(callArgOrder(["a", "b"], [{ name: "z" }, { name: "a" }])).toBeUndefined();
    expect(callArgOrder(["a", "b"], [{ name: "a" }, { name: "a" }])).toBeUndefined();
  });

  it("an unknown name is loom.call-arg-unknown", async () => {
    expect(await codes("function f(): int = g(bogus: 1, a: 2)")).toEqual(["loom.call-arg-unknown"]);
  });

  it("a doubly bound parameter is loom.call-arg-duplicate", async () => {
    expect(await codes("function f(): int = g(1, a: 2)")).toEqual(["loom.call-arg-duplicate"]);
  });

  it("a correct named call is clean", async () => {
    expect(await codes("function f(): int = g(b: 1, a: 2)")).toEqual([]);
  });

  const lowered = async (members: string) => {
    const loom = await buildLoomModel(sys(members));
    const agg = enrichedAggregates(loom)[0]!;
    return JSON.stringify(agg);
  };

  it("an expression call lowers its arguments in parameter order", async () => {
    const ir = await lowered("function f(): int = g(b: 1, a: 2)");
    const call = /"name":"g"[^}]*?"args":(\[.*?\]),"argNames":(\[[^\]]*\])/s.exec(ir);
    expect(call, "the call to g is in the IR").not.toBeNull();
    expect(call![1]).toMatch(/"value":"2".*"value":"1"/s);
    expect(call![2]).toBe('["a","b"]');
  });

  it("a call statement lowers its arguments in parameter order", async () => {
    const ir = await lowered("operation go() { tick(b: 1, a: 2) }");
    const call = /"kind":"call"[^{]*?"name":"tick","args":(\[.*?\])/s.exec(ir);
    expect(call, "the call to tick is in the IR").not.toBeNull();
    expect(call![1]).toMatch(/"value":"2".*"value":"1"/s);
  });
});
