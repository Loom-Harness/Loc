// -------------------------------------------------------------------------
// A model type that takes a public contract name (`loom.contract-name-taken`).
//
// A value object and an enum are components of a deployable's OpenAPI document
// under their own name, in one namespace with the bodies the generator derives
// (`CreateOrderRequest`, `OrderPaged`).  One that takes such a name replaces
// the body, and the routes then refer to the wrong shape.  Checked per
// deployable, over the contexts it hosts, as the document is.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { contractComponents } from "../../plan/contract-components.js";
import type { EnrichedBoundedContextIR, EnrichedDeclaredSystemIR } from "../../types/loom-ir.js";
import { mergeContexts } from "../../util/merge-contexts.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateContractNames(
  sys: EnrichedDeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const byName = new Map<string, EnrichedBoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) byName.set(c.name, c);
  // Two deployables hosting one context describe one defect.
  const seen = new Set<string>();
  for (const dep of sys.deployables) {
    const contexts = dep.contextNames.flatMap((n) => byName.get(n) ?? []);
    if (contexts.length === 0) continue;
    const taken = new Map(contractComponents(mergeContexts(contexts)).map((c) => [c.name, c.what]));
    for (const ctx of contexts) {
      const types = [
        ...ctx.valueObjects.map((v) => ["value object", v.name] as const),
        ...ctx.enums.map((e) => ["enum", e.name] as const),
      ];
      for (const [kind, name] of types) {
        const what = taken.get(name);
        const id = `${ctx.name}/${name}`;
        if (what === undefined || seen.has(id)) continue;
        seen.add(id);
        diags.push({
          severity: "error",
          message: diagMessage("loom.contract-name-taken", { kind, name, what }),
          source: `${sys.name}/${ctx.name}/${name}`,
          code: "loom.contract-name-taken",
        });
      }
    }
  }
}
