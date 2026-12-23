// `loom.anonymous-route-tenant-data` — a route answered without sign-in that
// reads or writes tenant-owned rows (row 430).
//
// `requires true` opens a route to an anonymous caller on an `auth: required`
// deployable (`admitsAnonymous`, `src/ir/plan/entry-surface.ts`).  Such a caller
// has no principal and no tenant, so there is no tenant floor its reads could
// take and no tenant its writes could stamp: a route that reaches a
// `tenantOwned` aggregate (its own rows, or through its body) is refused here,
// and so is one that reads a folded projection's rows, unless every event the
// projection folds belongs to no org (`foldTenancyVerdict` answers `exempt`):
// such rows carry no tenant and are shared data.

import { diagMessage } from "../../../diagnostics/messages.js";
import { foldTenancyVerdict } from "../../enrich/fold-tenancy.js";
import { entrySurface, requiresSignIn } from "../../plan/entry-surface.js";
import type { BoundedContextIR, SystemIR } from "../../types/loom-ir.js";
import { projectionSourceContext } from "../../util/projection-source.js";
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
      const foldOwned = (context: string | undefined, name: string): string[] => {
        const fold = ctxByName.get(context ?? "")?.projections.find((p) => p.name === name);
        return fold && foldTenancyVerdict(fold, sys) === "exempt" ? [] : [name];
      };
      const tenantOwned = e.rowScopes.flatMap((t) => {
        // A workflow's instance rows carry the org of what started them.
        if (t.kind === "workflowInstance") return [t.workflow];
        if (t.kind === "projectionRows") return foldOwned(t.context, t.projection);
        const agg = ctxByName.get(t.context)?.aggregates.find((a) => a.name === t.aggregate);
        return agg && classifyTenantStance(agg, sys) === "tenantOwned" ? [t.aggregate] : [];
      });
      // A projection over another projection's rows (`from Board as b`) names
      // them in its query, not in its row scopes.
      const host = ctxByName.get(e.owner.context ?? "");
      const read = host?.projections.find((p) => p.name === e.owner.projection);
      if (host && read?.query?.sourceKind === "projection" && read.query.source) {
        const home = projectionSourceContext(read, host, [...ctxByName.values()]);
        tenantOwned.push(...foldOwned(home?.name, read.query.source));
      }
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
