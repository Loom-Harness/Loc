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
//   loom.cross-tenant-event-raised  a shared event raised outside the platform
//                                   places: its timer, a shared aggregate, a
//                                   reaction to another shared event (a tick is
//                                   one); or, in one of them, inside a `with currentTenant`
//                                   block (`#in-tenant`)
//   loom.cross-tenant-event-ui      a ui listens to a tenant-less event that is not
//                                   `published`, or that carries a masked field

import { diagMessage } from "../../../diagnostics/messages.js";
import { isUnjoined, raisesSharedEvents } from "../../plan/raisable-events.js";
import { tenantLoopOverread, tenantLoopsIn, tenantLoopsOf } from "../../plan/tenant-loop.js";
import {
  emitsOf,
  isCrossTenantEvent,
  type TenantlessBody,
  tenantlessBodies,
  tenantWorkOfSend,
  workflowBodyReads,
} from "../../plan/tenant-scope.js";
import type { BoundedContextIR, SystemIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { registryContextName } from "../../util/current-tenant.js";
import { eventKey, eventsByKey } from "../../util/event-key.js";
import { fieldMask } from "../../util/mask-of.js";
import { eventOrg, hasTenantOwned } from "../../util/tenant-stance.js";
import { walkWorkflowStmtChildren } from "../../util/walk.js";
import { writtenName } from "../../util/written-name.js";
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
          var: writtenName(loop),
          registry,
        }),
      });
    const other = tenantLoopOverread(loop);
    if (other !== undefined)
      diags.push({
        ...at,
        code: "loom.tenant-loop-field",
        message: diagMessage("loom.tenant-loop-field", {
          var: writtenName(loop),
          read: other === "" ? writtenName(loop) : `${writtenName(loop)}.${other}`,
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
      case "send":
        {
          const does = s.context === ctx.name ? tenantWorkOfSend(s.record, ctx, sys) : {};
          if (does?.handWritten !== undefined)
            work(
              diagMessage("loom.tenantless-tenant-work#send-extern", {
                reactor: body.label,
                event: body.event,
                what: s.record,
                operation: does.handWritten,
              }),
            );
          else if (does)
            work(
              diagMessage("loom.tenantless-tenant-work#send", {
                reactor: body.label,
                event: body.event,
                what: s.record,
              }),
            );
        }
        return;
      // Emits and reads are judged below, from the body's lists of them.
      case "emit":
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
  for (const { event, scoped } of emitsOf({ form: "workflow", stmts: body.statements })) {
    if (scoped || isCrossTenantEvent({ event }, ctx, sys)) continue;
    work(
      diagMessage("loom.tenantless-tenant-work#emit", {
        reactor: body.label,
        event: body.event,
        what: event,
      }),
    );
  }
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

/** A shared event is raised only in platform places: its timer (which raises it
 *  outside any body), a body of a shared aggregate, or a reaction to another
 *  shared event.  Every other body is refused, whatever its kind, and so is an
 *  `emit` inside a `with currentTenant` block, which works for one tenant. */
function checkCrossTenantRaises(
  ctx: BoundedContextIR,
  sys: SystemIR,
  tenantless: readonly TenantlessBody[],
  diags: LoomDiagnostic[],
): void {
  // A tick is a shared event too, so its listener is one of them.
  const reactions = new Set(tenantless.map((b) => b.statements));
  const unjoined = isUnjoined(sys, ctx.name);
  eachContextBody(ctx, { test: "a test raises an event to drive the model" }, (b) => {
    const platform =
      raisesSharedEvents(b.aggregate) || (b.form === "workflow" && reactions.has(b.stmts));
    const place = b.workflow?.name ?? b.source.split("/").slice(1).join(".");
    const refuse = (message: string): void => {
      diags.push({
        severity: "error",
        code: "loom.cross-tenant-event-raised",
        message,
        source: `${ctx.name}/${place}`,
        origin: ctx.origin,
      });
    };
    for (const { event, scoped } of emitsOf(b)) {
      if (platform && !scoped) continue;
      if (!isCrossTenantEvent({ event }, ctx, sys)) continue;
      if (platform)
        refuse(
          diagMessage("loom.cross-tenant-event-raised#in-tenant", {
            event,
            place,
            joined: !unjoined,
          }),
        );
      else if (unjoined)
        refuse(
          diagMessage("loom.cross-tenant-event-raised#unjoined", {
            event,
            place,
            context: ctx.name,
          }),
        );
      else refuse(diagMessage("loom.cross-tenant-event-raised", { event, place }));
    }
  });
}

/** A ui may listen to a tenant-less event: its channel is `delivery:
 *  broadcast`, so one message reaches every signed-in browser.  The event is
 *  then seen by every tenant, so it carries no masked field: no caller-specific
 *  redaction applies to a broadcast. */
function checkUiListeners(sys: SystemIR, diags: LoomDiagnostic[]): void {
  if (sys.tenancy === undefined) return;
  const declared = eventsByKey(sys.subdomains.flatMap((s) => s.contexts));
  for (const ui of sys.uis ?? []) {
    const seen = new Set<string>();
    for (const n of ui.notifications ?? []) {
      const key = eventKey(n.contextName, n.eventType);
      const ev = declared.get(key);
      if (!ev || eventOrg(sys, ev) === "org" || seen.has(key)) continue;
      seen.add(key);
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
