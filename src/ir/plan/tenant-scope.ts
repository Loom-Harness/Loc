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

import { repoOpVerb } from "../../util/repository-contract.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DomainServiceOperationIR,
  EventIR,
  ExprIR,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { tenancySlot } from "../util/row-scope.js";
import { reactorBodies } from "../util/system-principal.js";
import {
  eventOrg,
  TENANCY_SELF_SCOPE_ORIGIN,
  TENANT_OWNED_CAPABILITY,
  TENANT_OWNED_TENANT_ID_FIELD,
} from "../util/tenant-stance.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkWorkflowStmtChildren,
  walkWorkflowStmtOwnExprsDeep,
} from "../util/walk.js";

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
  // Without a tenancy no body has a tenant to lack.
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

/** One repository read a workflow body makes. */
export interface BodyRead {
  readonly aggName: string;
  /** The read as written — `Jobs.all(…)`, or `Svc.op → Jobs.all(…)` for one a
   *  domain service makes. */
  readonly label: string;
  /** The read's `ignoring` clause. */
  readonly ignoring: { bypassAll?: boolean; bypassCaps?: string[] };
  /** The read drops the tenant filter (`ignoring tenantOwned` / `ignoring *`). */
  readonly ignoresTenant: boolean;
  /** The read sits inside a `with organizationContext.org = … { … }` block. */
  readonly scoped: boolean;
}

interface Stance {
  readonly bypassAll?: boolean;
  readonly bypassCaps?: readonly string[];
}

/** The `ignoring` clause the stances of one read carry between them. */
const ignoringOf = (...stances: (Stance | undefined)[]): BodyRead["ignoring"] => ({
  bypassAll: stances.some((s) => s?.bypassAll),
  bypassCaps: stances.flatMap((s) => s?.bypassCaps ?? []),
});

const dropsTenant = (s: Stance | undefined): boolean =>
  !!s?.bypassAll || (s?.bypassCaps ?? []).includes(TENANT_OWNED_CAPABILITY);

/** Every repository read `statements` makes, at any depth: a `let`, a run, an
 *  `if let` source, and the reads of each domain-service operation the body
 *  calls.  An `if let` over an already-bound local reads nothing.  History,
 *  event-stream, instance and projection reads do not stand in a reactor
 *  (their `loom.*-read-placement` gates) and are not listed. */
export function workflowBodyReads(
  statements: readonly WorkflowStmtIR[],
  ctx: Pick<BoundedContextIR, "domainServices">,
  /** Expressions the body evaluates outside its statements (a handler's
   *  answer). */
  extra: readonly (ExprIR | undefined)[] = [],
): BodyRead[] {
  const out: BodyRead[] = [];

  const serviceReads = (
    service: string,
    op: DomainServiceOperationIR,
    scoped: boolean,
    seen: Set<DomainServiceOperationIR>,
  ): void => {
    if (seen.has(op)) return;
    seen.add(op);
    for (const stmt of op.body) {
      walkStmtExprsDeep(stmt, (e) => fromExpr(e, `${service}.${op.name} → `, scoped, seen));
    }
  };

  const fromExpr = (
    e: ExprIR,
    via: string,
    scoped: boolean,
    seen: Set<DomainServiceOperationIR>,
  ): void => {
    if (e.kind !== "call") return;
    if (e.callKind === "repo-read" && e.repoRead) {
      const r = e.repoRead;
      out.push({
        aggName: r.aggregate,
        label: `${via}${r.repo}.${repoOpVerb(r.op)}(…)`,
        ignoring: ignoringOf(r, r.key ?? r.bypassRead),
        ignoresTenant: dropsTenant(r) || dropsTenant(r.key ?? r.bypassRead),
        scoped,
      });
      return;
    }
    if (e.callKind === "domain-service" && e.serviceRef) {
      const { service, op } = e.serviceRef;
      const operation = ctx.domainServices
        ?.find((s) => s.name === service)
        ?.operations.find((o) => o.name === op);
      if (operation) serviceReads(service, operation, scoped, seen);
    }
  };

  const visit = (s: WorkflowStmtIR, scoped: boolean): void => {
    if (s.kind === "repo-let" || s.kind === "repo-run") {
      out.push({
        aggName: s.aggName,
        label: `${s.repoName}.${s.kind === "repo-run" ? `all(${s.retrievalName})` : `${repoOpVerb(s.op)}(…)`}`,
        ignoring: ignoringOf(s.kind === "repo-run" ? s : (s.key ?? s.bypassRead)),
        ignoresTenant: dropsTenant(s.kind === "repo-run" ? s : (s.key ?? s.bypassRead)),
        scoped,
      });
    } else if (s.kind === "if-let" && s.op !== "bound") {
      out.push({
        aggName: s.aggName,
        label: `${s.repoName}.${repoOpVerb(s.op)}(…)`,
        ignoring: ignoringOf(s.key ?? s.bypassRead),
        ignoresTenant: dropsTenant(s.key ?? s.bypassRead),
        scoped,
      });
    }
    walkWorkflowStmtOwnExprsDeep(s, (e) => fromExpr(e, "", scoped, new Set()));
    walkWorkflowStmtChildren(s, {
      workflowStmt: (child) => visit(child, scoped || s.kind === "with-org"),
    });
  };
  for (const s of statements) visit(s, false);
  for (const e of extra) walkExprDeep(e, (x) => fromExpr(x, "", false, new Set()));
  return out;
}
