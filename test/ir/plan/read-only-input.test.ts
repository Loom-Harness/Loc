// Which fields a refused request body may be told exist (`readOnlyInputFields`,
// RS-50).  The answer is one for every caller, so no name a caller may not see
// is among them.

import { describe, expect, it } from "vitest";
import { entrySurface } from "../../../src/ir/plan/entry-surface.js";
import { readOnlyInputFields } from "../../../src/ir/plan/read-only-input.js";
import { buildLoomModel } from "../../_helpers/index.js";
import { theSystem } from "../../_helpers/system-view.js";

const MODEL = (policy: string, routes = "has routes(of: Sales)") => `
system Shop {
  roles { agent clerk }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, attributed has crud {
        code: string
        protected placed: int = 0
        internal cost: int = 0
        secret pin: string
        protected margin: int = 0 mask unless currentUser.role == agent
        derived twice: int = margin * 2
        operation close() { code := "closed" }
      }
      aggregate Signup {
        email: string
        protected score: int = 0
        create(email: string) requires true
      }
      ${policy}
    }
  }
  api ShopApi ${routes}
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable d { platform: node contexts: [Orders] resources: [ordersState] serves: ShopApi port: 3000 auth: required }
}
language Domain { term Order { plural: Orders } term Signup { plural: Signups } }
`;

async function named(
  policy: string,
  handler: string,
  taken: readonly string[],
  routes?: string,
  edit: (model: string) => string = (m) => m,
): Promise<string[]> {
  const loom = await buildLoomModel(edit(MODEL(policy, routes)));
  const sys = theSystem(loom);
  const contexts = sys.subdomains.flatMap((d) => d.contexts);
  const ctx = contexts.find((c) => c.name === "Orders")!;
  const surface = entrySurface({ deployable: sys.deployables[0]!, contexts, sys });
  const h = [...ctx.commandHandlers, ...ctx.queryHandlers].find((x) => x.name === handler);
  if (!h) throw new Error(`no handler ${handler}: ${ctx.commandHandlers.map((x) => x.name)}`);
  return readOnlyInputFields(h, ctx, taken, "ShopApi", surface).sort();
}

const readable = ["createdBy", "id", "placed", "rowVersion", "updatedBy"];

describe("the fields a refused body is told exist", () => {
  it("are the served, unmasked ones the route does not take", async () => {
    // Not `cost` (internal), `pin` (secret), `margin` (masked) or `twice`,
    // which is computed from the masked one.
    expect(await named("", "UpdateOrder", ["code", "pin"])).toEqual(readable);
    expect(await named("", "CreateOrder", ["code", "pin"])).toEqual(readable);
  });

  it("are the names every model has, behind a read gate", async () => {
    const gate = "policy { read Order requires currentUser.role == clerk }";
    expect(await named(gate, "UpdateOrder", [])).toEqual(["id", "rowVersion"]);
    expect(await named("policy { read Order requires true }", "UpdateOrder", ["code"])).toContain(
      "placed",
    );
  });

  it("are those names on a route a visitor may call, when the read asks for sign-in", async () => {
    expect(await named("", "CreateSignup", ["email"])).toEqual(["id"]);
    expect(await named("policy { read Signup requires true }", "CreateSignup", ["email"])).toEqual([
      "id",
      "score",
    ]);
  });

  it("are those names where a row rule leaves some callers without a row", async () => {
    const clerk = "when currentUser.role == clerk";
    for (const rule of [
      `allow own on Order ${clerk}`,
      `allow local on Order ${clerk}`,
      "allow local on Order as o where currentUser.role == clerk",
      "deny on Order",
    ])
      expect(await named(`policy { ${rule} }`, "UpdateOrder", []), rule).toEqual([
        "id",
        "rowVersion",
      ]);
    for (const open of ["allow own on Order", `allow local on Order ${clerk} allow own on Order`])
      expect(await named(`policy { ${open} }`, "UpdateOrder", []), open).toContain("placed");
  });

  it("are those names where a filter asks who the caller is", async () => {
    const filtered = (filter: string) =>
      named("", "UpdateOrder", [], undefined, (m) =>
        m.replace("operation close", `${filter} operation close`),
      );
    expect(await filtered("filter currentUser.role == clerk")).toEqual(["id", "rowVersion"]);
    expect(await filtered('filter this.code != "x"')).toContain("placed");
  });

  it("are those names where no by-id read is served", async () => {
    const writeOnly = '{ route POST "/orders/{id}/update" send Orders.UpdateOrder }';
    expect(await named("", "UpdateOrder", ["code"], writeOnly)).toEqual(["id", "rowVersion"]);
  });
});
