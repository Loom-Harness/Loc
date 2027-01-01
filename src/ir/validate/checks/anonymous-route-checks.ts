// `loom.anonymous-route-tenant-data` — a route answered without sign-in that
// reads or writes tenant-owned rows (row 430).
//
// `requires true` opens a route to an anonymous caller on an `auth: required`
// deployable (`admitsAnonymous`, `src/ir/plan/anonymous-gates.ts`).  Such a caller
// has no principal and no tenant, so there is no tenant floor its reads could
// take and no tenant its writes could stamp: a route that reaches a
// `tenantOwned` aggregate (its own rows, through its body, or through a command or
// query the body sends, to another context too) is refused here, and so is one that starts a workflow keeping
// an instance (`entryWrites`): the instance carries its starter's tenant, so one
// with none would be shared by every anonymous starter.  A route that reads a
// folded projection's rows is refused unless every event the projection folds
// belongs to no tenant (`foldTenancyVerdict` answers `exempt`): such rows carry no
// tenant and are shared data.

import { diagMessage } from "../../../diagnostics/messages.js";
import { foldTenancyVerdict } from "../../enrich/fold-tenancy.js";
import { entryWrites, sentReads } from "../../plan/entry-rules.js";
import { entrySurface, requiresSignIn } from "../../plan/entry-surface.js";
import type { BoundedContextIR, SystemIR } from "../../types/loom-ir.js";
import { isTenantData } from "../../util/tenant-stance.js";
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
      const reached = [...e.rowScopes, ...sentReads(e, contexts), ...entryWrites(e, contexts)];
      const tenantOwned = reached.flatMap((t) => {
        // A workflow's instance rows carry the tenant of what started them.
        if (t.kind === "workflowInstance") return [t.workflow];
        if (t.kind === "projectionRows") {
          const fold = ctxByName.get(t.context)?.projections.find((p) => p.name === t.projection);
          return fold && foldTenancyVerdict(fold, t.context, sys) === "exempt"
            ? []
            : [t.projection];
        }
        const agg = ctxByName.get(t.context)?.aggregates.find((a) => a.name === t.aggregate);
        return agg && isTenantData(agg) ? [t.aggregate] : [];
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
          ? `${e.owner.context}/${e.owner.aggregate ?? e.owner.handler ?? e.owner.workflow ?? ""}`
          : d.name,
      });
    }
  }
}
