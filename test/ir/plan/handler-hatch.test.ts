// D-HATCH-CONTRACT: the plan fact every backend's hand-written-handler wrapper
// renders — the `(record, ctx)` contract, what `ctx` reaches, and the ordered
// wrapper steps, the gate step first.  The gate list is empty until a handler
// can declare a gate; the step is in the list all the same.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { type HatchHost, handlerHatch } from "../../../src/ir/plan/index.js";
import type { DeployableIR, SystemIR } from "../../../src/ir/types/loom-ir.js";
import { parseString } from "../../_helpers/parse.js";

const SRC = `
system S {
  subdomain M { context C {
    event Placed { order: Order id }
    command Place { code: string }
    query Quote { sku: string }
    command Poke { code: string }
    aggregate Order with crudish { code: string }
    repository Orders for Order
    extern commandHandler PlaceOrder(cmd: Place): Order id;
    extern queryHandler GetQuote(q: Quote): string;
    extern commandHandler Bump(n: int, note: string);
    commandHandler Touch(cmd: Poke) { }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000 }
}`;

async function load() {
  const { model } = await parseString(SRC, { validate: false });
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
      principal: false,
    });
  });

  it("the caller is on ctx exactly when the hosting deployable requires sign-in", async () => {
    const { ctx, cmd } = await load();
    const h = cmd("PlaceOrder");
    const user = {} as NonNullable<SystemIR["user"]>;
    const host = (required: boolean, withUser: boolean): HatchHost => ({
      deployable: { auth: { required } } as unknown as DeployableIR,
      sys: { user: withUser ? user : undefined },
    });
    expect(handlerHatch(h, ctx, host(true, true))!.ctx.principal).toBe(true);
    expect(handlerHatch(h, ctx, host(true, false))!.ctx.principal).toBe(false);
    expect(handlerHatch(h, ctx, host(false, true))!.ctx.principal).toBe(false);
  });
});
