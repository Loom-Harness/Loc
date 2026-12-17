// `with currentTenant = <tenant> { … }` (`docs/tenancy.md` → "The
// `with` statement").
//
//   loom.with-tenant-without-tenancy  the system declares no tenancy: there is no
//                                  tenant to run in
//   loom.with-tenant-value            the value is not a tenant id (a string or an id)
//   loom.with-tenant-override         the block replaces a tenant the frame already
//                                  has (warning).  Entering a tenant from a frame
//                                  that has none — a timer tick, a reaction to a
//                                  `crossTenant` event — is audited at run time
//                                  and not warned.

import { diagMessage } from "../../../diagnostics/messages.js";
import { tenantlessBodies } from "../../plan/tenant-scope.js";
import type {
  BoundedContextIR,
  ExprIR,
  SystemIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { walkWorkflowStmtChildren } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type WithTenant = Extract<WorkflowStmtIR, { kind: "with-tenant" }>;

interface Body {
  readonly label: string;
  readonly statements: readonly WorkflowStmtIR[];
  readonly origin: BoundedContextIR["origin"];
  /** The frame has no tenant: the body's first `with` enters one. */
  readonly orgless: boolean;
}

export function validateWithOrg(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) {
      const orgless = new Set(
        tenantlessBodies(ctx, sys).map((b) => b.workflow.name + "|" + b.label),
      );
      for (const body of bodiesOf(ctx, orgless)) checkBody(body, ctx, sys, diags);
    }
  }
}

function bodiesOf(ctx: BoundedContextIR, orgless: ReadonlySet<string>): Body[] {
  const out: Body[] = [];
  for (const wf of ctx.workflows ?? []) {
    const isOrgless = (label: string) => orgless.has(`${wf.name}|${label}`);
    for (const c of wf.creates) {
      const label = `${wf.name}.create(${c.eventBinding ?? "e"}: ${c.eventRef})`;
      out.push({
        label: c.triggerKind === "event" ? label : `workflow '${wf.name}'`,
        statements: c.statements,
        origin: wf.origin,
        orgless: c.triggerKind === "event" && isOrgless(label),
      });
    }
    for (const on of wf.subscriptions ?? []) {
      const label = `${wf.name}.on(${on.param}: ${on.event})`;
      out.push({ label, statements: on.statements, origin: wf.origin, orgless: isOrgless(label) });
    }
  }
  for (const h of ctx.commandHandlers ?? []) {
    out.push({
      label: `commandHandler '${h.name}'`,
      statements: h.statements,
      origin: undefined,
      orgless: false,
    });
  }
  return out;
}

function checkBody(
  body: Body,
  ctx: BoundedContextIR,
  sys: SystemIR,
  diags: LoomDiagnostic[],
): void {
  const source = `${ctx.name}/${body.label}`;
  const visit = (stmts: readonly WorkflowStmtIR[], hasOrg: boolean): void => {
    for (const s of stmts) {
      if (s.kind === "with-tenant") {
        checkWith(s, hasOrg, body, source, sys, diags);
        visit(s.body, true);
        continue;
      }
      walkWorkflowStmtChildren(s, { workflowStmt: (child) => visit([child], hasOrg) });
    }
  };
  visit(body.statements, !body.orgless);
}

function checkWith(
  s: WithTenant,
  hasOrg: boolean,
  body: Body,
  source: string,
  sys: SystemIR,
  diags: LoomDiagnostic[],
): void {
  if (!sys.tenancy) {
    diags.push({
      severity: "error",
      code: "loom.with-tenant-without-tenancy",
      message: diagMessage("loom.with-tenant-without-tenancy", { system: sys.name }),
      source,
      origin: s.origin ?? body.origin,
    });
    return;
  }
  const t = orgValueType(s.org);
  if (t !== undefined && !isOrgId(t)) {
    diags.push({
      severity: "error",
      code: "loom.with-tenant-value",
      message: diagMessage("loom.with-tenant-value", { got: `a value of type ${t.kind}` }),
      source,
      origin: s.origin ?? body.origin,
    });
  }
  if (hasOrg) {
    diags.push({
      severity: "warning",
      code: "loom.with-tenant-override",
      message: diagMessage("loom.with-tenant-override", { body: body.label }),
      source,
      origin: s.origin ?? body.origin,
    });
  }
}

function orgValueType(e: ExprIR): TypeIR | undefined {
  if (e.kind === "member") return e.memberType;
  if (e.kind === "ref") return e.type;
  return undefined;
}

function isOrgId(t: TypeIR): boolean {
  if (t.kind === "optional") return isOrgId(t.inner);
  return t.kind === "id" || (t.kind === "primitive" && (t.name === "string" || t.name === "guid"));
}
