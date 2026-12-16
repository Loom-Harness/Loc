// A plain workflow body that reads an aggregate after removing one of its rows
// answers the removed row as absent only through its own copies, which the
// frozen backends do not render: phase ⑦ refuses it there.  A `transactional`
// body reads its removal back from its own transaction on every backend.

import { describe, expect, it } from "vitest";
import type { LoomDiagnostic } from "../../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../../src/ir/validate/checks/frozen-target-checks.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const model = (platform: string, transactional: boolean) => `
system S {
  subdomain Shop {
    context Shop with scaffoldHandlers {
      aggregate Order with crudish { code: string  operation boom() { precondition code == "never" } }
      repository Orders for Order { }
      workflow DeleteThenRead${transactional ? " transactional" : ""} {
        create(o: Order id) {
          let gone = Orders.get(o)
          Orders.remove(gone)
          if let back = Orders.find(o) { back.boom() }
        }
      }
    }
  }
  api ShopApi with scaffoldApi(of: Shop)
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg }
  deployable d { platform: ${platform}  contexts: [Shop]  dataSources: [shopState]  serves: ShopApi  port: 4000 }
}`;

const refusals = async (src: string): Promise<[string | undefined, string | undefined][]> => {
  const diags: LoomDiagnostic[] = [];
  for (const sys of (await buildLoomModel(src)).systems)
    validateFrozenTargets(sys, diags, ["read:afterDelete@workflow"]);
  return diags.map((d) => [d.code, d.source]);
};

describe("read:afterDelete@workflow", () => {
  it.each(["dotnet", "java", "python"])("refuses a plain body on frozen %s", async (p) => {
    expect(await refusals(model(p, false))).toEqual([
      ["loom.target-frozen-unsupported", "Shop/DeleteThenRead"],
    ]);
  });

  it("is silent on node", async () => {
    expect(await refusals(model("node", false))).toEqual([]);
  });

  it("is silent on a transactional body, which reads its removal from its transaction", async () => {
    expect(await refusals(model("java", true))).toEqual([]);
  });
});
