// A workflow that declares no state field keeps no instance: nothing to
// correlate, nothing to persist, nothing to read back.  Its `on(e: Event)`
// handlers are stateless reactions — each event runs the body once, in its own
// transaction, with no instance load, no `event_unrouted` outcome and no saga
// port.  Statelessness is derived from the declared shape, never stamped.
//
// Every backend's reactor emitter and every validator asks this question here;
// `test/system/workflow-stateless-census.test.ts` forbids re-deriving it from
// `correlationField` (a workflow with only non-id state is NOT stateless — it
// has state, and the correlation rules demand an id-typed key for it).

import type { WorkflowIR } from "../types/loom-ir.js";

/** True when the workflow declares no state field at all. */
export function isStatelessWorkflow(wf: Pick<WorkflowIR, "stateFields">): boolean {
  return (wf.stateFields ?? []).length === 0;
}
