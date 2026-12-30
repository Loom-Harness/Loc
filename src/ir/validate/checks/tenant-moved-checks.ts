// `loom.tenant-moved`: a body gives a stored row another tenant.  The create stamps
// the tenant, and every later write names the row together with the tenant it was
// loaded under, so a row that says another one is not written.  The rows below it and
// the references to it carry the same tenant.
//
// `tenant := currentTenant` changes nothing and stays allowed.  A create's own
// assignment is `loom.create-param-overwritten`.

import { diagMessage } from "../../../diagnostics/messages.js";
import { PRINCIPAL_OPERATING_TENANT } from "../../../util/principal.js";
import type { BoundedContextIR, ExprIR } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { tenantField } from "../../util/tenant-field.js";
import { walkStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

const isCurrentTenant = (e: ExprIR): boolean =>
  e.kind === "member" &&
  e.member === PRINCIPAL_OPERATING_TENANT &&
  e.receiver.kind === "ref" &&
  e.receiver.refKind === "current-user";

export function validateTenantMoves(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  eachContextBody(
    ctx,
    {
      expr: "an assignment is a statement",
      workflow: "a workflow assigns its own state, never a row's field",
      create: "loom.create-param-overwritten refuses it",
    },
    (body) => {
      if (body.form !== "stmts" || body.kind !== "operation" || body.alias) return;
      const agg = body.aggregate;
      const field = agg && tenantField(agg);
      if (!field) return;
      for (const top of body.stmts) {
        walkStmtsDeep(top, (s) => {
          if (s.kind !== "assign" || s.target.segments.length !== 1) return;
          if (s.target.segments[0] !== field.name || isCurrentTenant(s.value)) return;
          diags.push({
            severity: "error",
            code: "loom.tenant-moved",
            message: diagMessage("loom.tenant-moved", {
              agg: agg.name,
              operation: body.decl.name,
              field: field.name,
            }),
            source: body.source,
            origin: body.decl.origin ?? agg.origin,
          });
        });
      }
    },
  );
}
