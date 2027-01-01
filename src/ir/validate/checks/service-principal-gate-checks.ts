// `loom.service-gate-unsatisfiable`: a block that runs as a service principal
// (`with currentUser = Booker { … }`) reaches a gate that principal can never pass.
//
// A gate is judged for whoever makes the call, so one in the block neither closes the
// entry's route nor asks its caller to sign in: it runs in the block, for the principal.
// What the principal holds is written in the model (its role and that role's grants), so
// a gate those can never satisfy would refuse every run.
//
// The gates are the block's own `requires`, the read policy of what it reads, those of
// the operations, creates and removes it calls, and those the handler of a command it
// sends runs, in this context or another.  So is the read gate of another context that a save in the block, or in
// such a handler, asks before it stores a reference to a row there: the save refuses the
// reference, though the row exists.

import { diagMessage } from "../../../diagnostics/messages.js";
import { principalIdField } from "../../../util/principal.js";
import { effectivePermissions } from "../../plan/effective-permissions.js";
import { bodyRequires, type CallDoor } from "../../plan/gate-ladder.js";
import type { BoundedContextIR, ExprIR, SystemIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import { type Body, eachContextBody, entryName } from "../../util/bodies.js";
import { type KnownPrincipal, serviceRefuses } from "../../util/row-scope.js";
import { walkStmtsRunAsDeep } from "../../util/run-as.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import {
  gateAsWritten,
  gatesInside,
  hintRefusedInside,
  type ReactorReach,
  refusedReferences,
  sentGates,
  sentStatements,
} from "./reactor-principal-checks.js";

/** The door a body's calls run at, for a body whose statements can hold the block. */
function doorOf(b: Body): CallDoor | undefined {
  switch (b.kind) {
    case "command-handler":
    case "query-handler":
      return "request";
    case "workflow-create":
      return b.decl.triggerKind === "command" ? "start" : "in-process";
    case "workflow-reactor":
      return "in-process";
    default:
      return undefined;
  }
}

function knownPrincipals(sys: SystemIR): ReadonlyMap<string, KnownPrincipal> {
  const unknown = new Set(
    [sys.user && principalIdField(sys.user), sys.tenancy?.claimField, "operatingTenant"].filter(
      (c): c is string => typeof c === "string",
    ),
  );
  const granted = effectivePermissions(sys);
  return new Map(
    (sys.servicePrincipals ?? []).map((sp) => [
      sp.name,
      {
        role: sp.role,
        grants: granted?.grants.find((r) => r.role === sp.role)?.grants ?? [],
        unknown,
      },
    ]),
  );
}

export function validateServicePrincipalGates(
  ctx: BoundedContextIR,
  sys: SystemIR | undefined,
  reach: ReactorReach,
  diags: LoomDiagnostic[],
): void {
  const known = sys ? knownPrincipals(sys) : new Map<string, KnownPrincipal>();
  if (known.size === 0) return;
  eachContextBody(ctx, {}, (b) => {
    const door = b.form === "workflow" ? doorOf(b) : undefined;
    if (b.form !== "workflow" || door === undefined) return;
    const seen = new Set<string>();
    const judge = (
      gate: { expr: ExprIR; source: string },
      service: string,
      at: { origin?: LoomDiagnostic["origin"] },
    ): void => {
      const p = known.get(service);
      const key = `${service}/${gate.source}`;
      if (!p || seen.has(key) || !serviceRefuses(gate.expr, p)) return;
      seen.add(key);
      diags.push({
        severity: "error",
        code: "loom.service-gate-unsatisfiable",
        message: diagMessage("loom.service-gate-unsatisfiable", {
          entry: entryName(b),
          principal: service,
          role: p.role,
          // A policy line is quoted whole, and it says `requires` itself.
          gate: gateAsWritten(
            /\brequires\b/.test(gate.source) ? gate.source : `requires ${gate.source}`,
          ),
        }),
        source: `${ctx.name}/${entryName(b)}`,
        origin: at.origin ?? ctx.origin,
      });
    };
    const judgeReferences = (
      s: WorkflowStmtIR,
      saver: BoundedContextIR,
      service: string,
      at: WorkflowStmtIR,
    ): void => {
      const p = known.get(service);
      if (!p) return;
      for (const r of refusedReferences(s, saver, reach, "user", (gate) =>
        serviceRefuses(gate, p),
      )) {
        const key = `${service}/${r.field}`;
        if (seen.has(key)) continue;
        seen.add(key);
        diags.push({
          severity: "error",
          code: "loom.service-gate-unsatisfiable",
          message: diagMessage("loom.service-gate-unsatisfiable#reference", {
            entry: entryName(b),
            principal: service,
            role: p.role,
            field: r.field,
            target: r.target,
            gate: gateAsWritten(r.gate),
          }),
          source: `${ctx.name}/${entryName(b)}`,
          origin: at.origin ?? ctx.origin,
        });
      }
    };
    const hint = (
      statements: readonly WorkflowStmtIR[],
      home: BoundedContextIR,
      service: string,
    ): void => {
      const p = known.get(service);
      if (!p) return;
      const refuses = (gate: ExprIR): boolean => serviceRefuses(gate, p);
      const as = { entry: entryName(b), principal: `'${service}'`, refuses };
      hintRefusedInside(statements, home, as, seen, diags);
    };
    const entry = b.kind === "query-handler" ? "query" : "command";
    for (const g of bodyRequires(b.stmts, ctx, door, entry))
      if (g.service !== undefined) judge(g, g.service, g.at);
    walkStmtsRunAsDeep(b.stmts, (s, service) => {
      if (service === undefined) return;
      judgeReferences(s, ctx, service, s);
      for (const { gate, certain } of gatesInside(s, ctx)) if (certain) judge(gate, service, s);
      hint([s], ctx, service);
      if (s.kind !== "send") return;
      const target = s.context === ctx.name ? ctx : reach.contextOf(s.context);
      if (!target) return;
      for (const g of sentGates(s.record, target)) judge(g, service, s);
      const sent = sentStatements(s.record, target);
      for (const inner of sent) judgeReferences(inner, target, service, s);
      hint(sent, target, service);
    });
  });
}
