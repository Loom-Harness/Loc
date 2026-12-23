// Writes to a row a body read across tenants (docs/tenancy.md → "Writing to a
// row read across tenants").
//
// `ignoring tenantOwned` (or `ignoring *`) widens a READ.  It admits no write:
// a row it answered is changed, saved or removed only inside a
// `with organizationContext.org = … { … }` block, and only when the row is of
// that block's tenant.  The first half is refused at validation (`outside`);
// the second is checked at run time where the write is (`guarded`).

import type {
  BoundedContextIR,
  DomainServiceIR,
  ExprIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { aggregateOpResolver, mutatedParamNames } from "../util/domain-service-tier.js";
import { hasTenantOwned, TENANT_OWNED_CAPABILITY } from "../util/tenant-stance.js";
import { walkExprDeep, walkStmtExprsDeep, walkWorkflowStmtChildren } from "../util/walk.js";

export type CrossTenantCtx = Pick<
  BoundedContextIR,
  "aggregates" | "repositories" | "retrievals" | "domainServices"
>;

/** One write to a row read across tenants. */
export interface CrossTenantWrite {
  /** The binding that holds the row. */
  readonly row: string;
  /** What the statement does, for a message: `Job.close()`, `remove(j)`. */
  readonly what: string;
}

export interface CrossTenantWritePlan {
  /** Writes outside every tenant block. */
  readonly outside: readonly CrossTenantWrite[];
  /** Writes inside a block, by statement: the rows that must be of `org`. */
  readonly guarded: ReadonlyMap<
    WorkflowStmtIR,
    { readonly org: ExprIR; readonly rows: readonly string[] }
  >;
}

type Stance = { bypassAll?: boolean; bypassCaps?: readonly string[] } | undefined;

const dropsTenant = (s: Stance): boolean =>
  s?.bypassAll === true || (s?.bypassCaps ?? []).includes(TENANT_OWNED_CAPABILITY);

/** Does this read answer rows of other tenants?  The stance sits on the read
 *  itself, on the declared find it names, or on the retrieval it runs. */
function readsAcrossTenants(
  ctx: CrossTenantCtx,
  aggName: string,
  read: {
    own?: readonly Stance[];
    method?: string | undefined;
    retrievalName?: string | undefined;
  },
): boolean {
  const agg = ctx.aggregates.find((a) => a.name === aggName);
  if (!agg || !hasTenantOwned(agg)) return false;
  const find = ctx.repositories
    .find((r) => r.aggregateName === aggName)
    ?.finds.find((f) => f.name === read.method);
  const retrieval = ctx.retrievals?.find((r) => r.name === read.retrievalName);
  return [...(read.own ?? []), find, retrieval].some(dropsTenant);
}

/** True when `e` is, or reads, a tainted binding or a domain-service read that
 *  answers rows of other tenants. */
function carries(ctx: CrossTenantCtx, e: ExprIR, rows: ReadonlySet<string>): boolean {
  let found = false;
  walkExprDeep(e, (n) => {
    if (n.kind === "ref" && n.refKind === "let" && rows.has(n.name)) found = true;
    if (n.kind !== "call" || n.callKind !== "domain-service" || !n.serviceRef) return;
    const op = serviceOp(ctx.domainServices, n.serviceRef);
    for (const stmt of op?.body ?? []) {
      walkStmtExprsDeep(stmt, (x) => {
        if (x.kind !== "call" || x.callKind !== "repo-read") return;
        const r = x.repoRead;
        if (
          readsAcrossTenants(ctx, r.aggregate, {
            own: [r, r.key, r.bypassRead],
            method: r.method,
            retrievalName: r.retrievalName,
          })
        )
          found = true;
      });
    }
  });
  return found;
}

function serviceOp(services: readonly DomainServiceIR[], ref: { service: string; op: string }) {
  return services.find((s) => s.name === ref.service)?.operations.find((o) => o.name === ref.op);
}

/** The rows a domain-service call changes: the tainted arguments it passes to
 *  a parameter the service mutates. */
function serviceWrites(
  ctx: CrossTenantCtx,
  e: ExprIR,
  rows: ReadonlySet<string>,
): CrossTenantWrite[] {
  const out: CrossTenantWrite[] = [];
  walkExprDeep(e, (n) => {
    if (n.kind !== "call" || n.callKind !== "domain-service" || !n.serviceRef) return;
    const op = serviceOp(ctx.domainServices, n.serviceRef);
    if (!op) return;
    const mutated = mutatedParamNames(op, aggregateOpResolver(ctx));
    n.args.forEach((arg, i) => {
      const param = op.params[i]?.name;
      if (arg.kind === "ref" && rows.has(arg.name) && param && mutated.has(param)) {
        out.push({ row: arg.name, what: `${n.serviceRef!.service}.${n.serviceRef!.op}(…)` });
      }
    });
  });
  return out;
}

interface Walk {
  readonly ctx: CrossTenantCtx;
  /** Bindings that hold a row (or rows) of any tenant. */
  readonly rows: Set<string>;
}

/** What one statement binds and writes; a `Record` so a new statement kind has
 *  to say. */
const STMT: {
  [K in WorkflowStmtIR["kind"]]: (
    s: Extract<WorkflowStmtIR, { kind: K }>,
    w: Walk,
  ) => CrossTenantWrite[];
} = {
  "repo-let": (s, w) => {
    const read = {
      own: [s.key, s.bypassRead],
      method: s.method,
      retrievalName: s.retrievalName,
    };
    if (readsAcrossTenants(w.ctx, s.aggName, read)) w.rows.add(s.name);
    return [];
  },
  "repo-run": (s, w) => {
    if (readsAcrossTenants(w.ctx, s.aggName, { own: [s], retrievalName: s.retrievalName }))
      w.rows.add(s.name);
    return [];
  },
  "if-let": (s, w) => {
    const read = {
      own: [s.key, s.bypassRead],
      method: s.findMethod,
      retrievalName: s.retrievalName,
    };
    if (readsAcrossTenants(w.ctx, s.aggName, read)) w.rows.add(s.var);
    return [];
  },
  "for-each": (s, w) => {
    if (carries(w.ctx, s.iterable, w.rows)) w.rows.add(s.var);
    return [];
  },
  "variant-match": (s, w) => {
    if (carries(w.ctx, s.subject, w.rows)) {
      for (const arm of s.arms) if (arm.binding) w.rows.add(arm.binding);
    }
    return [];
  },
  "expr-let": (s, w) => {
    const writes = serviceWrites(w.ctx, s.expr, w.rows);
    // A value read off a row (`j.code`) is not the row.
    const holdsRows =
      s.type.kind === "entity" ||
      (s.type.kind === "array" && s.type.element.kind === "entity") ||
      (s.type.kind === "optional" && s.type.inner.kind === "entity");
    if (holdsRows && carries(w.ctx, s.expr, w.rows)) w.rows.add(s.name);
    return writes;
  },
  "op-call": (s, w) =>
    w.rows.has(s.target) ? [{ row: s.target, what: `${s.aggName}.${s.op}()` }] : [],
  "repo-delete": (s, w) =>
    s.entity.kind === "ref" && w.rows.has(s.entity.name)
      ? [{ row: s.entity.name, what: `remove(${s.entity.name})` }]
      : [],
  "domain-service-call": (s, w) => serviceWrites(w.ctx, s.call, w.rows),
  precondition: () => [],
  requires: () => [],
  emit: () => [],
  assign: () => [],
  "factory-let": () => [],
  "history-let": () => [],
  "event-stream-let": () => [],
  "instance-let": () => [],
  "projection-let": () => [],
  "resource-call": () => [],
  if: () => [],
  "not-found": () => [],
  fail: () => [],
  send: () => [],
  "with-org": () => [],
  "with-user": () => [],
};

/** The cross-tenant writes of one body. */
export function crossTenantWrites(
  statements: readonly WorkflowStmtIR[],
  ctx: CrossTenantCtx,
): CrossTenantWritePlan {
  const walk: Walk = { ctx, rows: new Set() };
  const outside: CrossTenantWrite[] = [];
  const guarded = new Map<WorkflowStmtIR, { org: ExprIR; rows: string[] }>();
  const visit = (s: WorkflowStmtIR, org: ExprIR | undefined): void => {
    const writes = (STMT[s.kind] as (x: WorkflowStmtIR, w: Walk) => CrossTenantWrite[])(s, walk);
    if (writes.length > 0) {
      if (org === undefined) outside.push(...writes);
      else guarded.set(s, { org, rows: writes.map((w) => w.row) });
    }
    const inner = s.kind === "with-org" ? s.org : org;
    walkWorkflowStmtChildren(s, { workflowStmt: (c) => visit(c, inner) });
  };
  for (const s of statements) visit(s, undefined);
  return { outside, guarded };
}
