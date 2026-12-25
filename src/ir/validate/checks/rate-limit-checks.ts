// A `rateLimited(…)` clause no request can reach counts nothing.
//
// A request is counted where it enters: at the handler or workflow create a
// route reaches (`src/ir/plan/rate-limit.ts`).  A handler reached only by
// `send`, and an operation no routed handler calls, never count, so the clause
// is a promise nothing keeps.  A page calls a route and a timer emits an event,
// so neither is a way in of its own.

import { diagMessage } from "../../../diagnostics/messages.js";
import { entryLimits } from "../../plan/rate-limit.js";
import { resolveRoute } from "../../plan/route-handler.js";
import type { DeclaredSystemIR } from "../../types/loom-ir.js";
import { emitsCommandRoute } from "../../util/workflow-command-route.js";
import { facadeCreate } from "../../util/workflow-own-state.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateRateLimitReach(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  const counted = new Set<string>();
  for (const route of sys.apis.flatMap((a) => a.routes)) {
    const hit = resolveRoute(route, contexts);
    if (hit) for (const l of entryLimits(hit.routed.handler, hit.context)) counted.add(l.bucket);
  }
  const report = (what: string, source: string): void => {
    diags.push({
      severity: "warning",
      code: "loom.rate-limit-never-counted",
      message: diagMessage("loom.rate-limit-never-counted", { what }),
      source,
    });
  };
  for (const ctx of contexts) {
    for (const h of [...ctx.commandHandlers, ...(ctx.queryHandlers ?? [])])
      if (h.rateLimit && !counted.has(h.rateLimit.bucket))
        report(`handler '${h.name}'`, `${ctx.name}/${h.name}`);
    for (const wf of ctx.workflows)
      for (const c of wf.creates) {
        // The workflow's own command route is a way in.
        if (!c.rateLimit || counted.has(c.rateLimit.bucket)) continue;
        if (c === facadeCreate(wf) && emitsCommandRoute(wf)) continue;
        report(`workflow '${wf.name}'`, `${ctx.name}/${wf.name}`);
      }
    for (const agg of ctx.aggregates) {
      const shared = `${ctx.name}.${agg.name}`;
      const seen = new Set<string>();
      for (const op of agg.operations) {
        const bucket = op.rateLimit?.bucket;
        if (bucket === undefined || counted.has(bucket) || seen.has(bucket)) continue;
        seen.add(bucket);
        if (bucket === shared) report(`aggregate '${agg.name}'`, `${ctx.name}/${agg.name}`);
        else report(`operation '${agg.name}.${op.name}'`, `${ctx.name}/${agg.name}/${op.name}`);
      }
    }
  }
}
