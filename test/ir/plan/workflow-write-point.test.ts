// `workflowWritePoint` is the one point where a workflow's command body
// writes: its state row, every aggregate change and its durable emits' outbox
// rows commit there together, and nothing is written before it.  Pinned on
// corpus workflows that reach each shape: a body that sends commands (opened at
// the first send), a `transactional` twin (held), a body that asks a query first (opened at the command), and a durable `emit` (its outbox row in the write).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { workflowPostBody, workflowWritePoint } from "../../../src/ir/plan/index.js";
import { commandWorkflowsOf } from "../../../src/ir/util/workflow-command-route.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

async function contextsOf(fixture: string) {
  const text = readFileSync(`test/fixtures/corpus/${fixture}.ddd`, "utf8").replaceAll(
    "__PLATFORM__",
    "node",
  );
  return enrichedContexts(await buildLoomModel(text));
}

async function pointsOf(fixture: string) {
  const out: Record<string, ReturnType<typeof workflowWritePoint>> = {};
  for (const ctx of await contextsOf(fixture)) {
    for (const wf of commandWorkflowsOf(ctx)) {
      out[`${ctx.name}.${wf.name}`] = workflowWritePoint(wf, ctx);
    }
  }
  return out;
}

const kinds = (p: { steps: readonly { kind: string }[] } | undefined) =>
  p?.steps.map((s) => s.kind);

describe("workflowWritePoint", () => {
  it("opens the transaction at the first send, inside a branch too; the transactional twin holds it from the start", async () => {
    const p = await pointsOf("workflow-end-commit");
    expect(p["Shop.BumpThenFail"]).toMatchObject({ transaction: "from-send", stages: false });
    expect(p["Shop.BumpThenFailAtomically"]).toMatchObject({ transaction: "held", stages: false });
    for (const name of ["Shop.BumpThenFail", "Shop.BumpThenFailAtomically"])
      expect(kinds(p[name])).toEqual(["commit", "aggregate-events-flush"]);
  });

  it("a transactional body that only sends holds its transaction; one that asks a query first opens it at the command", async () => {
    const p = await pointsOf("workflow-send");
    expect(p["Ledger.SendFails"]).toMatchObject({ transaction: "held", stages: false });
    expect(kinds(p["Ledger.TxOk"])).toEqual(["commit", "aggregate-events-flush"]);
    expect(p["Ledger.Doubled"]).toMatchObject({ transaction: "from-send", opensAt: 1 });
  });

  it("opens at the first command send of a stateless body that says no `transactional`", async () => {
    const p = await pointsOf("workflow-block-transaction");
    expect(p["Ledger.Settle"]).toMatchObject({ transaction: "from-send", opensAt: 1 });
    // Sends nothing and keeps nothing.
    expect(p["Ledger.Quote"]?.transaction).toBe("end");
    // Both keep a state row, one with sends after its reads and one without.
    expect(p["Ledger.Pair"]?.transaction).toBe("held");
    expect(p["Ledger.Open"]?.transaction).toBe("held");
    expect(p["Ledger.Transfer"]).toMatchObject({ transaction: "held", level: "serializable" });
  });

  it("holds the transaction from the load of a workflow that keeps a state row, without a level", async () => {
    const p = await pointsOf("workflow-create-state");
    const stateful = Object.values(p).filter((wp) => kinds(wp)?.includes("state-row-save"));
    expect(stateful.length).toBeGreaterThan(0);
    for (const wp of stateful) {
      expect(wp).toMatchObject({ transaction: "held", stages: false });
      expect(wp.level).toBeUndefined();
    }
  });

  it("writes a durable emit's outbox row inside the transaction, whether or not the workflow is transactional", async () => {
    const out: string[][] = [];
    for (const ctx of await contextsOf("channels-broker-workflow")) {
      for (const wf of commandWorkflowsOf(ctx)) {
        const wp = workflowWritePoint(wf, ctx);
        if (kinds(wp)?.includes("emit-dispatch")) out.push(kinds(wp) ?? []);
      }
    }
    expect(out.length).toBeGreaterThan(0);
    for (const k of out) {
      expect(k).toContain("durable-capture");
      expect(k.indexOf("durable-capture")).toBeLessThan(k.indexOf("commit"));
    }
  });

  it("is the legacy post-body plus the staged writes for a held body", async () => {
    for (const fixture of [
      "workflow-end-commit",
      "workflow-expected-failure",
      "saga-durable-cross-context",
    ]) {
      for (const ctx of await contextsOf(fixture)) {
        for (const wf of commandWorkflowsOf(ctx)) {
          const wp = workflowWritePoint(wf, ctx);
          if (wp.transaction === "held") expect(wp.steps).toEqual(workflowPostBody(wf, ctx));
        }
      }
    }
  });
});
