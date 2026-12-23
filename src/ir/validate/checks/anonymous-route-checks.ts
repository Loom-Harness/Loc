// `loom.anonymous-route-tenant-data` — a route answered without sign-in that
// reads or writes tenant-owned rows (row 430).
//
// `requires true` opens a route to an anonymous caller on an `auth: required`
// deployable (`admitsAnonymous`, `src/ir/plan/entry-surface.ts`).  Such a caller
// has no principal and no tenant, so there is no tenant floor its reads could
// take and no tenant its writes could stamp: a route that reaches a
// `tenantOwned` aggregate (its own rows, or through its body) is refused here.

import { diagMessage } from "../../../diagnostics/messages.js";
import { entrySurface, requiresSignIn } from "../../plan/entry-surface.js";
import type { BoundedContextIR, SystemIR } from "../../types/loom-ir.js";
import { classifyTenantStance } from "../../util/tenant-stance.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateAnonymousRoutes(sys: SystemIR, diags: LoomDiagnostic[]): void {
  if (!sys.tenancy) return;
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const sd of sys.subdomains) for (const c of sd.contexts) ctxByName.set(c.name, c);
  const reported = new Set<string>();
  for (const d of sys.deployables) {
    if (!requiresSignIn(d, sys)) continue;
    const contexts = d.contextNames.flatMap((n) => ctxByName.get(n) ?? []);
    if (contexts.length === 0) continue;
    for (const e of entrySurface({ deployable: d, contexts, sys }).entries) {
      if (e.principal !== "anonymous" || e.role !== "api" || e.trigger.via !== "http") continue;
      const tenantOwned = e.rowScopes.flatMap((t) => {
        // Whether a projection may read another read model's rows at all is
        // `loom.tenancy-projection-over-scoped-fold` / `-workflow`'s to say.
        if (e.kind === "queryProjection" && t.kind !== "aggregate") return [];
        // A workflow's instance rows and a folded projection's rows carry the
        // tenant of the caller who wrote them under a system with a tenancy.
        if (t.kind === "workflowInstance") return [t.workflow];
        if (t.kind === "projectionRows") return [t.projection];
        const agg = ctxByName.get(t.context)?.aggregates.find((a) => a.name === t.aggregate);
        return agg && classifyTenantStance(agg, sys) === "tenantOwned" ? [t.aggregate] : [];
      });
      if (e.tenancy === "tenantOwned" && e.owner.aggregate) tenantOwned.unshift(e.owner.aggregate);
      const names = [...new Set(tenantOwned)];
      if (names.length === 0) continue;
      const route = `${e.trigger.method.toUpperCase()} ${e.trigger.path}`;
      if (reported.has(route)) continue;
      reported.add(route);
      diags.push({
        severity: "error",
        code: "loom.anonymous-route-tenant-data",
        message: diagMessage("loom.anonymous-route-tenant-data", {
          route,
          names: names.map((n) => `'${n}'`).join(", "),
        }),
        source: e.owner.context
          ? `${e.owner.context}/${e.owner.aggregate ?? e.owner.handler ?? ""}`
          : d.name,
      });
    }
  }
}
