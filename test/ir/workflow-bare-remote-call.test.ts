// A call to an in-system api operation whose answer the body does not read is
// written as a statement.  It is the typed call of `let x = …`, not a raw verb
// on the resource; only the live targets render the statement form.

import { describe, expect, it } from "vitest";
import { tenancyViews } from "../../src/ir/util/tenancy-view.js";
import { walkWorkflowStmtsDeep } from "../../src/ir/util/walk.js";
import type { LoomDiagnostic } from "../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../src/ir/validate/checks/frozen-target-checks.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (platform: string, call: string) => `
system S {
  subdomain Orders { context Orders has handlers { aggregate Order has crud { code: string } } }
  subdomain Shipping { context Shipping has handlers {
    aggregate Shipment has crud { orderCode: string }
    workflow fire {
      create(code: string) {
        ${call}
        send CreateShipmentCommand { orderCode: code }
      }
    }
  } }
  api OrdersApi has routes(of: Orders)
  api ShippingApi has routes(of: Shipping)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  resource shippingState { for: Shipping, kind: state, use: pg }
  resource orders { for: Shipping, kind: api, use: OrdersApi }
  deployable ordersSvc { platform: node contexts: [Orders] dataSources: [ordersState] serves: OrdersApi port: 4000 }
  deployable shippingSvc { platform: ${platform} contexts: [Shipping] dataSources: [shippingState, orders] serves: ShippingApi port: 4001 }
}`;

const BARE = "orders.createOrder({ code: code })";

async function calls(src: string) {
  const out: unknown[] = [];
  for (const sys of (await buildLoomModel(src)).systems.flatMap((s) => tenancyViews(s)))
    for (const ctx of sys.subdomains.flatMap((s) => s.contexts))
      for (const wf of ctx.workflows)
        for (const create of wf.creates ?? [])
          for (const top of create.statements)
            walkWorkflowStmtsDeep(top, (st) => {
              if (st.kind === "resource-call" && st.call.kind === "call")
                out.push([
                  st.call.callKind,
                  st.call.callKind === "remote-api-op" && st.call.remoteApiOp.operationId,
                ]);
            });
  return out;
}

const errors = async (src: string) =>
  validateLoomModel(await buildLoomModel(src))
    .filter((d) => d.severity === "error")
    .map((d) => d.code);

async function refusals(src: string) {
  const diags: LoomDiagnostic[] = [];
  for (const sys of (await buildLoomModel(src)).systems.flatMap((s) => tenancyViews(s)))
    validateFrozenTargets(sys, diags, ["call:bareRemoteApi@workflow"]);
  return diags.map((d) => [d.code, d.source]);
}

describe("a bare call on an in-system api resource", () => {
  it("lowers to the typed call and validates on node", async () => {
    expect(await calls(model("node", BARE))).toEqual([["remote-api-op", "createOrder"]]);
    expect(await errors(model("node", BARE))).toEqual([]);
  });

  it("still refuses a name the api does not serve", async () => {
    expect(await errors(model("node", "orders.nope(code)"))).toEqual([
      "loom.resource-verb-invalid",
    ]);
  });

  it.each(["dotnet", "java", "python"])("is refused on frozen %s", async (p) => {
    expect((await refusals(model(p, BARE))).map(([code]) => code)).toEqual([
      "loom.target-frozen-unsupported",
    ]);
    expect(await refusals(model(p, `let made = ${BARE}`))).toEqual([]);
  });
});
