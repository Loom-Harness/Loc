// Which fields a refused request body may be told exist (`readOnlyInputFields`,
// RS-50).  The answer is one for every caller, so no name a caller may not see
// is among them.

import { describe, expect, it } from "vitest";
import { readOnlyInputFields } from "../../../src/ir/plan/unknown-input.js";
import { buildLoomModel } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { theSystem } from "../../_helpers/system-view.js";

const MODEL = (policy: string) => `
system Shop {
  roles { agent clerk }
  user { id: string  role: string }
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent has crud {
        code: string
        placed: int managed = 0
        cost: int internal = 0
        pin: string secret
        margin: int managed = 0 mask unless currentUser.role == agent
        derived twice: int = margin * 2
        operation close() { code := "closed" }
      }
      ${policy}
    }
  }
  api ShopApi has routes(of: Sales)
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable d { platform: node contexts: [Orders] dataSources: [ordersState] serves: ShopApi port: 3000 auth: required }
}
`;

async function named(policy: string, handler: string, taken: readonly string[]): Promise<string[]> {
  const loom = await buildLoomModel(withPlurals(MODEL(policy)));
  const ctx = theSystem(loom).subdomains[0]!.contexts.find((c) => c.name === "Orders")!;
  const h = [...ctx.commandHandlers, ...ctx.queryHandlers].find((x) => x.name === handler);
  if (!h) throw new Error(`no handler ${handler}: ${ctx.commandHandlers.map((x) => x.name)}`);
  return readOnlyInputFields(h, ctx, taken).sort();
}

describe("the fields a refused body is told exist", () => {
  it("are the served, unmasked ones the route does not take", async () => {
    // Not `cost` (internal), `pin` (secret), `margin` (masked) or `twice`,
    // which is computed from the masked one.
    expect(await named("", "UpdateOrder", ["code", "pin"])).toEqual(["id", "placed", "rowVersion"]);
    expect(await named("", "CreateOrder", ["code", "pin"])).toEqual(["id", "placed", "rowVersion"]);
  });

  it("are the names every model has, behind a read gate", async () => {
    const gate = "policy { read Order requires currentUser.role == clerk }";
    expect(await named(gate, "UpdateOrder", [])).toEqual(["id", "rowVersion"]);
    expect(await named("policy { read Order requires true }", "UpdateOrder", ["code"])).toContain(
      "placed",
    );
  });
});
