// The handler-action plan (`src/ir/util/handler-action.ts`): a handler whose
// body is one aggregate action is that action, whoever wrote the body.  The
// entry surface gives such a route the action's entry kind, gates and tenancy
// stance, so the route a `routes` writes into a `handlers` body
// states the same promises as the aggregate's own route for that action.

import { describe, expect, it } from "vitest";
import { type Entry, entrySurface, httpEntries } from "../../../src/ir/plan/entry-surface.js";
import type { BoundedContextIR, SystemIR } from "../../../src/ir/types/loom-ir.js";
import { handlerAction } from "../../../src/ir/util/handler-action.js";
import { buildLoomModel } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { theSystem } from "../../_helpers/system-view.js";

const MODEL = (handlers: string) => `
system Shop {
  roles { agent clerk }
  user { id: string  tenantId: string  role: string }
  subdomain Sales {
    tenancy using Org
    context Orders has handlers {
      aggregate Org is optimisticallyConcurrent { name: string }
      aggregate Order is tenantOwned, optimisticallyConcurrent has crud {
        code: string
        closed: bool = false
        operation close() requires currentUser.role == agent when not closed { closed := true }
      }
      policy { read Order requires currentUser.role == clerk }
      ${handlers}
    }
  }
  api ShopApi has routes(of: Sales) {
    route POST "/orders/{id}/close_twice" send Orders.CloseTwice
  }
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable d { platform: node contexts: [Orders] dataSources: [ordersState] serves: ShopApi port: 3000 }
}
`;

const AUTHORED = `
      command CloseTwice { id: Order id }
      commandHandler CloseTwice(cmd: CloseTwice) {
        let o = Orders.get(cmd.id)
        o.close()
        o.close()
      }`;

async function load() {
  const loom = await buildLoomModel(withPlurals(MODEL(AUTHORED)));
  const sys = theSystem(loom) as SystemIR;
  const d = sys.deployables.find((x) => x.name === "d")!;
  const contexts: BoundedContextIR[] = sys.subdomains
    .flatMap((s) => s.contexts)
    .filter((c) => d.contextNames.includes(c.name));
  const ctx = contexts.find((c) => c.name === "Orders")!;
  const surface = entrySurface({ deployable: d, contexts, sys });
  const at = (method: string, path: string): Entry => {
    const e = httpEntries(surface).find(
      (x) => x.trigger.method === method && x.trigger.path === path,
    );
    if (!e) throw new Error(`no ${method} ${path}`);
    return e;
  };
  const handler = (name: string) =>
    [...ctx.commandHandlers, ...ctx.queryHandlers].find((h) => h.name === name)!;
  return { ctx, at, handler };
}

describe("handlerAction", () => {
  it("names the action each scaffolded handler body runs", async () => {
    const { ctx, handler } = await load();
    const kind = (name: string) => {
      const a = handlerAction(handler(name), ctx);
      return a && { kind: a.kind, op: "operation" in a ? a.operation.name : undefined };
    };
    expect(kind("CreateOrder")).toEqual({ kind: "create", op: undefined });
    expect(kind("GetOrderById")).toEqual({ kind: "getById", op: undefined });
    expect(kind("CloseOrder")).toEqual({ kind: "operation", op: "close" });
    expect(kind("canCloseOrder")).toEqual({ kind: "gateProbe", op: "close" });
    expect(kind("DestroyOrder")).toEqual({ kind: "destroy", op: undefined });
  });

  it("names no action for a body that does more than one", async () => {
    const { ctx, handler } = await load();
    expect(handlerAction(handler("CloseTwice"), ctx)).toBeUndefined();
  });
});

describe("a route into an action handler is that action's entry", () => {
  it("runs the operation's `requires` on the requires rung, in the aggregate's tenancy stance", async () => {
    const { at } = await load();
    const e = at("post", "/api/orders/{id}/close");
    expect(e.kind).toBe("operation");
    expect(e.tenancy).toBe("tenantOwned");
    expect(e.owner).toMatchObject({ aggregate: "Order", operation: "close" });
    expect(e.ladder.some((r) => r.step === "requires")).toBe(true);
    expect(e.ladder.some((r) => r.step === "domain")).toBe(false);
  });

  it("puts the row's read gate ahead of the write gates of a write, as the by-id read has it", async () => {
    const { at, handler } = await load();
    // The read policy, then the operation's own `requires`.
    expect(at("post", "/api/orders/{id}/close").gates).toHaveLength(2);
    expect(at("post", "/api/orders/{id}/close").ladder.map((r) => r.step)).toEqual([
      "read",
      "load",
      "requires",
      "version",
      "when",
    ]);
    expect(at("post", "/api/orders/{id}/close").ladder[0]).toMatchObject({
      step: "read",
      source: "find byId",
    });
    // A destroy carries the read policy and no gate of its own.
    expect(at("delete", "/api/orders/{id}").gates).toHaveLength(1);
    expect(at("delete", "/api/orders/{id}").ladder.map((r) => r.step)).toEqual([
      "read",
      "load",
      "version",
    ]);
    // The handler body itself holds no gate: the plan puts the read gate ahead of its load.
    expect(handler("DestroyOrder").statements.some((s) => s.kind === "requires")).toBe(false);
    // The by-id read keeps the read policy.
    expect(at("get", "/api/orders/{id}").gates).toHaveLength(1);
  });

  it("reads the by-id row in the aggregate's tenancy stance", async () => {
    const { at } = await load();
    expect(at("get", "/api/orders/{id}")).toMatchObject({
      kind: "getById",
      tenancy: "tenantOwned",
    });
    expect(at("delete", "/api/orders/{id}")).toMatchObject({ kind: "destroy" });
    expect(at("post", "/api/orders")).toMatchObject({ kind: "create" });
  });

  it("keeps an authored body that is no single action an explicit route", async () => {
    const { at } = await load();
    expect(at("post", "/api/orders/{id}/close_twice")).toMatchObject({
      kind: "explicitRoute",
      tenancy: "callerTenant",
    });
  });
});
