// `workflowWritePoint` is the one point where a workflow's command body
// writes: its state row, every aggregate change and its durable emits' outbox
// rows commit there together, and nothing is written before it.  Pinned on
// corpus workflows that reach each shape: a branch or loop that changes rows
// before the end (staged), a created parent written ahead of its children's
// loop (staged, in order), a `transactional` twin (held), a body that only
// sends (no transaction of its own), and a durable `emit` (its outbox row in
// the write).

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
  it("stages a branch's write for the one end transaction; the transactional twin holds its own", async () => {
    const p = await pointsOf("workflow-end-commit");
    expect(p["Shop.BumpThenFail"]).toMatchObject({ transaction: "end", stages: true });
    expect(kinds(p["Shop.BumpThenFail"])).toEqual([
      "staged-writes",
      "exit-saves",
      "commit",
      "aggregate-events-flush",
    ]);
    expect(p["Shop.BumpThenFailAtomically"]).toMatchObject({ transaction: "held", stages: false });
    expect(kinds(p["Shop.BumpThenFailAtomically"])).toEqual([
      "exit-saves",
      "commit",
      "aggregate-events-flush",
    ]);
  });

  it("stages a created parent ahead of the loop that writes its children", async () => {
    const p = await pointsOf("workflow-parent-first");
    const fanOut = Object.entries(p).find(([k]) => k.endsWith(".fanOut"))?.[1];
    expect(fanOut).toMatchObject({ transaction: "end", stages: true });
    expect(kinds(fanOut)?.[0]).toBe("staged-writes");
    expect(kinds(fanOut)).toContain("commit");
  });

  it("a transactional body that only sends holds its transaction; one that only asks a query holds none", async () => {
    const p = await pointsOf("workflow-send");
    expect(p["Ledger.SendFails"]).toMatchObject({ transaction: "held", stages: false });
    expect(kinds(p["Ledger.TxOk"])).toEqual(["commit", "aggregate-events-flush"]);
    expect(p["Ledger.Doubled"]?.transaction).toBe("end");
  });

  it("opens at the first command send of a body that says no `transactional`", async () => {
    const p = await pointsOf("workflow-block-transaction");
    expect(p["Ledger.Pair"]).toMatchObject({ transaction: "from-send", opensAt: 3 });
    expect(p["Ledger.Settle"]).toMatchObject({ transaction: "from-send", opensAt: 1 });
    expect(p["Ledger.Open"]?.transaction).toBe("end");
    expect(p["Ledger.Transfer"]).toMatchObject({ transaction: "held", level: "serializable" });
  });

  it("writes a durable emit's outbox row inside the end transaction, whether or not the workflow is transactional", async () => {
    const out: string[][] = [];
    for (const ctx of await contextsOf("channels-broker-workflow")) {
      for (const wf of commandWorkflowsOf(ctx)) {
        const wp = workflowWritePoint(wf, ctx);
        if (wp.transaction === "end" && kinds(wp)?.includes("emit-dispatch"))
          out.push(kinds(wp) ?? []);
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
