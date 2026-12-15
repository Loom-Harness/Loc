// D-WORKFLOW-STEPS — `workflowRun` is the run a workflow's command body keeps when it commits
// more than once: its recorded steps, the values each undo saves, and where a
// change between steps is refused (row 668).  The run table exists exactly
// where a workflow keeps a run.  Pinned on the corpus fixture that reaches
// every step shape (`workflow-send-steps`) and on `workflow-runs`.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  changesBetweenSteps,
  contextKeepsRuns,
  workflowRun,
} from "../../../src/ir/plan/workflow-run.js";
import { commandWorkflowsOf } from "../../../src/ir/util/workflow-command-route.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

async function contextsOf(text: string) {
  return enrichedContexts(await buildLoomModel(text.replaceAll("__PLATFORM__", "node")));
}

const fixture = (path: string) => readFileSync(path, "utf8");

describe("workflowRun", () => {
  it("keeps a run for a body whose steps commit on their own, none for a transactional one or a query send", async () => {
    const contexts = await contextsOf(fixture("test/fixtures/corpus/workflow-send-steps.ddd"));
    const runs: Record<string, string[] | undefined> = {};
    for (const ctx of contexts)
      for (const wf of commandWorkflowsOf(ctx))
        runs[wf.name] = workflowRun(wf, ctx, contexts)?.steps.map((s) => `${s.form}:${s.name}`);
    expect(runs).toEqual({
      LoneThenFail: ["send:Credit", "send:Credit"],
      LoneFails: ["send:Credit"],
      BlockOk: ["block:pay"],
      BlockFails: ["block:pay"],
      TxFails: undefined,
      TxOk: undefined,
      Tolerant: undefined,
      Doubled: undefined,
      Undoable: ["block:first", "block:second", "block:keep", "block:boom"],
    });
  });

  it("saves what each undo reads from before its step", async () => {
    const contexts = await contextsOf(fixture("test/behavioral/workflow-runs.ddd"));
    const ctx = contexts[0]!;
    const pay = commandWorkflowsOf(ctx).find((w) => w.name === "Pay")!;
    const run = workflowRun(pay, ctx, contexts)!;
    expect(
      run.steps.map((s) => [
        s.name,
        s.compensation,
        s.undoInputs.map((i) => `${i.source}:${i.name}`),
      ]),
    ).toEqual([
      ["first", "undo", ["param:acct"]],
      ["second", "undo", ["param:acct"]],
      ["third", "final", []],
    ]);
    expect(run.onCrash).toBe("undo");
  });

  it("finds a change between steps, not one before the first step or inside a step", async () => {
    const contexts = await contextsOf(`
system S {
  subdomain M {
    context C {
      aggregate Account with crudish {
        bal: int
        operation credit(n: int) { bal := bal + n }
      }
      repository Accounts for Account { }
      command Credit { acct: Account id, n: int }
      commandHandler CreditHandler(cmd: Credit) {
        let a = Accounts.get(cmd.acct)
        a.credit(cmd.n)
      }
      workflow W {
        create(acct: Account id) {
          let before = Accounts.get(acct)
          before.credit(1)
          send Credit { acct: acct, n: 1 }
          step inside {
            let a = Accounts.get(acct)
            a.credit(2)
          } final
          let after = Accounts.get(acct)
          after.credit(3)
        }
      }
    }
  }
  storage pg { type: postgres }
  resource cs { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [cs], port: 3000   serves: none
}
}`);
    const ctx = contexts[0]!;
    const w = commandWorkflowsOf(ctx).find((x) => x.name === "W")!;
    const changes = changesBetweenSteps(w, ctx, contexts);
    expect(changes.map((c) => (c.kind === "op-call" ? `${c.target}.${c.op}` : c.kind))).toEqual([
      "after.credit",
    ]);
  });
});

describe("the run table", () => {
  it("exists exactly where a workflow keeps a run", async () => {
    const contexts = await contextsOf(fixture("test/fixtures/corpus/workflow-send-steps.ddd"));
    expect(contexts.map((c) => contextKeepsRuns(c, contexts))).toEqual([true]);
    const files = await generateSystemFiles(
      fixture("test/fixtures/corpus/workflow-send-steps.ddd").replaceAll("__PLATFORM__", "node"),
    );
    const ddl = [...files.entries()]
      .filter(([p]) => /migrat/i.test(p))
      .map(([, c]) => c)
      .join("\n");
    expect(ddl).toContain('CREATE TABLE "d"."__workflow_run"');
    const none = await generateSystemFiles(
      fixture("test/fixtures/corpus/workflow-end-commit.ddd").replaceAll("__PLATFORM__", "node"),
    );
    const noneDdl = [...none.entries()]
      .filter(([p]) => /migrat/i.test(p))
      .map(([, c]) => c)
      .join("\n");
    expect(noneDdl).not.toContain("_workflow_run");
  });
});
