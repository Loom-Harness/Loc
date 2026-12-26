// Tenant-less bodies, their `with` blocks and where `crossTenant` events go
// (`docs/tenancy.md` → "Tenant-less bodies"; the facts are
// `src/ir/plan/tenant-scope.ts`).
//
//   loom.tenantless-tenant-work     a tenant-less body does tenant work outside
//                                   a `with currentTenant = … { … }` block: creates a
//                                   tenant-owned row (`#create`), raises a tenant
//                                   event (`#emit`), sends a command that may do
//                                   either (`#send`), or — in a
//                                   reaction to a `crossTenant` event — reads a
//                                   tenant-owned aggregate without `ignoring
//                                   tenantOwned` (`#read`; a timer's read is
//                                   `loom.timer-tenant-read`)
//   loom.cross-tenant-event-raised  a `crossTenant` event raised outside the
//                                   platform places: its timer, a `crossTenant`
//                                   aggregate, a reaction to a `crossTenant`
//                                   event
//   loom.cross-tenant-event-ui      a ui listens to a tenant-less event that is not
//                                   `published`, or that carries a masked field

import { diagMessage } from "../../../diagnostics/messages.js";
import { membershipEraseDueEvent } from "../../../util/principal.js";
import { tenantLoopOverread, tenantLoopsIn, tenantLoopsOf } from "../../plan/tenant-loop.js";
import {
  isCrossTenantEvent,
  sendIsTenantFree,
  type TenantlessBody,
  tenantlessBodies,
  workflowBodyReads,
} from "../../plan/tenant-scope.js";
import type { BoundedContextIR, StmtIR, SystemIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import { registryContextName } from "../../util/current-tenant.js";
import { fieldMask } from "../../util/mask-of.js";
import { membershipAggregateOf } from "../../util/membership-aggregate.js";
import { classifyTenantStance, eventOrg, hasTenantOwned } from "../../util/tenant-stance.js";
import { walkStmtsDeep, walkWorkflowStmtChildren } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateTenantScopes(sys: SystemIR, diags: LoomDiagnostic[]): void {
  checkUiListeners(sys, diags);
  if (!sys.tenancy) return;
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) {
      const tenantless = tenantlessBodies(ctx, sys);
      for (const body of tenantless) checkTenantlessBody(body, ctx, sys, diags);
      checkCrossTenantRaises(ctx, sys, tenantless, diags);
      checkTenantLoops(ctx, sys, tenantless, diags);
    }
  }
}

/** A loop over every tenant runs in a tenant-less body, on a deployable that
 *  hosts the registry, and reads the id of each tenant only. */
function checkTenantLoops(
  ctx: BoundedContextIR,
  sys: SystemIR,
  tenantless: readonly TenantlessBody[],
  diags: LoomDiagnostic[],
): void {
  const registry = sys.tenancy?.registryName ?? "";
  const placed = new Set(tenantless.flatMap((b) => tenantLoopsIn(b.statements)));
  for (const { loop, source } of tenantLoopsOf(ctx)) {
    const at = { severity: "error", source, origin: loop.origin } as const;
    if (!placed.has(loop))
      diags.push({
        ...at,
        code: "loom.tenant-loop-placement",
        message: diagMessage("loom.tenant-loop-placement", {
          owner: source,
          var: loop.var,
          registry,
        }),
      });
    const other = tenantLoopOverread(loop);
    if (other !== undefined)
      diags.push({
        ...at,
        code: "loom.tenant-loop-field",
        message: diagMessage("loom.tenant-loop-field", {
          var: loop.var,
          read: other === "" ? loop.var : `${loop.var}.${other}`,
          registry,
        }),
      });
    const home = registryContextName(sys);
    for (const d of sys.deployables) {
      if (!d.contextNames.includes(ctx.name) || !home || d.contextNames.includes(home)) continue;
      diags.push({
        ...at,
        code: "loom.tenancy-registry-remote-unsupported",
        message: diagMessage("loom.tenancy-registry-remote-unsupported#loop", {
          deployable: d.name,
          owner: source,
          registry,
          context: home,
        }),
      });
    }
  }
}

/** The membership erasure's event is delivered in the tenant its own field
 *  names (the node outbox), so it needs no scope around its raise. */
function namesItsOwnTenant(event: string, sys: SystemIR): boolean {
  const member = membershipAggregateOf(sys);
  return member !== undefined && event === membershipEraseDueEvent(member.aggregate.name);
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
      workflowStmt: (child) => eachStmt([child], visit, scoped || s.kind === "with-tenant"),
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
    if (s.kind === "with-tenant") return;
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
        if (!isCrossTenantEvent(s.eventName, ctx, sys) && !namesItsOwnTenant(s.eventName, sys))
          work(
            diagMessage("loom.tenantless-tenant-work#emit", {
              reactor: body.label,
              event: body.event,
              what: s.eventName,
            }),
          );
        return;
      case "send":
        if (s.context === ctx.name && sendIsTenantFree(s.record, ctx, sys)) return;
        work(
          diagMessage("loom.tenantless-tenant-work#send", {
            reactor: body.label,
            event: body.event,
            what: s.record,
          }),
        );
        return;
      // Reads are judged below, from the body's read list.
      case "repo-let":
      case "repo-run":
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
      case "fail":
      case "variant-match":
      case "with-user":
        return;
      default: {
        const _exhaustive: never = s;
        void _exhaustive;
      }
    }
  });
  if (body.reason !== "cross-tenant-event") return;
  for (const read of workflowBodyReads(body.statements, ctx)) {
    if (read.scoped || read.ignoresTenant || !tenantOwned(read.aggName)) continue;
    work(
      diagMessage("loom.tenantless-tenant-work#read", {
        reactor: body.label,
        event: body.event,
        what: read.aggName,
      }),
    );
  }
}

/** A `crossTenant` event is raised only in platform places: its timer (which
 *  raises it outside any body), an operation of a `crossTenant` aggregate, or
 *  a reaction to a `crossTenant` event (a tenant-less body). */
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
    if (classifyTenantStance(agg, sys) !== "tenantOwned") continue;
    for (const op of [...agg.creates, ...agg.operations, ...agg.destroys]) {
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

/** A ui may listen to a tenant-less event: its channel is `delivery:
 *  broadcast`, so one message reaches every signed-in browser.  The event is
 *  then seen by every tenant, so it carries no masked field: no caller-specific
 *  redaction applies to a broadcast. */
function checkUiListeners(sys: SystemIR, diags: LoomDiagnostic[]): void {
  if (sys.tenancy === undefined) return;
  const orgless = new Map(
    sys.subdomains.flatMap((s) =>
      s.contexts.flatMap((c) =>
        c.events.filter((e) => eventOrg(sys, e) === "none").map((e) => [e.name, e] as const),
      ),
    ),
  );
  if (orgless.size === 0) return;
  for (const ui of sys.uis ?? []) {
    const seen = new Set<string>();
    for (const n of ui.notifications ?? []) {
      const ev = orgless.get(n.eventType);
      if (!ev || seen.has(ev.name)) continue;
      seen.add(ev.name);
      const masked = ev.fields.find((f) => fieldMask(f) !== undefined);
      if (!masked) continue;
      diags.push({
        severity: "error",
        code: "loom.cross-tenant-event-ui",
        message: diagMessage("loom.cross-tenant-event-ui#masked", {
          ui: ui.name,
          event: ev.name,
          field: masked.name,
        }),
        source: `${sys.name}/${ui.name}`,
      });
    }
  }
}
