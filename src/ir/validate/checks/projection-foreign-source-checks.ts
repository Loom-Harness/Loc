// A projection reads only rows it may join in the database
// (`loom.projection-foreign-source`).
//
// A projection may read an aggregate of its own context or of a SIBLING
// context (same subdomain).  Two reads are refused, one slug each, decided by
// the plan's `gatheredRead`:
//
//   #other-subdomain   — the source or a join belongs to a context of another
//                        subdomain.  Other subdomains never join in the
//                        database: the reader folds a local copy from the
//                        producer's published events, sends one of its
//                        queries, or reads its API.
//   #other-deployable  — the producer is a sibling the deployable does not
//                        host.  A read across deployables goes through the
//                        producer's API, which no target generates.

import { diagMessage } from "../../../diagnostics/messages.js";
import { gatheredRead, subdomainLookup } from "../../plan/gathered-read.js";
import type { DeclaredSystemIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateProjectionForeignSources(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  const subdomainOf = subdomainLookup(sys);
  for (const ctx of contexts) {
    for (const p of ctx.projections ?? []) {
      for (const s of gatheredRead(p, ctx, { contexts, subdomainOf })) {
        if (s.relation !== "otherSubdomain") continue;
        diags.push({
          severity: "error",
          code: "loom.projection-foreign-source",
          message: diagMessage("loom.projection-foreign-source#other-subdomain", {
            projection: `${ctx.name}.${p.name}`,
            source: s.aggregate.name,
            producer: s.context,
            subdomain: subdomainOf(s.context) ?? "",
            reader: subdomainOf(ctx.name) ?? "",
          }),
          source: `${ctx.name}/${p.name}`,
          origin: p.origin,
        });
      }
    }
  }
  for (const dep of sys.deployables) {
    if (dep.targetName !== undefined) continue;
    for (const ctxName of dep.contextNames) {
      const ctx = contexts.find((c) => c.name === ctxName);
      for (const p of ctx?.projections ?? []) {
        const read = gatheredRead(p, ctx!, { contexts, subdomainOf, deployment: { sys, dep } });
        for (const s of read) {
          if (s.relation === "otherSubdomain" || s.form !== "api") continue;
          diags.push({
            severity: "error",
            code: "loom.projection-foreign-source",
            message: diagMessage("loom.projection-foreign-source#other-deployable", {
              projection: `${ctxName}.${p.name}`,
              source: s.aggregate.name,
              producer: s.context,
              deployable: dep.name,
            }),
            source: `${sys.name}/${dep.name}`,
            origin: p.origin,
          });
        }
      }
    }
  }
}
