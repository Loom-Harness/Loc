// Tenant-less bodies and their tenant scope blocks (`docs/tenancy.md` →
// "Tenant-less bodies").
//
// A body is TENANT-LESS when nothing gives it a tenant: a reaction to a timer
// tick or to a `crossTenant` event.  It runs as the system principal with no
// tenant, so tenant work — creating a tenant-owned row, raising a tenant
// event, sending a command that does either — has no tenant to run in.  It does that work only
// inside a `with currentTenant = o.tenantId { … }` block, whose body runs as the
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
  ExprIR,
  StmtIR,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { type BodyContent, eachContextBody } from "../util/bodies.js";
import type { HeardEvent } from "../util/event-key.js";
import { homeOf } from "../util/home-of.js";
import { tenancySlot } from "../util/row-scope.js";
import { reactorBodies } from "../util/system-principal.js";
import { tenantField } from "../util/tenant-field.js";
import {
  classifyTenantStance,
  eventOrg,
  TENANCY_SELF_SCOPE_ORIGIN,
  TENANT_OWNED_CAPABILITY,
} from "../util/tenant-stance.js";
import {
  walkExprDeep,
  walkExprStmtsDeep,
  walkStmtExprsDeep,
  walkStmtsDeep,
  walkWorkflowStmtChildren,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtOwnExprsDeep,
  walkWorkflowStmtsDeep,
} from "../util/walk.js";
import { raisableEvents } from "./raisable-events.js";
import { sentHandler } from "./route-handler.js";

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
      const reason: TenantlessReason | undefined =
        body.eventContext === undefined && ticks.has(body.event)
          ? "timer"
          : isCrossTenantEvent(body, ctx, sys)
            ? "cross-tenant-event"
            : undefined;
      if (reason) out.push({ workflow: wf, ...body, reason });
    }
  }
  return out;
}

/** One `emit` of a body. */
export interface BodyEmit {
  readonly event: string;
  /** The event is raised inside a `with currentTenant = … { … }` block. */
  readonly scoped: boolean;
}

/** Every `emit` of a body at any depth, those in the block of a lambda
 *  included. */
export function emitsOf(content: BodyContent): BodyEmit[] {
  const out: BodyEmit[] = [];
  const domain =
    (scoped: boolean) =>
    (s: StmtIR): void => {
      if (s.kind === "emit")
        out.push({ event: s.eventName, scoped: scoped || s.inOrg !== undefined });
    };
  const workflow = (s: WorkflowStmtIR, scoped: boolean): void => {
    if (s.kind === "emit") out.push({ event: s.eventName, scoped });
    walkWorkflowStmtChildren(s, {
      expr: (e) => walkExprStmtsDeep(e, domain(scoped)),
      workflowStmt: (child) => workflow(child, scoped || s.kind === "with-tenant"),
    });
  };
  switch (content.form) {
    case "expr":
      walkExprStmtsDeep(content.expr, domain(false));
      break;
    case "stmts":
      for (const s of content.stmts) walkStmtsDeep(s, domain(false));
      break;
    case "workflow":
      for (const s of content.stmts) workflow(s, false);
      break;
    // A test raises an event to drive the model; it is no part of the system.
    case "test":
      break;
    default: {
      const _exhaustive: never = content;
      void _exhaustive;
    }
  }
  return out;
}

/** Why a send does tenant work. */
export interface TenantWork {
  /** `Aggregate.operation`: a hand-written operation it calls, which may raise a
   *  tenant's event, where that is the one reason. */
  readonly handWritten?: string;
}

/** The tenant work the command `record` of `ctx` does when it is sent with no tenant, or
 *  undefined when it does none.  Its handler must touch shared aggregates only, raise
 *  shared events only (the operations it calls included), and send only such commands.
 *  What the walk cannot judge (an extern handler, a workflow `create`, a domain service,
 *  a `with` block, a read of the registry or of a workflow's or projection's rows, a call
 *  of a hand-written operation that may raise a tenant's event) counts as tenant work, so
 *  the send needs a tenant scope. */
export function tenantWorkOfSend(
  record: string,
  ctx: BoundedContextIR,
  sys: SystemIR,
  entered: ReadonlySet<string> = new Set(),
): TenantWork | undefined {
  if (entered.has(record)) return undefined;
  const sent = sentHandler(ctx, record);
  if (sent?.kind !== "command" || sent.handler.extern) return {};
  const sharedEvent = (name: string): boolean => isCrossTenantEvent({ event: name }, ctx, sys);
  const sharedAggregate = (name: string): boolean => {
    const agg = ctx.aggregates.find((a) => a.name === name);
    if (!agg || classifyTenantStance(agg, ctx.name, sys) !== "crossTenant") return false;
    // Any of its bodies may run: each raises shared events only.
    let free = true;
    eachContextBody(ctx, { test: "a test is no part of a send" }, (b) => {
      if (b.aggregate !== agg) return;
      if (!emitsOf(b).every((e) => sharedEvent(e.event))) free = false;
      for (const op of agg.operations) if (op.extern && calls(b, op.name)) callsHook(agg, op.name);
    });
    return free;
  };
  let handWritten: string | undefined;
  // A hand-written operation runs where it is called; what it raises, nothing here sees.
  const callsHook = (agg: AggregateIR | undefined, name: string): void => {
    const op = agg?.operations.find((o) => o.name === name);
    if (agg && op?.extern && !raisableEvents(ctx, sys, agg).every(sharedEvent))
      handWritten ??= `${agg.name}.${name}`;
  };
  let free = true;
  const need = (ok: boolean): void => {
    if (!ok) free = false;
  };
  for (const e of emitsOf({ form: "workflow", stmts: sent.handler.statements }))
    need(sharedEvent(e.event));
  for (const top of sent.handler.statements) {
    walkWorkflowStmtsDeep(top, (st) => {
      switch (st.kind) {
        case "factory-let":
        case "repo-let":
        case "repo-run":
        case "repo-delete":
        case "history-let":
        case "event-stream-let":
          need(sharedAggregate(st.aggName));
          return;
        case "op-call":
          need(sharedAggregate(st.aggName));
          callsHook(
            ctx.aggregates.find((a) => a.name === st.aggName),
            st.op,
          );
          return;
        case "if-let":
          need(st.op === "bound" || sharedAggregate(st.aggName));
          return;
        case "send": {
          const work =
            st.context === ctx.name
              ? tenantWorkOfSend(st.record, ctx, sys, new Set([...entered, record]))
              : {};
          need(work === undefined || work.handWritten !== undefined);
          handWritten ??= work?.handWritten;
          return;
        }
        case "domain-service-call":
        case "instance-let":
        case "projection-let":
        case "with-tenant":
        case "with-user":
          need(false);
          return;
        case "precondition":
        case "requires":
        case "expr-let":
        case "assign":
        case "resource-call":
        case "for-each":
        case "if":
        case "variant-match":
        case "not-found":
        case "fail":
        // Judged below, with those of a lambda.
        case "emit":
          return;
        default: {
          const _exhaustive: never = st;
          void _exhaustive;
        }
      }
    });
    walkWorkflowStmtExprsDeep(top, (e) => {
      if (e.kind !== "call") return;
      if (e.callKind === "domain-service") need(false);
      if (e.callKind === "repo-read") need(!!e.repoRead && sharedAggregate(e.repoRead.aggregate));
    });
  }
  if (!free) return {};
  return handWritten === undefined ? undefined : { handWritten };
}

/** Does the body call the sibling operation `name`? */
function calls(content: BodyContent, name: string): boolean {
  let found = false;
  const expr = (e: ExprIR): void => {
    if (e.kind === "call" && e.callKind === "private-operation" && e.name === name) found = true;
  };
  const stmt = (s: StmtIR): void => {
    if (s.kind === "call" && s.target === "private-operation" && s.name === name) found = true;
    walkStmtExprsDeep(s, expr);
  };
  if (content.form === "stmts") for (const s of content.stmts) walkStmtsDeep(s, stmt);
  if (content.form === "expr") walkExprDeep(content.expr, expr);
  return found;
}

/** True when the event `heard`, named in `ctx`, carries no tenant under `sys`
 *  (`eventOrg`). */
export function isCrossTenantEvent(
  heard: HeardEvent,
  ctx: BoundedContextIR,
  sys: SystemIR,
): boolean {
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  const ev = homeOf({ context: heard.eventContext }, ctx, contexts)?.events.find(
    (e) => e.name === heard.event,
  );
  return sys.tenancy !== undefined && ev !== undefined && eventOrg(sys, ev) === "none";
}

/** Where a scope row's tenant comes from: `self` — the registry row is its
 *  own tenant (`o.id`); `column` — the tenant-owned row's tenant field.
 *  Undefined for a row that names no tenant. */
export type ScopeTenant = { kind: "self" } | { kind: "column"; field: string };

export function scopeTenant(agg: AggregateIR | undefined): ScopeTenant | undefined {
  if (!agg) return undefined;
  if (loweredAggregate(agg).contextFilterOrigins.includes(TENANCY_SELF_SCOPE_ORIGIN))
    return { kind: "self" };
  const tenant = tenantField(agg);
  return tenancySlot(agg) !== undefined && tenant
    ? { kind: "column", field: tenant.name }
    : undefined;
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
  /** The read sits inside a `with currentTenant = … { … }` block. */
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
      workflowStmt: (child) => visit(child, scoped || s.kind === "with-tenant"),
    });
  };
  for (const s of statements) visit(s, false);
  for (const e of extra) walkExprDeep(e, (x) => fromExpr(x, "", false, new Set()));
  return out;
}
