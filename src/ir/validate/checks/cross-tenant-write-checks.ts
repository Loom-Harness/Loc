// `loom.cross-tenant-write`: a row a body read with `ignoring tenantOwned` (or
// `ignoring *`) is written outside a tenant block (`plan/cross-tenant-writes.ts`).
// Every body that can read is held to it: a workflow's starts and reactors
// (timers and tenant-less listeners included) and the command and query
// handlers.

import { diagMessage } from "../../../diagnostics/messages.js";
import { crossTenantWrites } from "../../plan/cross-tenant-writes.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateCrossTenantWrites(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const bodies: { where: string; source: string; statements: readonly WorkflowStmtIR[] }[] = [];
  for (const wf of ctx.workflows ?? []) {
    for (const body of [...wf.creates, ...(wf.subscriptions ?? [])]) {
      bodies.push({
        where: `workflow '${wf.name}'`,
        source: `${ctx.name}/${wf.name}`,
        statements: body.statements,
      });
    }
  }
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
    bodies.push({
      where: `handler '${h.name}'`,
      source: `${ctx.name}/${h.name}`,
      statements: h.statements,
    });
  }
  for (const body of bodies) {
    const reported = new Set<string>();
    for (const w of crossTenantWrites(body.statements, ctx).outside) {
      const key = `${w.row} ${w.what}`;
      if (reported.has(key)) continue;
      reported.add(key);
      diags.push({
        severity: "error",
        code: "loom.cross-tenant-write",
        message: diagMessage("loom.cross-tenant-write", {
          where: body.where,
          what: w.what,
          row: w.row,
        }),
        source: body.source,
        origin: ctx.origin,
      });
    }
  }
}
