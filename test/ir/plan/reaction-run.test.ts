// A reactor that asks another deployable keeps a run that resumes forward
// (`reactionRun`, rows 223 and 665): its segments, the values each saves and
// what the sweep's claim does with it.  The runtime half (a crash after a
// committed segment resumed by the sweep at its position) is
// test/behavioral/api-call-steps.mjs.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { systemTablesOf } from "../../../src/ir/plan/system-tables.js";
import {
  reactionRun,
  reactionRunGaps,
  resumePosition,
  runClaimSql,
  runOnCrash,
} from "../../../src/ir/plan/workflow-run.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const SOURCE = readFileSync("test/behavioral/api-call-steps.ddd", "utf8");

async function shippingOf(source: string) {
  const model = await buildLoomModel(source);
  const sys = model.systems[0]!;
  return sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === "Shipping")!;
}

const REACTOR = (body: string, state = "") => `
      workflow fulfil {
        ${state}
        on(e: ShipmentRequested) {
${body}
        }
      }`;

function withReactor(body: string, state = ""): string {
  return SOURCE.replace(
    / {6}workflow fulfil \{[\s\S]*?\n {6}\}\n {6}\/\/ The call creates/,
    `${REACTOR(body, state)}\n      // The call creates`,
  );
}

describe("reaction run plan", () => {
  it("splits the body at each call; each segment saves what a later one reads", async () => {
    const ctx = await shippingOf(SOURCE);
    const wf = ctx.workflows.find((w) => w.name === "fulfil")!;
    const run = reactionRun(wf, "ShipmentRequested", "e", ctx)!;
    expect(run.handler).toBe("on:ShipmentRequested");
    expect(run.onCrash).toBe("resume");
    expect(
      run.segments.map((s) => ({
        name: s.name,
        position: s.call?.position,
        inputs: s.inputs.map((v) => v.name),
        saves: s.saves.map((v) => v.name),
        rows: s.rowSaves.map((r) => r.name),
      })),
    ).toEqual([
      { name: "on:ShipmentRequested", position: undefined, inputs: [], saves: ["e"], rows: [] },
      { name: "orders.createOrder", position: 0, inputs: ["e"], saves: ["e", "first"], rows: [] },
      { name: "orders.createOrder", position: 1, inputs: ["e", "first"], saves: [], rows: ["s"] },
    ]);
    expect(run.values.find((v) => v.name === "first")?.answerOf?.name).toBe("orders.createOrder");
  });

  it("a command create's run is undone after a crash, a reactor's resumes forward", () => {
    expect(runOnCrash("create")).toBe("undo");
    expect(runOnCrash("on:ShipmentRequested")).toBe("resume");
    const claim = runClaimSql("$1", "$2", systemTablesOf({ name: "api", platform: "node" }));
    expect(claim).toContain("status = case when handler = 'create' then 'undoing' else status end");
    expect(claim).toContain(
      "direction = case when handler = 'create' then 'backward' else direction end",
    );
    expect(resumePosition("run.seq")).toBe("run.seq - 1");
  });

  it("refuses a call under a branch", async () => {
    const ctx = await shippingOf(
      withReactor(`          if e.code != "" {
            let first = orders.createOrder({ code: e.code, status: "Draft" })
          }`),
    );
    const wf = ctx.workflows.find((w) => w.name === "fulfil")!;
    expect(reactionRunGaps(wf, "ShipmentRequested", "e", ctx).map((g) => g.gap)).toEqual([
      "placement",
    ]);
    expect(reactionRun(wf, "ShipmentRequested", "e", ctx)).toBeUndefined();
  });

  it("refuses an aggregate read before a call and used after it", async () => {
    const ctx = await shippingOf(
      withReactor(`          let s = Shipment.create(orderCode: e.code, status: "New")
          let first = orders.createOrder({ code: s.orderCode, status: "Draft" })
          let t = Shipment.create(orderCode: s.orderCode + "-B", status: "After " + first.id)`),
    );
    const wf = ctx.workflows.find((w) => w.name === "fulfil")!;
    expect(reactionRunGaps(wf, "ShipmentRequested", "e", ctx)).toEqual([
      { gap: "aggregate-live", name: "s" },
    ]);
  });
});
