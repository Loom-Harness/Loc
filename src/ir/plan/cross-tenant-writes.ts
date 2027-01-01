// Writes to a row that may be of another tenant than the one the body writes in
// (docs/tenancy.md → "Writing to a row inside a tenant block").
//
// A tenant-owned row is written by a caller of the row's own tenant.  Two rows
// may be of another one:
//
//   - a row read with `ignoring tenantOwned` (or `ignoring *`).  The clause widens
//     a READ and admits no write: the row is changed or removed only inside a
//     `with currentTenant = … { … }` block, which is refused at validation
//     (`outside`);
//   - a row a block writes and did not bind itself: it was read or created in the
//     tenant around the block, and the block's gates ask the caller's role in the
//     block's tenant.
//
// Inside a block both are checked at run time where the write is (`guarded`): the
// row must be of that block's tenant.

import type {
  BoundedContextIR,
  CallResultBindingIR,
  DomainServiceIR,
  DomainServiceOperationIR,
  ExprIR,
  TypeIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { tenantFieldName } from "../util/tenant-field.js";
import { hasTenantOwned, TENANT_OWNED_CAPABILITY } from "../util/tenant-stance.js";
import { walkExprDeep, walkStmtExprsDeep, walkWorkflowStmtChildren } from "../util/walk.js";
import { writtenName } from "../util/written-name.js";

export type CrossTenantCtx = Pick<
  BoundedContextIR,
  "aggregates" | "repositories" | "retrievals" | "domainServices"
>;

/** The binding that holds a row: its IR name, and the author's for a message. */
export interface RowBinding {
  readonly name: string;
  readonly written: string;
}

/** One write to a row that may be of another tenant. */
export interface CrossTenantWrite {
  /** The binding that holds the row.  Absent when the write names the row by an
   *  expression (`remove(js.first)`): no binding is there to check. */
  readonly row?: RowBinding;
  /** The aggregate whose row is written. */
  readonly aggName: string;
  /** What the statement does, for a message: `Job.close()`, `remove(j)`. */
  readonly what: string;
  /** The row was not read across tenants: it is bound outside the block. */
  readonly boundOutside?: true;
}

export interface CrossTenantWritePlan {
  /** Writes that are refused: of a widened row outside every tenant block, and of
   *  a row no binding holds wherever it stands. */
  readonly outside: readonly CrossTenantWrite[];
  /** Writes inside a block, by statement: the rows that must be of tenant `org`, and
   *  the field of theirs that names it. */
  readonly guarded: ReadonlyMap<
    WorkflowStmtIR,
    { readonly org: ExprIR; readonly rows: readonly RowBinding[]; readonly tenantField: string }
  >;
  /** Every name the body binds to a row of any tenant. */
  readonly rows: ReadonlySet<string>;
}

type Stance = { bypassAll?: boolean; bypassCaps?: readonly string[] } | undefined;

/** Does a read of this stance answer rows of every tenant? */
export const dropsTenant = (s: Stance): boolean =>
  s?.bypassAll === true || (s?.bypassCaps ?? []).includes(TENANT_OWNED_CAPABILITY);

/** Do the rows of `aggName` belong to a tenant? */
function isTenantOwned(ctx: CrossTenantCtx, aggName: string): boolean {
  const agg = ctx.aggregates.find((a) => a.name === aggName);
  return agg !== undefined && hasTenantOwned(agg);
}

/** Does this read answer rows of other tenants?  The stance sits on the read
 *  itself, on the declared find it names, or on the retrieval it runs. */
export function readsAcrossTenants(
  ctx: CrossTenantCtx,
  aggName: string,
  read: {
    own?: readonly Stance[];
    method?: string | undefined;
    retrievalName?: string | undefined;
  },
): boolean {
  if (!isTenantOwned(ctx, aggName)) return false;
  const find = ctx.repositories
    .find((r) => r.aggregateName === aggName)
    ?.finds.find((f) => f.name === read.method);
  const retrieval = ctx.retrievals?.find((r) => r.name === read.retrievalName);
  return [...(read.own ?? []), find, retrieval].some(dropsTenant);
}

/** The declared finds and the retrievals over `aggName` that answer rows of other
 *  tenants, by their IR names. */
export function widenedReadsOf(
  ctx: CrossTenantCtx,
  aggName: string,
): { readonly finds: readonly string[]; readonly retrievals: readonly string[] } {
  if (!isTenantOwned(ctx, aggName)) return { finds: [], retrievals: [] };
  return {
    finds: ctx.repositories
      .filter((r) => r.aggregateName === aggName)
      .flatMap((r) => r.finds.filter(dropsTenant).map((f) => f.name)),
    retrievals: (ctx.retrievals ?? [])
      .filter((r) => r.targetType.kind === "entity" && r.targetType.name === aggName)
      .filter(dropsTenant)
      .map((r) => r.name),
  };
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

/** The tenant block a row was bound in; undefined outside every block. */
type Block = Extract<WorkflowStmtIR, { kind: "with-tenant" }> | undefined;

interface Walk {
  readonly ctx: CrossTenantCtx;
  /** The innermost tenant block the statement stands in. */
  readonly block: Block;
  /** The blocks the row under each name was bound in: several when a name may
   *  hold one of several rows. */
  readonly boundIn: Map<string, ReadonlySet<Block>>;
  /** The bindings in scope that hold a row (or rows) of any tenant. */
  readonly rows: Set<string>;
  /** Those of them the enclosing block already held. */
  readonly outer: ReadonlySet<string>;
}

const nested = (w: Walk, block: Block): Walk => ({
  ctx: w.ctx,
  block,
  boundIn: new Map(w.boundIn),
  rows: new Set(w.rows),
  outer: w.rows,
});

/** The blocks the rows `e` mentions were bound in; `w`'s own when it mentions
 *  none, since it then reads or makes the row here. */
function blocksOf(w: Walk, ...es: readonly ExprIR[]): ReadonlySet<Block> {
  const found = new Set<Block>();
  for (const e of es) {
    walkExprDeep(e, (n) => {
      if (n.kind !== "ref" || !ROW_REFS.has(n.refKind)) return;
      for (const b of w.boundIn.get(n.name) ?? []) found.add(b);
    });
  }
  return found.size > 0 ? found : new Set([w.block]);
}

/** Does a write here to a row of `aggName` bound in `blocks` cross into the
 *  block?  Outside every block there is one tenant, the frame's. */
function crossesInto(w: Walk, aggName: string, blocks: ReadonlySet<Block>): boolean {
  if (w.block === undefined || [...blocks].every((b) => b === w.block)) return false;
  return isTenantOwned(w.ctx, aggName);
}

/** Bind `name`: a name bound again holds what it was last bound to.  A name the
 *  enclosing block holds a row under keeps its mark: the branches of one
 *  statement share a scope here, and the other branch may still mean that row. */
function bind(
  w: Walk,
  name: string,
  acrossTenants: boolean,
  blocks: ReadonlySet<Block> = new Set([w.block]),
): void {
  w.boundIn.set(name, new Set([...blocks, ...(w.boundIn.get(name) ?? [])]));
  if (acrossTenants) w.rows.add(name);
  else if (!w.outer.has(name)) w.rows.delete(name);
}

/** Bind the result of a call: it holds a row of any tenant when its type can
 *  hold a row and the call was given, or read, one. */
function bindResult(
  w: Walk,
  result: CallResultBindingIR | undefined,
  across: boolean,
  blocks: ReadonlySet<Block>,
): void {
  if (result) bind(w, result.name, holdsRow(result.type) && across, blocks);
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
    bind(body, s.var, across, s.op === "bound" ? blocksOf(w, ...s.retrievalArgs) : undefined);
    return [];
  },
  "for-each": (s, w, body) => {
    // A tenant loop hands out ids, never a row another tenant owns.
    if (s.over === "rows")
      bind(body, s.var, carries(w.ctx, s.iterable, w.rows), blocksOf(w, s.iterable));
    else bind(body, s.var, false);
    return [];
  },
  "variant-match": (s, w, body) => {
    const across = carries(w.ctx, s.subject, w.rows);
    const blocks = blocksOf(w, s.subject);
    for (const arm of s.arms) if (arm.binding) bind(body, arm.binding, across, blocks);
    return [];
  },
  "expr-let": (s, w) => {
    // A value read off a row (`j.code`) is not the row.
    bind(w, s.name, holdsRow(s.type) && carries(w.ctx, s.expr, w.rows), blocksOf(w, s.expr));
    return [];
  },
  "op-call": (s, w) => {
    const across = w.rows.has(s.target);
    const blocks = w.boundIn.get(s.target) ?? new Set([w.block]);
    bindResult(w, s.result, across, blocks);
    return across || crossesInto(w, s.aggName, blocks)
      ? [
          {
            row: { name: s.target, written: writtenName(s) },
            aggName: s.aggName,
            what: `${s.aggName}.${s.op}()`,
          },
        ]
      : [];
  },
  "repo-delete": (s, w) => {
    const across = carries(w.ctx, s.entity, w.rows);
    if (!across && !crossesInto(w, s.aggName, blocksOf(w, s.entity))) return [];
    if (s.entity.kind === "ref") {
      const written = writtenName(s.entity);
      return [
        { row: { name: s.entity.name, written }, aggName: s.aggName, what: `remove(${written})` },
      ];
    }
    return [
      { aggName: s.aggName, what: "remove(…)", ...(across ? {} : { boundOutside: true as const }) },
    ];
  },
  // A service changes nothing, and a bare call drops what it gives back.
  "domain-service-call": () => [],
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
  "with-tenant": () => [],
  "with-user": () => [],
};

/** The writes of one body to rows that may be of another tenant. */
export function crossTenantWrites(
  statements: readonly WorkflowStmtIR[],
  ctx: CrossTenantCtx,
): CrossTenantWritePlan {
  const outside: CrossTenantWrite[] = [];
  const guarded = new Map<
    WorkflowStmtIR,
    { org: ExprIR; rows: RowBinding[]; tenantField: string }
  >();
  const rows = new Set<string>();
  const visit = (s: WorkflowStmtIR, scope: Walk): void => {
    const org = scope.block?.org;
    const body = nested(scope, s.kind === "with-tenant" ? s : scope.block);
    const writes = (STMT[s.kind] as (x: WorkflowStmtIR, w: Walk, body: Walk) => CrossTenantWrite[])(
      s,
      scope,
      body,
    );
    const named: RowBinding[] = [];
    for (const w of writes) {
      if (org === undefined || w.row === undefined) outside.push(w);
      else named.push(w.row);
    }
    if (org !== undefined && named.length > 0) {
      const written = ctx.aggregates.find((a) => a.name === writes[0]!.aggName);
      // A guard that cannot say what it compares is never left out.
      if (!written) throw new Error(`'${writes[0]!.what}' writes a row of no aggregate in reach`);
      guarded.set(s, { org, rows: named, tenantField: tenantFieldName(written) });
    }
    walkWorkflowStmtChildren(s, { workflowStmt: (c) => visit(c, body) });
    for (const held of [scope, body]) for (const name of held.rows) rows.add(name);
  };
  const top: Walk = {
    ctx,
    block: undefined,
    boundIn: new Map(),
    rows: new Set(),
    outer: new Set(),
  };
  for (const s of statements) visit(s, top);
  return { outside, guarded, rows };
}

/** Whether `body` answers a row it read across tenants, or something off one. */
export function answersAcrossTenants(
  body: { readonly statements: readonly WorkflowStmtIR[]; readonly returnValue?: ExprIR },
  ctx: CrossTenantCtx,
): boolean {
  return (
    body.returnValue !== undefined &&
    carries(ctx, body.returnValue, crossTenantWrites(body.statements, ctx).rows)
  );
}
