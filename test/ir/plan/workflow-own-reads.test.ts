// A workflow body changes aggregates only through the commands it sends, and a
// sent handler's writes are in the body's transaction, so the body keeps no
// copies of its own (`ownCopyAggregates`) and reads no row it removed itself
// (`readsAfterDelete`).

import { describe, expect, it } from "vitest";
import { ownCopyAggregates, readsAfterDelete } from "../../../src/ir/plan/index.js";
import { commandWorkflowsOf } from "../../../src/ir/util/workflow-command-route.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";

describe("a workflow body that changes aggregates through sends", () => {
  it.each([
    "workflow-reads-own-writes",
    "workflow-end-commit",
    "workflow-reads-after-delete",
  ])("%s keeps no copies and reads nothing it removed", async (fixture) => {
    const contexts = enrichedContexts(await buildLoomModel(corpusSourceFor(fixture, "node")));
    const workflows = contexts.flatMap((ctx) => commandWorkflowsOf(ctx).map((wf) => ({ ctx, wf })));
    expect(workflows.length).toBeGreaterThan(0);
    for (const { ctx, wf } of workflows) {
      expect([wf.name, [...ownCopyAggregates(wf, ctx)]]).toEqual([wf.name, []]);
      expect([wf.name, readsAfterDelete(wf, ctx)]).toEqual([wf.name, []]);
    }
  });
});
