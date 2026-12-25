// The read gates a workflow's and a projection's declaration carries, for the
// conformance sweep, which may not import `../plan/`
// (`test/conformance/sweep.test.ts`) and so judges a generated server against
// the model's own declarations.  A generator renders the plan's ladders
// (`instanceLadder`, `projectionLadder`) and imports nothing from here
// (`test/system/entry-ladder-census.test.ts`).

import type { ExprIR, ProjectionIR, WorkflowIR } from "../types/loom-ir.js";
import { loweredProjectionQuery, loweredWorkflow } from "../types/lowered.js";

/** The gate of the workflow's instance reads, when it declares one. */
export function declaredInstanceReadGates(wf: WorkflowIR): ExprIR[] {
  const gate = loweredWorkflow(wf).instanceReadGate;
  return gate ? [gate] : [];
}

/** The gate of the projection's reads, when it declares one. */
export function declaredProjectionReadGates(p: ProjectionIR): ExprIR[] {
  const gate = p.query && loweredProjectionQuery(p.query).requires;
  return gate ? [gate] : [];
}
