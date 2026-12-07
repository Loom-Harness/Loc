// Tenant-less bodies, the tenant scope block and where `crossTenant` events go
// (`docs/tenancy.md` → "Tenant-less bodies"; the facts are
// `src/ir/plan/tenant-scope.ts`).
//
//   loom.tenantless-tenant-work     a tenant-less body does tenant work outside
//                                   an `as tenant o { … }` block: creates a
//                                   tenant-owned row (`#create`), raises a tenant
//                                   event (`#emit`), sends (`#send`), or — in a
//                                   reaction to a `crossTenant` event — reads a
//                                   tenant-owned aggregate without `ignoring
//                                   tenantOwned` (`#read`; a timer's read is
//                                   `loom.timer-tenant-read`)
//   loom.tenant-scope-outside-tenantless
//                                   `as tenant` in a body that has a tenant
//   loom.tenant-scope-row           `as tenant o` over a row that names no tenant
//   loom.tenant-scope-without-tenancy
//                                   `as tenant` in a system with no `tenancy by`
//   loom.cross-tenant-event-raised  a `crossTenant` event raised outside the
//                                   platform places: its timer, a `crossTenant`
//                                   aggregate, the tenancy registry's create, a
//                                   reaction to a `crossTenant` event
//   loom.cross-tenant-event-ui      a ui listens to a `crossTenant` event

import { diagMessage } from "../../../diagnostics/messages.js";
import {
  isCrossTenantEvent,
  scopeTenant,
  type TenantlessBody,
  tenantlessBodies,
} from "../../plan/tenant-scope.js";
import type { BoundedContextIR, StmtIR, SystemIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import { hasTenantOwned, TENANT_OWNED_CAPABILITY } from "../../util/tenant-stance.js";
import { walkStmtsDeep, walkWorkflowStmtChildren } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateTenantScopes(sys: SystemIR, diags: LoomDiagnostic[]): void {
  checkUiListeners(sys, diags);
  if (!sys.tenancy) {
    checkScopesWithoutTenancy(sys, diags);
    return;
  }
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) {
      const tenantless = tenantlessBodies(ctx, sys);
      for (const body of tenantless) checkTenantlessBody(body, ctx, sys, diags);
      checkScopesOutsideTenantless(ctx, tenantless, diags);
      checkCrossTenantRaises(ctx, sys, tenantless, diags);
    }
  }
}

/** Visit a body's statements at any depth, telling each whether it sits
 *  inside an `as tenant` block. */
function eachStmt(
  stmts: readonly WorkflowStmtIR[],
  visit: (s: WorkflowStmtIR, scoped: boolean) => void,
  scoped = false,
): void {
  for (const s of stmts) {
    visit(s, scoped);
    walkWorkflowStmtChildren(s, {
      workflowStmt: (child) => eachStmt([child], visit, scoped || s.kind === "as-tenant"),
    });
  }
}

function checkTenantlessBody(
  body: TenantlessBody,
  ctx: BoundedContextIR,
  sys: SystemIR,
  diags: LoomDiagnostic[],
): void {
  const source = `${ctx.name}/${body.workflow.name}`;
  const work = (message: string): void => {
    diags.push({
      severity: "error",
      code: "loom.tenantless-tenant-work",
      message,
      source,
      origin: body.workflow.origin,
    });
  };
  const tenantOwned = (name: string) => {
    const agg = ctx.aggregates.find((a) => a.name === name);
    return agg !== undefined && hasTenantOwned(agg);
  };
  eachStmt(body.statements, (s, scoped) => {
    if (s.kind === "as-tenant") {
      checkScopeRow(s, ctx, source, body.workflow.origin, diags);
      return;
    }
    if (scoped) return;
    switch (s.kind) {
      case "factory-let":
        if (tenantOwned(s.aggName))
          work(
            diagMessage("loom.tenantless-tenant-work#create", {
              reactor: body.label,
              event: body.event,
              what: s.aggName,
            }),
          );
        return;
      case "emit":
        if (!isCrossTenantEvent(s.eventName, ctx, sys))
          work(
            diagMessage("loom.tenantless-tenant-work#emit", {
              reactor: body.label,
              event: body.event,
              what: s.eventName,
            }),
          );
        return;
      case "send":
        work(
          diagMessage("loom.tenantless-tenant-work#send", {
            reactor: body.label,
            event: body.event,
            what: s.record,
          }),
        );
        return;
      case "repo-let":
      case "repo-run":
        if (body.reason === "cross-tenant-event" && tenantOwned(s.aggName) && !readIgnoresTenant(s))
          work(
            diagMessage("loom.tenantless-tenant-work#read", {
              reactor: body.label,
              event: body.event,
              what: s.aggName,
            }),
          );
        return;
      case "precondition":
      case "requires":
      case "expr-let":
      case "history-let":
      case "event-stream-let":
      case "instance-let":
      case "projection-let":
      case "assign":
      case "op-call":
      case "repo-delete":
      case "for-each":
      case "resource-call":
      case "domain-service-call":
      case "if-let":
      case "if":
      case "not-found":
      case "step":
      case "variant-match":
        return;
      default: {
        const _exhaustive: never = s;
        void _exhaustive;
      }
    }
  });
}

/** Does a read opt out of the tenant filter? */
function readIgnoresTenant(s: Extract<WorkflowStmtIR, { kind: "repo-let" | "repo-run" }>): boolean {
  const stance = s.kind === "repo-run" ? s : (s.key ?? s.bypassRead);
  return !!stance?.bypassAll || (stance?.bypassCaps ?? []).includes(TENANT_OWNED_CAPABILITY);
}

function checkScopeRow(
  s: Extract<WorkflowStmtIR, { kind: "as-tenant" }>,
  ctx: BoundedContextIR,
  source: string,
  origin: BoundedContextIR["origin"],
  diags: LoomDiagnostic[],
): void {
  const agg = ctx.aggregates.find((a) => a.name === s.rowAggregate);
  if (scopeTenant(agg)) return;
  diags.push({
    severity: "error",
    code: "loom.tenant-scope-row",
    message: diagMessage("loom.tenant-scope-row", { aggregate: s.rowAggregate }),
    source,
    origin,
  });
}

/** Without `tenancy by` there is no tenant to run as. */
function checkScopesWithoutTenancy(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) {
      for (const wf of ctx.workflows ?? []) {
        const bodies = [
          ...wf.creates.map((c) => c.statements),
          ...(wf.subscriptions ?? []).map((on) => on.statements),
        ];
        for (const statements of bodies) {
          eachStmt(statements, (s) => {
            if (s.kind !== "as-tenant") return;
            diags.push({
              severity: "error",
              code: "loom.tenant-scope-without-tenancy",
              message: diagMessage("loom.tenant-scope-without-tenancy", { system: sys.name }),
              source: `${ctx.name}/${wf.name}`,
              origin: wf.origin,
            });
          });
        }
      }
    }
  }
}

/** `as tenant` belongs to tenant-less bodies only: a body that has a tenant
 *  already runs in it. */
function checkScopesOutsideTenantless(
  ctx: BoundedContextIR,
  tenantless: readonly TenantlessBody[],
  diags: LoomDiagnostic[],
): void {
  const free = new Set(tenantless.map((b) => b.statements));
  for (const wf of ctx.workflows ?? []) {
    const bodies = [
      ...wf.creates.map((c) => ({ label: `${wf.name}.create`, statements: c.statements })),
      ...(wf.subscriptions ?? []).map((on) => ({
        label: `${wf.name}.on(${on.event})`,
        statements: on.statements,
      })),
    ];
    for (const b of bodies) {
      if (free.has(b.statements)) continue;
      eachStmt(b.statements, (s) => {
        if (s.kind !== "as-tenant") return;
        diags.push({
          severity: "error",
          code: "loom.tenant-scope-outside-tenantless",
          message: diagMessage("loom.tenant-scope-outside-tenantless", { body: b.label }),
          source: `${ctx.name}/${wf.name}`,
          origin: wf.origin,
        });
      });
    }
  }
}

/** A `crossTenant` event is raised only in platform places: its timer (which
 *  raises it outside any body), an operation of a `crossTenant` aggregate, the
 *  `create` of the tenancy registry (it founds a tenant, and the registry is
 *  keyed by itself, not by a tenant), or a reaction to a `crossTenant` event
 *  (a tenant-less body). */
function checkCrossTenantRaises(
  ctx: BoundedContextIR,
  sys: SystemIR,
  tenantless: readonly TenantlessBody[],
  diags: LoomDiagnostic[],
): void {
  const refuse = (event: string, place: string): void => {
    diags.push({
      severity: "error",
      code: "loom.cross-tenant-event-raised",
      message: diagMessage("loom.cross-tenant-event-raised", { event, place }),
      source: `${ctx.name}/${place}`,
      origin: ctx.origin,
    });
  };
  for (const agg of ctx.aggregates) {
    if (agg.crossTenant) continue;
    const founding = agg.name === sys.tenancy?.registryName ? agg.creates : [];
    for (const op of [...agg.creates, ...agg.operations, ...agg.destroys]) {
      if (founding.includes(op)) continue;
      for (const top of op.statements) {
        walkStmtsDeep(top, (s: StmtIR) => {
          if (s.kind === "emit" && isCrossTenantEvent(s.eventName, ctx, sys))
            refuse(s.eventName, `${agg.name}.${op.name}`);
        });
      }
    }
  }
  const platform = new Set(
    tenantless.filter((b) => b.reason === "cross-tenant-event").map((b) => b.statements),
  );
  for (const wf of ctx.workflows ?? []) {
    const bodies = [
      ...wf.creates.map((c) => c.statements),
      ...(wf.subscriptions ?? []).map((on) => on.statements),
    ];
    for (const statements of bodies) {
      if (platform.has(statements)) continue;
      eachStmt(statements, (s) => {
        if (s.kind === "emit" && isCrossTenantEvent(s.eventName, ctx, sys))
          refuse(s.eventName, wf.name);
      });
    }
  }
  for (const h of ctx.commandHandlers ?? []) {
    eachStmt(h.statements, (s) => {
      if (s.kind === "emit" && isCrossTenantEvent(s.eventName, ctx, sys))
        refuse(s.eventName, h.name);
    });
  }
}

/** No ui listens to a `crossTenant` event: tenants see only the per-tenant
 *  events it fans out into. */
function checkUiListeners(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const crossTenant = new Set(
    sys.subdomains.flatMap((s) =>
      s.contexts.flatMap((c) => c.events.filter((e) => e.crossTenant).map((e) => e.name)),
    ),
  );
  if (crossTenant.size === 0) return;
  for (const ui of sys.uis ?? []) {
    for (const n of ui.notifications ?? []) {
      if (!crossTenant.has(n.eventType)) continue;
      diags.push({
        severity: "error",
        code: "loom.cross-tenant-event-ui",
        message: diagMessage("loom.cross-tenant-event-ui", { ui: ui.name, event: n.eventType }),
        source: `${sys.name}/${ui.name}`,
      });
    }
  }
}
