// The names a context's bodies resolve against for the label flow, with the
// handler each record they send reaches (`src/ir/enrich/mask-scope.ts`).

import {
  type MaskScope,
  type MaskScopeOptions,
  namesScope,
  type SentUnit,
} from "../enrich/mask-scope.js";
import type { BoundedContextIR } from "../types/loom-ir.js";
import { sentHandler } from "./route-handler.js";
import { startHandler, workflowStartFor } from "./workflow-start.js";

export { type Hides, homesOf, type MaskScope } from "../enrich/mask-scope.js";

const sent: SentUnit = (ctx, record) => {
  const start = workflowStartFor(ctx, record);
  return start ? startHandler(start) : sentHandler(ctx, record)?.handler;
};

/** The scope of `ctx`'s bodies (`namesScope`). */
export const maskScope = (
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  opts: MaskScopeOptions = {},
): MaskScope => namesScope(ctx, contexts, { ...opts, sent });
