// Phase ⑥ fold-tenancy fact — which folded projections are tenant-scoped, and
// how a scoped fold row carries, keys and reads its tenant.
//
// A folded projection (`projection P keyed by k { on(e: Ev) { … } }`) writes
// rows no tenant command owns: the fold runs when an event is dispatched.  Under
// a tenancy, an event raised by a `tenantOwned` aggregate (state or
// event-sourced) carries its tenant as METADATA — the dispatching frame's event
// origin (`tenantid` on the outbox row and the CloudEvents envelope; the stream's tenant for an event-sourced stream, see
// `stream-tenancy.ts`).  A scoped fold therefore:
//
//   - stamps every row it writes with the event's tenant: `tenant_id` from the
//     origin's tenant — the column a `tenantOwned` table carries;
//   - keys the row by `(tenant_id, <key>)`, so two tenants folding the same
//     business key never share a row;
//   - reads through `scope` (`foldRowReadScope` in `read-scope.ts`): the tenant
//     floor over the row's `tenantId`, exactly the predicate a `tenantOwned`
//     table read applies.
//
// The verdict (`foldTenancyVerdict`) reads each folded event's tenant from the
// one event-tenant fact (`eventOrg`, `src/ir/util/tenant-stance.ts`), across the whole system (a
// fold may consume another context's events over a channel):
//
//   - `unscoped` — no tenancy;
//   - `exempt`   — every folded event is tenant-less (`crossTenant`): there is no
//                  tenant to leak, so the fold carries no tenant column and
//                  reads unscoped;
//   - `scoped`   — some folded event carries a tenant.  What the tenant-less ones
//                  beside it write is stored once for every tenant and read
//                  beside each tenant's row (`src/ir/plan/fold-parts.ts`).
//
// An event a fold names but no context declares counts as carrying a tenant:
// scoping is the fail-closed default.

import type { EventIR, ProjectionIR, SystemIR } from "../types/loom-ir.js";
import { isMaterializedProjection } from "../types/loom-ir.js";
import { eventOrg } from "../util/tenant-stance.js";
import { foldRowReadScope, type ReadScope } from "./read-scope.js";
import { STREAM_TENANT_METADATA, type StreamTenantMetadataField } from "./stream-tenancy.js";

export type FoldTenancyVerdict = "unscoped" | "exempt" | "scoped";

/** The events a fold consumes, split by their tenant (`Ctx.Event` names; an
 *  event no context declares is listed under `tenant` by its bare name). */
export interface FoldEventOrgs {
  org: string[];
  none: string[];
}

/** The tenancy fact of one scoped folded projection. */
export interface FoldTenancy {
  projection: string;
  /** The tenant column every fold row carries (`tenant_id`, NOT NULL and part
   *  of the primary key), named like a `tenantOwned` table's. */
  metadata: readonly StreamTenantMetadataField[];
  /** The principal claim the floor compares `tenantId` against. */
  claim: string;
  /** The restrictions every read of the projection's rows applies. */
  scope: ReadScope;
}

/** The events `proj` folds, split by the tenant each carries under `sys`. */
export function foldEventOrgs(
  proj: ProjectionIR,
  sys: Pick<SystemIR, "tenancy" | "subdomains">,
): FoldEventOrgs {
  const declared = new Map<string, { ctx: string; ev: EventIR }>();
  for (const sd of sys.subdomains)
    for (const ctx of sd.contexts)
      for (const ev of ctx.events)
        if (!declared.has(ev.name)) declared.set(ev.name, { ctx: ctx.name, ev });
  const out: FoldEventOrgs = { org: [], none: [] };
  for (const name of new Set(proj.handlers.map((h) => h.event))) {
    const hit = declared.get(name);
    if (!hit) out.org.push(name);
    else out[eventOrg(sys, hit.ev) === "org" ? "org" : "none"].push(`${hit.ctx}.${name}`);
  }
  return out;
}

/** The tenancy verdict of a folded projection under `sys` (see the header). */
export function foldTenancyVerdict(
  proj: ProjectionIR,
  sys: Pick<SystemIR, "tenancy" | "subdomains">,
): FoldTenancyVerdict {
  if (!sys.tenancy || !isMaterializedProjection(proj)) return "unscoped";
  const e = foldEventOrgs(proj, sys);
  return e.org.length === 0 && e.none.length > 0 ? "exempt" : "scoped";
}

/** The tenant-less events a scoped fold folds, by the names its handlers take
 *  them under (`ProjectionIR.foldSharedEvents`). */
export function sharedFoldEvents(
  proj: ProjectionIR,
  sys: Pick<SystemIR, "tenancy" | "subdomains">,
): Pick<ProjectionIR, "foldSharedEvents"> {
  const names = foldEventOrgs(proj, sys).none.map((n) => n.slice(n.lastIndexOf(".") + 1));
  return names.length > 0 ? { foldSharedEvents: names } : {};
}

/** The tenancy fact of a folded projection, or undefined when its rows carry
 *  no tenant.  Reads the claim enrichment recorded (`foldTenantClaim`). */
export function foldTenancyFor(proj: ProjectionIR): FoldTenancy | undefined {
  const claim = proj.foldTenantClaim;
  if (claim === undefined || !isMaterializedProjection(proj)) return undefined;
  return {
    projection: proj.name,
    metadata: STREAM_TENANT_METADATA,
    claim,
    scope: foldRowReadScope(proj.name, claim),
  };
}

/** One equality term of a fold row's read scope: the row column `column`
 *  (aggregate-field spelling `field`) equals the principal's `claim`. */
export interface FoldFloorTerm {
  field: string;
  column: string;
  claim: string;
}

/** The read scope of a scoped fold as column equalities — the shape every
 *  backend's projection read spells (`WHERE tenant_id = <principal claim>`).
 *  A fold row's scope is the tenant floor alone (`foldRowReadScope`); any other
 *  restriction is an internal invariant violation, never silently dropped. */
export function foldFloorTerms(t: FoldTenancy): FoldFloorTerm[] {
  return t.scope.restrictions.map((r) => {
    const p = r.predicate;
    if (
      r.kind !== "tenancy" ||
      r.tenancy !== "tenant" ||
      p?.kind !== "binary" ||
      p.left.kind !== "member" ||
      p.left.receiver.kind !== "this" ||
      p.right.kind !== "member"
    )
      throw new Error(`fold row read scope of '${t.projection}' is not the tenant floor`);
    const field = p.left.member;
    const column = t.metadata.find((m) => m.field === field)?.column;
    if (column === undefined)
      throw new Error(`fold row read scope of '${t.projection}' names no tenant column '${field}'`);
    return { field, column, claim: p.right.member };
  });
}

/** The tenant column every scoped fold row is keyed by (`tenant_id`), with its
 *  aggregate-field spelling. */
export function foldTenantColumns(t: FoldTenancy): { tenant: StreamTenantMetadataField } {
  return { tenant: t.metadata[0]! };
}
