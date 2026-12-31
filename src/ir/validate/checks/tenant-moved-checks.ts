// `loom.tenant-moved`: a body gives a stored row another tenant.  The create stamps
// the tenant, and every later write names the row together with the tenant it was
// loaded under, so a row that says another one is not written.  The rows below it and
// the references to it carry the same tenant.
//
// The operating tenant is the row's own only as the row is created, so only a
// `stamp onCreate` may name it: with a write share, the one who writes a row later may
// work in another tenant.  A create's own assignment is
// `loom.create-param-overwritten`.

import { diagMessage } from "../../../diagnostics/messages.js";
import { PRINCIPAL_OPERATING_TENANT } from "../../../util/principal.js";
import type { BoundedContextIR, ExprIR } from "../../types/loom-ir.js";
import type { OriginRef } from "../../types/origin.js";
import { type Body, eachContextBody } from "../../util/bodies.js";
import { tenantField } from "../../util/tenant-field.js";
import { walkStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

const isCurrentTenant = (e: ExprIR): boolean =>
  e.kind === "member" &&
  e.member === PRINCIPAL_OPERATING_TENANT &&
  e.receiver.kind === "ref" &&
  e.receiver.refKind === "current-user";

/** The values a body gives the member `field` of its aggregate's row. */
function valuesGiven(body: Body, field: string): ExprIR[] {
  if (body.form === "expr")
    return body.kind === "stamp"
      ? body.decl.assignments
          .filter((a) => a.field === field && a.value === body.expr)
          .map((a) => a.value)
      : [];
  if (body.form !== "stmts") return [];
  const out: ExprIR[] = [];
  for (const top of body.stmts) {
    walkStmtsDeep(top, (s) => {
      if (s.kind === "assign" && s.target.segments.length === 1 && s.target.segments[0] === field)
        out.push(s.value);
    });
  }
  return out;
}

export function validateTenantMoves(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  eachContextBody(
    ctx,
    {
      workflow: "a workflow assigns its own state, never a row's field",
      create: "loom.create-param-overwritten refuses it",
      "part-operation": "a part's member of that name is its own",
    },
    (body) => {
      const agg = body.aggregate;
      const field = agg && tenantField(agg);
      if (!field) return;
      for (const value of valuesGiven(body, field.name)) {
        const created = body.kind === "stamp" && body.decl.event === "create";
        if (created && isCurrentTenant(value)) continue;
        diags.push({
          severity: "error",
          code: "loom.tenant-moved",
          message:
            body.kind === "stamp"
              ? diagMessage("loom.tenant-moved#stamp", {
                  agg: agg.name,
                  field: field.name,
                  event: body.decl.event === "create" ? "onCreate" : "onUpdate",
                })
              : diagMessage("loom.tenant-moved", {
                  agg: agg.name,
                  body: `${body.kind} '${body.member ?? ""}'`,
                  field: field.name,
                }),
          source: body.source,
          origin: (body.decl as { origin?: OriginRef }).origin ?? agg.origin,
        });
      }
    },
  );
}
