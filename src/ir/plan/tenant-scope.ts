// Tenant-less bodies and their tenant scope blocks (`docs/tenancy.md` →
// "Tenant-less bodies").
//
// A body is TENANT-LESS when nothing gives it a tenant: a reaction to a timer
// tick or to a `crossTenant` event.  It runs as the system principal with no
// tenant, so tenant work — creating a tenant-owned row, raising a tenant
// event, sending a command — has no tenant to run in.  It does that work only
// inside a `with organizationContext.org = o.tenantId { … }` block, whose body runs as the
// system principal of row `o`'s tenant:
//
//   - a registry row (the tenant registry) is its own tenant — `o.id`;
//   - a tenant-owned row carries its tenant — `o.tenantId`.
//
// Every other row names no tenant, so a scope over it is refused.

import type {
  AggregateIR,
  BoundedContextIR,
  EventIR,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { tenancySlot } from "../util/row-scope.js";
import { reactorBodies } from "../util/system-principal.js";
import {
  eventOrg,
  TENANCY_SELF_SCOPE_ORIGIN,
  TENANT_OWNED_TENANT_ID_FIELD,
} from "../util/tenant-stance.js";

/** Why a body has no tenant. */
export type TenantlessReason = "timer" | "cross-tenant-event";

/** One tenant-less reactor body of a workflow. */
export interface TenantlessBody {
  readonly workflow: WorkflowIR;
  readonly label: string;
  readonly event: string;
  readonly reason: TenantlessReason;
  readonly statements: readonly WorkflowStmtIR[];
}

/** The tenant-less reactor bodies `ctx`'s workflows declare.  `sys` supplies
 *  the timers and every context's events (a reactor may react to another
 *  context's event). */
export function tenantlessBodies(ctx: BoundedContextIR, sys: SystemIR): TenantlessBody[] {
  // Without `tenancy by` no body has a tenant to lack.
  if (!sys.tenancy) return [];
  const ticks = new Set(
    (sys.timerSources ?? []).filter((t) => t.context === ctx.name).map((t) => t.event),
  );
  const out: TenantlessBody[] = [];
  for (const wf of ctx.workflows ?? []) {
    for (const body of reactorBodies(wf)) {
      const reason: TenantlessReason | undefined = ticks.has(body.event)
        ? "timer"
        : isCrossTenantEvent(body.event, ctx, sys)
          ? "cross-tenant-event"
          : undefined;
      if (reason) out.push({ workflow: wf, ...body, reason });
    }
  }
  return out;
}

/** True when the event `name` carries no org under `sys` (`eventOrg`) — found
 *  in `ctx` first, then in any context of `sys`. */
export function isCrossTenantEvent(
  name: string,
  ctx: Pick<BoundedContextIR, "events">,
  sys: SystemIR,
): boolean {
  const ev = eventNamed(name, ctx, sys);
  return sys.tenancy !== undefined && ev !== undefined && eventOrg(sys, ev) === "none";
}

function eventNamed(
  name: string,
  ctx: Pick<BoundedContextIR, "events">,
  sys: SystemIR,
): EventIR | undefined {
  const own = ctx.events.find((e) => e.name === name);
  if (own) return own;
  for (const sub of sys.subdomains) {
    for (const c of sub.contexts) {
      const e = c.events.find((x) => x.name === name);
      if (e) return e;
    }
  }
  return undefined;
}

/** Where a scope row's tenant comes from: `self` — the registry row is its
 *  own tenant (`o.id`); `column` — the tenant-owned row's `tenantId`.
 *  Undefined for a row that names no tenant. */
export type ScopeTenant = { kind: "self" } | { kind: "column"; field: string };

export function scopeTenant(agg: AggregateIR | undefined): ScopeTenant | undefined {
  if (!agg) return undefined;
  if (agg.contextFilterOrigins.includes(TENANCY_SELF_SCOPE_ORIGIN)) return { kind: "self" };
  if (
    tenancySlot(agg) !== undefined &&
    agg.fields.some((f) => f.name === TENANT_OWNED_TENANT_ID_FIELD)
  ) {
    return { kind: "column", field: TENANT_OWNED_TENANT_ID_FIELD };
  }
  return undefined;
}
