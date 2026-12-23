// ---------------------------------------------------------------------------
// Where a gated resource may be read.
//
// `policy { read jobs requires … }` gates every read verb of the resource
// (`jobs.stats()`, `files.list(prefix)`, `files.get(k)`): the gate runs ahead of
// a handler that reads it, as a leading `requires` (`bodyReadResources`,
// `src/ir/enrich/policy-read-gates.ts`).  A workflow body has no such place —
// an `on(…)` reactor runs with no caller — so a gated resource is read from a
// handler only.
//
//   loom.resource-read-gate-placement — a workflow body reads a resource its
//       context's policy gates.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { bodyReadResources } from "../../enrich/policy-read-gates.js";
import type { BoundedContextIR, WorkflowIR } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateResourceReadGates(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const gated = new Set((ctx.policyReadGates ?? []).map((g) => g.aggregate));
  if (gated.size === 0) return;
  const reads = new Map<WorkflowIR, Set<string>>();
  eachContextBody(
    ctx,
    {
      "command-handler": "a handler runs the resource's gate ahead, as a leading `requires`",
      "query-handler": "a handler runs the resource's gate ahead, as a leading `requires`",
      expr: "a resource is read by a statement, placed by `resource-op-positions`",
      stmts: "a resource read outside a workflow or handler is refused by `resource-op-positions`",
      test: "a test runs without the policy gates",
    },
    (b) => {
      if (b.form !== "workflow" || !b.workflow) return;
      const read = reads.get(b.workflow) ?? new Set<string>();
      for (const r of bodyReadResources(b.stmts)) read.add(r);
      reads.set(b.workflow, read);
    },
  );
  for (const [wf, read] of reads) {
    for (const resource of [...read].filter((r) => gated.has(r))) {
      diags.push({
        severity: "error",
        code: "loom.resource-read-gate-placement",
        message: diagMessage("loom.resource-read-gate-placement", {
          workflow: wf.name,
          resource,
        }),
        source: `${ctx.name}/${wf.name}`,
        origin: wf.origin ?? ctx.origin,
      });
    }
  }
}
