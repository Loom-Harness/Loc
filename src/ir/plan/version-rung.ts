// What the version rung of the gate ladder means on the wire, and the
// operating-scope switch a request may carry.
//
// The version rung (`gate-ladder.ts`, step 6) is where a write compares the
// client's `If-Match` entity-tag with the loaded row's version.  Which write
// paths read the header is `ir/enrich/version-check.ts`'s decision; this module
// states the rest of the convention every backend answers alike:
//
//   - `If-Match` is optional.  Absent, or `*`, there is no client check: the
//     save is still guarded on the version the handle was loaded at.
//   - A strong tag `"3"`, a weak tag `W/"3"` and a bare `3` all name version 3
//     ({@link IF_MATCH_PATTERN}); anything else is 400 `malformed-if-match`.
//   - A tag that names another version than the stored one is 409
//     `version-conflict`, and so is a save that loses the write-time race.
//   - The by-id read of an aggregate whose writes read `If-Match` sends the
//     row's version as a strong `ETag` ({@link getByIdSendsETag}), so a client
//     has the value to send back.
//
// The operating-scope switch: `currentTenant` is the tenant a request
// operates in, switched by the `x-tenant-context` header.  A backend consults the
// header wherever anything reads the operating tenant (`tenantContextPlan`), the
// `tenantOwned` floor included.  The contract declares it only where the
// model itself reads `currentTenant` ({@link tenantContextDeclared}): a
// system whose only reader is the floor admits no tenant but the caller's own,
// so the header changes nothing a client can use.

import { operationVersionCheck, readsIfMatch } from "../enrich/version-check.js";
import type { AggregateIR, ExprIR, OperationIR, SystemIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { isCurrentTenantRead } from "../util/current-tenant.js";
import { forEachContextExpr } from "../util/model-exprs.js";
import { TENANT_OWNED_CAPABILITY } from "../util/tenant-stance.js";
import { walkExprChildren, walkStmtExprsDeep } from "../util/walk.js";
import type { Entry } from "./entry-surface.js";

/** The `If-Match` value that waives the client check. */
export const IF_MATCH_ANY = "*";

/** The grammar of an `If-Match` value naming one version, as regular-
 *  expression source: a strong tag, a weak tag or a bare number.  The first
 *  or second group is the version. */
export const IF_MATCH_PATTERN = String.raw`^(?:W\/)?(?:"(\d+)"|(\d+))$`;

/** The by-id read of `agg` sends the row's version as an `ETag`: exactly when
 *  its operations read `If-Match`, so the tag a client reads is the one it
 *  sends back. */
export function getByIdSendsETag(agg: AggregateIR): boolean {
  return readsIfMatch(operationVersionCheck(agg));
}

/** An entry's part of the concurrency convention. */
export interface EntryConcurrency {
  /** The entry reads `If-Match` (optional) on its version rung. */
  readonly ifMatch: boolean;
  /** The entry answers with the row's version as an `ETag`. */
  readonly etag: boolean;
}

/** The concurrency convention on `entry`, whose own aggregate is `agg`. */
export function entryConcurrency(
  entry: Entry,
  agg: AggregateIR | undefined,
  _op?: OperationIR,
): EntryConcurrency {
  return {
    ifMatch: entry.ladder.some((r) => r.step === "version"),
    etag: entry.kind === "getById" && !!agg && getByIdSendsETag(agg),
  };
}

/** The contract declares the `x-tenant-context` switch: the system has tenancy
 *  and an expression the model wrote — not the `tenantOwned` floor or its
 *  stamp — reads `currentTenant`. */
export function tenantContextDeclared(sys: DeclaredSystem): boolean {
  let declared = DECLARED.get(sys);
  if (declared === undefined) {
    declared = readsAnywhere(sys);
    DECLARED.set(sys, declared);
  }
  return declared;
}

type DeclaredSystem = Pick<SystemIR, "subdomains" | "tenancy">;

/** One answer per system: every entry's rules ask, and the answer takes a walk
 *  of every expression in the model. */
const DECLARED = new WeakMap<DeclaredSystem, boolean>();

function readsAnywhere(sys: DeclaredSystem): boolean {
  if (!sys.tenancy?.claimField) return false;
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) {
      const derived = derivedTenancyExprs(ctx.aggregates);
      let found = false;
      forEachContextExpr(ctx, (v) => {
        const pruned = TENANCY_SITES.has(v.site) ? derived : NONE;
        if (!found && readsTenantContext(v.expr, pruned)) found = true;
      });
      if (found) return true;
    }
  }
  return false;
}

/** The sites a capability-contributed tenancy expression can sit at.  An
 *  expression elsewhere is the author's, whatever it looks like. */
const TENANCY_SITES: ReadonlySet<string> = new Set([
  "AggregateIR.contextFilters",
  "AggregateIR.contextFilterRefs",
  "AggregateIR.tenancyFloor",
  "ContextStampAssignmentIR.value",
]);
const NONE: ReadonlySet<string> = new Set();

/** `e` reads `currentTenant` outside the `derived` subtrees. */
function readsTenantContext(e: ExprIR, derived: ReadonlySet<string>): boolean {
  if (isDerived(e, derived)) return false;
  if (isCurrentTenantRead(e)) return true;
  let hit = false;
  walkExprChildren(e, {
    expr: (c) => {
      if (!hit && readsTenantContext(c, derived)) hit = true;
    },
    stmt: (st) =>
      walkStmtExprsDeep(st, (x) => {
        if (!hit && isCurrentTenantRead(x) && !isDerived(x, derived)) hit = true;
      }),
  });
  return hit;
}

/** `e` says what one of the `derived` expressions says.  Serialising `e` costs
 *  its whole subtree, so a model with nothing derived serialises nothing. */
function isDerived(e: ExprIR, derived: ReadonlySet<string>): boolean {
  return derived.size > 0 && derived.has(JSON.stringify(e));
}

/** The expressions the `tenantOwned` capability contributes, by shape: a
 *  context's aggregates can be reached through more than one copy, so the
 *  walk compares what an expression says, not which object holds it: its filter (with
 *  its criterion's arguments, or the floor that replaced it) and its stamp of
 *  the tenant column. */
function derivedTenancyExprs(aggs: readonly AggregateIR[]): Set<string> {
  const exprs = new Set<ExprIR>();
  for (const a of aggs) {
    if (!loweredAggregate(a).contextFilterOrigins.includes(TENANT_OWNED_CAPABILITY)) continue;
    loweredAggregate(a).contextFilters.forEach((f, i) => {
      if (loweredAggregate(a).contextFilterOrigins[i] !== TENANT_OWNED_CAPABILITY) return;
      exprs.add(f);
      for (const arg of loweredAggregate(a).contextFilterRefs[i]?.args ?? []) exprs.add(arg);
    });
    if (a.tenancyFloor) exprs.add(a.tenancyFloor);
    for (const st of a.contextStamps ?? []) {
      for (const as of st.assignments) {
        if (isCurrentTenantRead(as.value)) exprs.add(as.value);
      }
    }
  }
  return new Set([...exprs].map((e) => JSON.stringify(e)));
}
