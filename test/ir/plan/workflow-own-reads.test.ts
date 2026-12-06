// `ownCopyAggregates` names the repositories a plain workflow body reads
// through its own copies: those of the aggregates it changes.  A
// `transactional` body reads its own writes from its held transaction and
// needs none.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ownCopyAggregates, readsAfterDelete } from "../../../src/ir/plan/index.js";
import { commandWorkflowsOf } from "../../../src/ir/util/workflow-command-route.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

async function contextsOf(fixture: string) {
  const text = readFileSync(`test/fixtures/corpus/${fixture}.ddd`, "utf8").replaceAll(
    "__PLATFORM__",
    "node",
  );
  return enrichedContexts(await buildLoomModel(text));
}

async function copiesOf(fixture: string) {
  const text = readFileSync(`test/fixtures/corpus/${fixture}.ddd`, "utf8").replaceAll(
    "__PLATFORM__",
    "node",
  );
  const out: Record<string, string[]> = {};
  for (const ctx of enrichedContexts(await buildLoomModel(text)))
    for (const wf of commandWorkflowsOf(ctx)) out[wf.name] = [...ownCopyAggregates(wf, ctx)].sort();
  return out;
}

describe("ownCopyAggregates", () => {
  it("names the aggregates a plain body changes: an operation call, a create, a delete", async () => {
    const c = await copiesOf("workflow-reads-own-writes");
    expect(c).toEqual({
      ReadTwice: ["Order"],
      ReadNoteTwice: ["Note"],
      TouchThenList: ["Order"],
      CreateThenRead: ["Order"],
    });
  });

  it("names none for a transactional body, which reads its own writes from its transaction", async () => {
    const c = await copiesOf("workflow-end-commit");
    expect(c.BumpThenFail).toEqual(["Counter", "Order"]);
    expect(c.BumpThenFailAtomically).toEqual([]);
  });
});

describe("readsAfterDelete", () => {
  it("names the aggregate a plain body reads after removing one of its rows", async () => {
    for (const ctx of await contextsOf("workflow-reads-after-delete"))
      for (const wf of commandWorkflowsOf(ctx))
        expect([wf.name, readsAfterDelete(wf, ctx)]).toEqual(["DeleteThenRead", ["Order"]]);
  });

  it("names none where the body never removes before it reads", async () => {
    for (const ctx of await contextsOf("workflow-reads-own-writes"))
      for (const wf of commandWorkflowsOf(ctx)) expect(readsAfterDelete(wf, ctx)).toEqual([]);
  });
});
