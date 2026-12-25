import { describe, expect, it } from "vitest";
import type { WorkflowIR } from "../../../src/ir/types/loom-ir.js";
import { workflowCorrWireField } from "../../../src/ir/util/workflow-instances.js";

// The correlation field of an observable workflow — the row every backend's
// `/instances/{id}` route reads.

const idType = (targetName = "Order") => ({ kind: "id", targetName });
const field = (name: string) => ({ name, type: idType(), optional: false });

const wf = (over: object): WorkflowIR => ({ name: "Fulfil", ...over }) as unknown as WorkflowIR;

describe("workflowCorrWireField — the path key of an instance", () => {
  it("picks the correlation field out of the state, whatever its position", () => {
    // Selection is by name, not by index: a workflow may declare another id
    // before its correlation.
    const got = workflowCorrWireField(
      wf({ correlationField: "orderId", stateFields: [field("customer"), field("orderId")] }),
    );
    expect(got).toMatchObject({ name: "orderId", source: "id", type: idType() });
  });

  it("answers it when the instance's record leaves the key out", () => {
    const got = workflowCorrWireField(
      wf({ correlationField: "orderId", stateFields: [field("orderId")], instanceWireShape: [] }),
    );
    expect(got.name).toBe("orderId");
  });

  it("THROWS, naming the workflow, when the state has no such field", () => {
    // Every observable workflow has one by construction, so the absence is a
    // pipeline bug — loud beats a silently wrong path param.
    expect(() =>
      workflowCorrWireField(wf({ correlationField: "orderId", stateFields: [field("status")] })),
    ).toThrow(/'Fulfil'/);
    expect(() => workflowCorrWireField(wf({ correlationField: "orderId" }))).toThrow(/'Fulfil'/);
  });
});
