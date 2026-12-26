// `loom.cross-tenant-write`: a row a body read with `ignoring tenantOwned` (or
// `ignoring *`) is written outside a tenant block, or a block removes a row it
// cannot check, since no name holds it (`plan/cross-tenant-writes.ts`).
// Every body that can read is held to it: a workflow's starts and reactors
// (timers and tenant-less listeners included) and the command and query
// handlers.

import { diagMessage } from "../../../diagnostics/messages.js";
import { crossTenantWrites } from "../../plan/cross-tenant-writes.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateCrossTenantWrites(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const bodies: { where: string; source: string; statements: readonly WorkflowStmtIR[] }[] = [];
  eachContextBody(
    ctx,
    {
      expr: "a write is a statement",
      stmts: "an operation changes its own row, loaded by whoever called it",
      "workflow-primary": "the same statements as its primary create",
    },
    (body) => {
      if (body.form !== "workflow") return;
      const name = body.source.split("/")[1]!;
      const handler = body.kind === "command-handler" || body.kind === "query-handler";
      bodies.push({
        where: `${handler ? "handler" : "workflow"} '${name}'`,
        source: `${ctx.name}/${name}`,
        statements: body.stmts,
      });
    },
  );
  for (const body of bodies) {
    const reported = new Set<string>();
    for (const w of crossTenantWrites(body.statements, ctx).outside) {
      const key = `${w.row?.name ?? ""} ${w.what}`;
      if (reported.has(key)) continue;
      reported.add(key);
      const at = { source: body.source, origin: ctx.origin };
      if (w.boundOutside) {
        diags.push({
          severity: "error",
          code: "loom.cross-tenant-write",
          message: diagMessage("loom.cross-tenant-write#bound-outside", {
            where: body.where,
            what: w.what,
          }),
          ...at,
        });
        continue;
      }
      diags.push({
        severity: "error",
        code: "loom.cross-tenant-write",
        message:
          w.row === undefined
            ? diagMessage("loom.cross-tenant-write#unnamed", { where: body.where, what: w.what })
            : diagMessage("loom.cross-tenant-write", {
                where: body.where,
                what: w.what,
                row: w.row.written,
              }),
        ...at,
      });
    }
  }
}
