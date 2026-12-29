// The body a record sent inside a context runs there: the handler that catches it, or the
// start of the workflow whose `create` does.

import { sentHandler } from "../plan/route-handler.js";
import { startHandler, workflowStartFor } from "../plan/workflow-start.js";
import type { BoundedContextIR, CommandHandlerIR, QueryHandlerIR } from "../types/loom-ir.js";

export function caughtRecord(
  ctx: BoundedContextIR,
  record: string,
): CommandHandlerIR | QueryHandlerIR | undefined {
  const start = workflowStartFor(ctx, record);
  return start ? startHandler(start) : sentHandler(ctx, record)?.handler;
}
