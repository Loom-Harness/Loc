// D-HATCH-CONTRACT: the plan fact every backend's hand-written-handler wrapper
// renders — the `(record, ctx)` contract, what `ctx` reaches, and the ordered
// wrapper steps, the gate step first, filled from the handler's gates-only
// body.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { type HatchHost, handlerHatch } from "../../../src/ir/plan/index.js";
import type { DeployableIR, SystemIR } from "../../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
system S {
  subdomain M { context C has handlers {
    event Placed { order: Order id }
    command Place { code: string }
    query Quote { sku: string }
    command Poke { code: string }
    aggregate Order is optimisticallyConcurrent, has crud { code: string }
    commandHandler PlaceOrder(cmd: Place): Order id extern;
    queryHandler GetQuote(q: Quote): string extern;
    command Bump { n: int  note: string }
    commandHandler Bump(cmd: Bump) extern;
    command Gated { code: string }
    commandHandler Gated(cmd: Gated) extern requires cmd.code != "" requires true;
    error OutOfStock { code: string }
    error Closed { code: string }
    command Reserve { code: string }
    commandHandler Reserve(cmd: Reserve): Order id or OutOfStock or Closed extern;
    commandHandler Touch(cmd: Poke) { }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none
}
}`;

async function load() {
  const { model } = await parseString(withPlurals(SRC), { validate: false });
  const ctx = enrichLoomModel(lowerModel(model)).systems[0]!.subdomains[0]!.contexts[0]!;
  const cmd = (n: string) => ctx.commandHandlers.find((h) => h.name === n)!;
  const qry = (n: string) => (ctx.queryHandlers ?? []).find((h) => h.name === n)!;
  return { ctx, cmd, qry };
}

describe("handlerHatch", () => {
  it("is undefined for a handler with a DSL body", async () => {
    const { ctx, cmd } = await load();
    expect(handlerHatch(cmd("Touch"), ctx, undefined)).toBeUndefined();
  });

  it("a hand-written command handler: gates, then its unit of work, the call, commit, events", async () => {
    const { ctx, cmd } = await load();
    const hatch = handlerHatch(cmd("PlaceOrder"), ctx, undefined)!;
    expect(hatch.owner).toBe("C.PlaceOrder");
    expect(hatch.role).toBe("command");
    expect(hatch.steps.map((s) => s.kind)).toEqual([
      "gates",
      "unit-of-work",
      "call",
      "commit",
      "events",
    ]);
    expect(hatch.steps[0]).toEqual({ kind: "gates", gates: [] });
    expect(hatch.steps[1]).toEqual({
      kind: "unit-of-work",
      transaction: { holdsTransaction: true },
    });
    expect(hatch.unimplemented).toEqual({ status: 501 });
    expect(hatch.record?.record).toBe("Place");
    expect(hatch.request).toMatchObject({ kind: "record", param: { name: "cmd" } });
  });

  it("the gate step lists the gates-only body's `requires`, in order", async () => {
    const { ctx, cmd } = await load();
    const step = handlerHatch(cmd("Gated"), ctx, undefined)!.steps[0]!;
    expect(step.kind).toBe("gates");
    const gates = step.kind === "gates" ? step.gates : [];
    expect(gates.map((g) => g.kind)).toEqual(["requires", "requires"]);
    expect(gates[0]?.expr).toMatchObject({ kind: "binary", op: "!=" });
    expect(gates[1]?.expr).toMatchObject({ kind: "literal" });
  });

  it("the call step names a `T or E` result's error variants, and nothing otherwise", async () => {
    const { ctx, cmd } = await load();
    const call = (n: string) => handlerHatch(cmd(n), ctx, undefined)!.steps[2];
    expect(call("Reserve")).toEqual({ kind: "call", declaredErrors: ["OutOfStock", "Closed"] });
    expect(call("PlaceOrder")).toEqual({ kind: "call", declaredErrors: [] });
  });

  it("a handler declaring plain parameters receives them as one object", async () => {
    const { ctx, cmd } = await load();
    const hatch = handlerHatch(cmd("Bump"), ctx, undefined)!;
    expect(hatch.request.kind).toBe("params");
    expect(hatch.request.kind === "params" && hatch.request.params.map((p) => p.name)).toEqual([
      "n",
      "note",
    ]);
  });

  it("a hand-written query handler holds no transaction", async () => {
    const { ctx, qry } = await load();
    const hatch = handlerHatch(qry("GetQuote"), ctx, undefined)!;
    expect(hatch.role).toBe("query");
    expect(hatch.steps[1]).toEqual({
      kind: "unit-of-work",
      transaction: { holdsTransaction: false },
    });
  });

  it("ctx reaches the context's own repositories and its own events", async () => {
    const { ctx, cmd } = await load();
    expect(handlerHatch(cmd("PlaceOrder"), ctx, undefined)!.ctx).toEqual({
      repositories: [{ repoName: "Orders", aggName: "Order" }],
      events: ["Placed"],
      emit: true,
      principal: false,
      ports: [],
    });
  });

  it("the caller is on ctx exactly when the hosting deployable requires sign-in", async () => {
    const { ctx, cmd } = await load();
    const h = cmd("PlaceOrder");
    const user = {} as NonNullable<SystemIR["user"]>;
    const host = (required: boolean, withUser: boolean): HatchHost => ({
      deployable: { auth: { required } } as unknown as DeployableIR,
      sys: { user: withUser ? user : undefined, tenancy: undefined, dataSources: [] },
    });
    expect(handlerHatch(h, ctx, host(true, true))!.ctx.principal).toBe(true);
    expect(handlerHatch(h, ctx, host(true, false))!.ctx.principal).toBe(false);
    expect(handlerHatch(h, ctx, host(false, true))!.ctx.principal).toBe(false);
  });
});

// A gate on hand-written code and a declared error on a hand-written handler
// are post-freeze constructs: node renders them, every frozen backend refuses
// them.
describe("hand-written code's gates and declared errors on the frozen backends", () => {
  const gated = (platform: string) => `
system S {
  subdomain M { context C {
    aggregate Order has crud {
      code: string
      operation ship() extern requires true { precondition code != "" }
      operation hold() extern { precondition code != "" }
    }
    error OutOfStock { code: string }
    command PlaceOrder { code: string }
    commandHandler PlaceOrder(cmd: PlaceOrder): Order id extern requires true;
    command Plain { code: string }
    commandHandler Plain(cmd: Plain): Order id extern;
    command Reserve { code: string }
    commandHandler Reserve(cmd: Reserve): Order id or OutOfStock extern;
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: ${platform}, contexts: [C], dataSources: [st], port: 3000, serves: none }
}`;
  const frozen = async (platform: string) => {
    const { model } = await parseString(withPlurals(gated(platform)), { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.code === "loom.target-frozen-unsupported")
      .map((d) => d.source);
  };

  it("is silent on node", async () => {
    expect(await frozen("node")).toEqual([]);
  });

  it.each([
    "dotnet",
    "java",
    "python",
    "elixir",
  ])("refuses each gated hatch and each declared error on %s", async (p) => {
    expect((await frozen(p)).sort()).toEqual([
      "C/Order.ship",
      "C/handler/PlaceOrder",
      "C/handler/Reserve",
    ]);
  });
});
