// Gates on tenant-less data (docs/tenancy.md → "An event's tenant and shared data").
//
// A shared aggregate (one not tenant-owned) is read by every tenant, so no tenant frames a request
// on it: a gate there may read the token's `permissions` (and the caller's
// identity), but `currentUser.role` — the caller's role IN a tenant, read from
// their membership — and `currentTenant` name a tenant the shared row
// does not belong to.  Either would admit or refuse a caller by whichever tenant
// the request happened to arrive in.  The registry is exempt: each of its rows
// is a tenant, and the role there is the caller's role in that row's tenant.
//
// A create of the registry founds a tenant, so no tenant exists yet to operate in,
// and where a membership aggregate makes `currentUser.role` the caller's role
// in a tenant, none exists to hold a role in: its own gate reads the token only.
//
// The same holds for the other rows that can have no tenant:
//   - the instances of a workflow some `create` entry starts from a tenant-less
//     frame (a timer tick or a shared event, `tenantlessBodies`): its
//     header read gate covers instances that belong to no tenant;
//   - the dead letters, once a durable channel carries a tenant-less event or a
//     tenant-less reaction exists anywhere in the system: a delivery parked
//     there belongs to no tenant, and the `DeadLetter` gates read every parked
//     row.

import { diagMessage } from "../../../diagnostics/messages.js";
import { DEAD_LETTER } from "../../../util/builtin-type-names.js";
import { PRINCIPAL_ROLE } from "../../../util/principal.js";
import { aggregateIsOrgless } from "../../plan/event-org.js";
import { membershipRole } from "../../plan/membership-role.js";
import { tenantlessBodies } from "../../plan/tenant-scope.js";
import type { AggregateIR, BoundedContextIR, ExprIR, SystemIR } from "../../types/loom-ir.js";
import { loweredWorkflow } from "../../types/lowered.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { isCurrentTenantRead } from "../../util/current-tenant.js";
import { concretesOf } from "../../util/inheritance.js";
import { callerGates, lifecycleGates } from "../../util/op-gates.js";
import { isRegistry } from "../../util/tenancy-registry.js";
import { eventOrg } from "../../util/tenant-stance.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** What a tenant-less gate may not read. */
type OrgRead = "currentUser.role" | "currentTenant";

/** The first tenant-scoped read in `e`, if any. */
function orgRead(e: ExprIR | undefined): OrgRead | undefined {
  let hit: OrgRead | undefined;
  walkExprDeep(e, (x) => {
    if (hit) return;
    if (isCurrentTenantRead(x)) hit = "currentTenant";
    else if (
      x.kind === "member" &&
      x.member === PRINCIPAL_ROLE &&
      x.receiver.kind === "ref" &&
      x.receiver.refKind === "current-user"
    )
      hit = "currentUser.role";
  });
  return hit;
}

/** Every gate expression on `agg`, with the site it is written at. */
function gatesOf(
  agg: AggregateIR,
  ctx: BoundedContextIR,
): { site: string; expr: ExprIR | undefined }[] {
  const mine = <T extends { aggregate: string }>(xs: readonly T[] | undefined): T[] =>
    (xs ?? []).filter((x) => x.aggregate === agg.name);
  return [
    ...callerGates(agg).map((g) => ({ site: g.source, expr: g.expr })),
    ...mine(ctx.policyReadGates).map((g) => ({ site: g.source, expr: g.gate })),
    ...mine(ctx.policyWriteGates).map((g) => ({ site: g.source, expr: g.gate })),
    ...[...mine(ctx.policyReadLevels), ...mine(ctx.policyWriteLevels)].flatMap((g) => [
      { site: g.source, expr: g.when },
      { site: g.source, expr: g.where },
    ]),
    ...mine(ctx.policyRowRules).map((g) => ({ site: g.source, expr: g.where })),
  ];
}

/** True when a parked delivery can belong to no tenant: a durable channel
 *  carries a tenant-less event, or a reaction runs tenant-less (a tick or a
 *  shared event) and parks what it sends. */
function orglessDeadLetters(sys: SystemIR): boolean {
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  const carriesOrgless = contexts.some((c) =>
    (c.channels ?? []).some(
      (ch) =>
        ch.retention !== "ephemeral" &&
        ch.carries.some((n) => {
          const ev = c.events.find((e) => e.name === n);
          return ev !== undefined && eventOrg(sys, ev) === "none";
        }),
    ),
  );
  return carriesOrgless || contexts.some((c) => tenantlessBodies(c, sys).length > 0);
}

export function validateOrglessGates(sys: SystemIR, diags: LoomDiagnostic[]): void {
  if (!sys.tenancy) return;
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      for (const agg of ctx.aggregates) {
        // A row of an abstract base is a row of one of its subtypes, and a tenant
        // may own each of those.
        const rows = concretesOf(agg, ctx.aggregates);
        const holders = rows.length > 0 ? rows : [agg];
        if (!holders.some((a) => aggregateIsOrgless(sys, a, ctx.name))) continue;
        const seen = new Set<string>();
        for (const { site, expr } of gatesOf(agg, ctx)) {
          const read = orgRead(expr);
          if (!read || seen.has(site)) continue;
          seen.add(site);
          diags.push({
            severity: "error",
            code: "loom.tenancy-tenantless-gate",
            message: diagMessage("loom.tenancy-tenantless-gate", { name: agg.name, site, read }),
            source: `${ctx.name}/${agg.name}`,
            origin: agg.origin,
          });
        }
      }
      const registry = ctx.aggregates.find((a) => isRegistry(sys.tenancy, ctx.name, a.name));
      // Without a membership aggregate `currentUser.role` is a token claim,
      // which a founding gate may read.
      const membered = membershipRole(sys) !== undefined;
      if (registry) {
        const creates = new Set(
          [canonicalCreate(registry), ...(registry.creates ?? [])].filter((c) => c != null),
        );
        for (const create of creates) {
          const read = lifecycleGates(create)
            .map((g) => orgRead(g.expr))
            .find((r) => r === "currentTenant" || (r !== undefined && membered));
          if (!read) continue;
          diags.push({
            severity: "error",
            code: "loom.tenancy-tenantless-gate",
            message: diagMessage("loom.tenancy-tenantless-gate#registry-create", {
              registry: registry.name,
              create: create.name,
              read,
            }),
            source: `${ctx.name}/${registry.name}.${create.name}`,
            origin: create.origin ?? registry.origin,
          });
        }
      }
      for (const wf of ctx.workflows ?? []) {
        const orglessStart = tenantlessBodies(ctx, sys).some(
          (b) => b.workflow === wf && b.label.startsWith(`${wf.name}.create(`),
        );
        const read = orglessStart ? orgRead(loweredWorkflow(wf).instanceReadGate) : undefined;
        if (!read) continue;
        diags.push({
          severity: "error",
          code: "loom.tenancy-tenantless-gate",
          message: diagMessage("loom.tenancy-tenantless-gate#workflow", { name: wf.name, read }),
          source: `${ctx.name}/${wf.name}`,
          origin: wf.origin,
        });
      }
    }
  }
  if (!orglessDeadLetters(sys)) return;
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      const gates = [
        ...(ctx.policyReadGates ?? []).map((g) => ({
          site: g.source,
          expr: g.gate,
          aggregate: g.aggregate,
        })),
        ...(ctx.policyWriteGates ?? []).map((g) => ({
          site: g.source,
          expr: g.gate,
          aggregate: g.aggregate,
        })),
      ].filter((g) => g.aggregate === DEAD_LETTER);
      for (const { site, expr } of gates) {
        const read = orgRead(expr);
        if (!read) continue;
        diags.push({
          severity: "error",
          code: "loom.tenancy-tenantless-gate",
          message: diagMessage("loom.tenancy-tenantless-gate#dead-letter", { site, read }),
          source: `${ctx.name}/${DEAD_LETTER}`,
        });
      }
    }
  }
}
