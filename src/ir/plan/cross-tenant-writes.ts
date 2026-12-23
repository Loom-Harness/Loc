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
  CallResultBindingIR,
  DomainServiceIR,
  DomainServiceOperationIR,
  ExprIR,
  TypeIR,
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
  /** The binding that holds the row.  Absent when the write names the row by an
   *  expression (`remove(js.first)`): no binding is there to check. */
  readonly row?: string;
  /** What the statement does, for a message: `Job.close()`, `remove(j)`. */
  readonly what: string;
}

export interface CrossTenantWritePlan {
  /** Writes outside every tenant block, and a write of a row no binding holds
   *  wherever it stands. */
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

/** True when `e` is, or reads, a marked binding or a domain-service read that
 *  answers rows of other tenants. */
function carries(ctx: CrossTenantCtx, e: ExprIR, rows: ReadonlySet<string>): boolean {
  let found = false;
  walkExprDeep(e, (n) => {
    if (n.kind === "ref" && ROW_REFS.has(n.refKind) && rows.has(n.name)) found = true;
    if (n.kind === "call" && n.callKind === "domain-service" && n.serviceRef) {
      if (serviceReadsAcrossTenants(ctx, n.serviceRef, new Set())) found = true;
    }
  });
  return found;
}

/** The kinds of name a body binds a row to. */
const ROW_REFS: ReadonlySet<string> = new Set(["let", "match-binding"]);

/** Does this service operation, or one it calls, read rows of other tenants? */
function serviceReadsAcrossTenants(
  ctx: CrossTenantCtx,
  ref: { service: string; op: string },
  seen: Set<DomainServiceOperationIR>,
): boolean {
  const op = serviceOp(ctx.domainServices, ref);
  if (!op || seen.has(op)) return false;
  seen.add(op);
  let found = false;
  for (const stmt of op.body) {
    walkStmtExprsDeep(stmt, (x) => {
      if (found || x.kind !== "call") return;
      if (x.callKind === "domain-service" && x.serviceRef) {
        found = serviceReadsAcrossTenants(ctx, x.serviceRef, seen);
      } else if (x.callKind === "repo-read") {
        const r = x.repoRead;
        found = readsAcrossTenants(ctx, r.aggregate, {
          own: [r, r.key, r.bypassRead],
          method: r.method,
          retrievalName: r.retrievalName,
        });
      }
    });
  }
  return found;
}

/** Can a value of this type hold an aggregate row? */
function holdsRow(t: TypeIR): boolean {
  switch (t.kind) {
    case "entity":
      return true;
    case "array":
      return holdsRow(t.element);
    case "optional":
      return holdsRow(t.inner);
    case "genericInstance":
      return holdsRow(t.arg);
    case "union":
      return t.variants.some(holdsRow);
    case "primitive":
    case "id":
    case "enum":
    case "valueobject":
    case "none":
    case "slot":
    case "action":
      return false;
    default: {
      const unhandled: never = t;
      return unhandled;
    }
  }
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
  /** The bindings in scope that hold a row (or rows) of any tenant. */
  readonly rows: Set<string>;
  /** Those of them the enclosing block already held. */
  readonly outer: ReadonlySet<string>;
}

const nested = (w: Walk): Walk => ({ ctx: w.ctx, rows: new Set(w.rows), outer: w.rows });

/** Bind `name`: a name bound again holds what it was last bound to.  A name the
 *  enclosing block holds a row under keeps its mark: the branches of one
 *  statement share a scope here, and the other branch may still mean that row. */
function bind(w: Walk, name: string, acrossTenants: boolean): void {
  if (acrossTenants) w.rows.add(name);
  else if (!w.outer.has(name)) w.rows.delete(name);
}

/** Bind the result of a call: it holds a row of any tenant when its type can
 *  hold a row and the call was given, or read, one. */
function bindResult(w: Walk, result: CallResultBindingIR | undefined, across: boolean): void {
  if (result) bind(w, result.name, holdsRow(result.type) && across);
}

/** What one statement binds and writes; a `Record` so a new statement kind has
 *  to say.  `body` is the scope of the statement's own nested blocks. */
const STMT: {
  [K in WorkflowStmtIR["kind"]]: (
    s: Extract<WorkflowStmtIR, { kind: K }>,
    w: Walk,
    body: Walk,
  ) => CrossTenantWrite[];
} = {
  "repo-let": (s, w) => {
    const read = {
      own: [s.key, s.bypassRead],
      method: s.method,
      retrievalName: s.retrievalName,
    };
    bind(w, s.name, readsAcrossTenants(w.ctx, s.aggName, read));
    return [];
  },
  "repo-run": (s, w) => {
    const read = { own: [s], retrievalName: s.retrievalName };
    bind(w, s.name, readsAcrossTenants(w.ctx, s.aggName, read));
    return [];
  },
  "if-let": (s, w, body) => {
    const read = {
      own: [s.key, s.bypassRead],
      method: s.findMethod,
      retrievalName: s.retrievalName,
    };
    // Over a bound local (`if let j = x`) the statement reads nothing: `j` is
    // the row `x` holds.
    const across =
      s.op === "bound"
        ? s.retrievalArgs.some((x) => carries(w.ctx, x, w.rows))
        : readsAcrossTenants(w.ctx, s.aggName, read);
    bind(body, s.var, across);
    return [];
  },
  "for-each": (s, w, body) => {
    bind(body, s.var, carries(w.ctx, s.iterable, w.rows));
    return [];
  },
  "variant-match": (s, w, body) => {
    const across = carries(w.ctx, s.subject, w.rows);
    for (const arm of s.arms) if (arm.binding) bind(body, arm.binding, across);
    return [];
  },
  "expr-let": (s, w) => {
    const writes = serviceWrites(w.ctx, s.expr, w.rows);
    // A value read off a row (`j.code`) is not the row.
    bind(w, s.name, holdsRow(s.type) && carries(w.ctx, s.expr, w.rows));
    return writes;
  },
  "op-call": (s, w) => {
    const across = w.rows.has(s.target);
    bindResult(w, s.result, across);
    return across ? [{ row: s.target, what: `${s.aggName}.${s.op}()` }] : [];
  },
  "repo-delete": (s, w) => {
    if (!carries(w.ctx, s.entity, w.rows)) return [];
    return s.entity.kind === "ref"
      ? [{ row: s.entity.name, what: `remove(${s.entity.name})` }]
      : [{ what: "remove(…)" }];
  },
  "domain-service-call": (s, w) => {
    const writes = serviceWrites(w.ctx, s.call, w.rows);
    bindResult(w, s.result, carries(w.ctx, s.call, w.rows));
    return writes;
  },
  precondition: () => [],
  requires: () => [],
  emit: () => [],
  assign: () => [],
  "factory-let": (s, w) => {
    bind(w, s.name, false);
    return [];
  },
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
  const outside: CrossTenantWrite[] = [];
  const guarded = new Map<WorkflowStmtIR, { org: ExprIR; rows: string[] }>();
  const visit = (s: WorkflowStmtIR, org: ExprIR | undefined, scope: Walk): void => {
    const body = nested(scope);
    const writes = (STMT[s.kind] as (x: WorkflowStmtIR, w: Walk, body: Walk) => CrossTenantWrite[])(
      s,
      scope,
      body,
    );
    const named: string[] = [];
    for (const w of writes) {
      if (org === undefined || w.row === undefined) outside.push(w);
      else named.push(w.row);
    }
    if (org !== undefined && named.length > 0) guarded.set(s, { org, rows: named });
    const inner = s.kind === "with-org" ? s.org : org;
    walkWorkflowStmtChildren(s, { workflowStmt: (c) => visit(c, inner, body) });
  };
  const top: Walk = { ctx, rows: new Set(), outer: new Set() };
  for (const s of statements) visit(s, undefined, top);
  return { outside, guarded };
}
