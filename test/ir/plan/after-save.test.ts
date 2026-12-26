// Where a handler body announces each write (`src/ir/plan/after-save.ts`): the
// save that follows it, wherever that save stands.  What the node backend makes
// of the answer runs in `test/behavioral/handler-history.mjs`.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { withChangeAuditAsAudited } from "../../../src/ir/plan/frozen-change-audit.js";
import { queuedAuditSubjects } from "../../../src/ir/plan/handler-audit.js";
import {
  announcementPlan,
  LIVE_SAVES,
  nestedSaves,
  observedOperation,
} from "../../../src/ir/plan/index.js";
import type {
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  WorkflowStmtIR,
} from "../../../src/ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../../src/ir/util/walk.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

let handlers: readonly CommandHandlerIR[];
let ctx: EnrichedBoundedContextIR;
beforeAll(async () => {
  const loom = await buildLoomModel(readFileSync("test/behavioral/handler-history.ddd", "utf8"));
  ctx = enrichedContexts(loom).find((c) => c.name === "Ordering")!;
  handlers = ctx.commandHandlers ?? [];
});

/** Each write of the handler with the saves it is announced after. */
function placed(name: string) {
  const h = handlers.find((x) => x.name === `${name}Handler`)!;
  const plan = announcementPlan(h.statements, h.savesAtExit, LIVE_SAVES);
  const writes: WorkflowStmtIR[] = [];
  for (const root of h.statements) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (observedOperation(st)) writes.push(st);
    });
  }
  const at = (op: string) => plan.savesOf(writes.find((w) => observedOperation(w)?.op === op)!);
  return { at, h, plan, writes };
}

describe("announcementPlan", () => {
  it("places a write after the save of its own loop body", () => {
    const { h, plan, at } = placed("ChargeAll");
    const loop = h.statements.find((s) => s.kind === "for-each")!;
    expect(at("charge")).toEqual([plan.atEnd(loop.body, "o")]);
    expect(plan.queues).toEqual([]);
  });

  it("places a write after the save of its own branch", () => {
    const { h, plan, at } = placed("ChargeMaybe");
    const branch = h.statements.find((s) => s.kind === "if")!;
    expect(at("charge")).toEqual([plan.atEnd(branch.thenBody, "o")]);
    expect(plan.atEnd(h.statements, "o")).toBeUndefined();
    expect(plan.queues).toEqual([]);
  });

  it("queues a write in a loop on a row the enclosing body saves", () => {
    const { h, plan, at } = placed("ChargeRepeatedly");
    const save = plan.atEnd(h.statements, "o");
    expect(at("charge")).toEqual([save]);
    expect(plan.queues).toEqual([save]);
  });

  it("splits a parent's writes between its early save and its last one", () => {
    const { h, plan, at, writes } = placed("OpenBatch");
    const loop = h.statements.find((s) => s.kind === "for-each")!;
    expect(plan.early(loop, "parent")?.writes).toEqual([writes[0]]);
    expect(at("charge")).toEqual([plan.atEnd(h.statements, "parent")]);
    expect(plan.atEnd(h.statements, "parent")?.writes).toEqual([writes[2]]);
  });

  it("places a call whose result can be an error only in the arms that save it", () => {
    const { h, plan, at } = placed("TryCharge");
    const match = h.statements.find((s) => s.kind === "variant-match")!;
    expect(nestedSaves(match).map((s) => s.name)).toEqual(["o"]);
    const [success, error] = match.arms;
    expect(at("tryCharge")).toEqual([plan.atEnd(success!.body, "o")]);
    expect(plan.atEnd(error!.body, "o")).toBeUndefined();
  });
});

describe("queuedAuditSubjects", () => {
  // What the frozen backends refuse: the shapes whose rows node queues, asked of
  // the context as they read it (a change-audited aggregate's operations audited).
  it.each([
    ["ChargeRepeatedly", ["o"]],
    ["ChargeAll", []],
    ["ChargeMaybe", []],
    ["OpenBatch", []],
    ["TryCharge", []],
  ])("%s queues %j", (name, subjects) => {
    const { h } = placed(name);
    expect([
      ...queuedAuditSubjects(h.statements, h.savesAtExit, withChangeAuditAsAudited(ctx)),
    ]).toEqual(subjects);
  });
});
