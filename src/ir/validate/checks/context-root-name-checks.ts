// The model root's value objects, enums and payload records resolve bare in
// every context, so a context type of the same name leaves two meanings for one
// word: which one a field gets would depend on the kind looked up first.
// (A value object over a value object and an enum over an enum are
// `validateWorkspaceUniqueness`'s.)

import { diagMessage } from "../../../diagnostics/messages.js";
import type { EnrichedLoomModel } from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateContextRootNames(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const roots = new Map<string, string>();
  for (const p of loom.rootPayloads) roots.set(p.name, "record");
  for (const e of loom.rootEnums) roots.set(e.name, "enum");
  for (const v of loom.rootValueObjects) roots.set(v.name, "value object");
  if (roots.size === 0) return;

  for (const c of allContexts(loom)) {
    // Enrichment copies the root's own declarations into each context.
    const own = <T extends { name: string; systemLevel?: boolean }>(
      kind: string,
      decls: readonly T[],
    ) => decls.filter((d) => !d.systemLevel).map((d) => ({ kind, name: d.name }));
    const types = [
      ...own("aggregate", c.aggregates),
      ...own("value object", c.valueObjects),
      ...own("enum", c.enums),
      ...own("event", c.events),
      ...own("record", c.payloads),
    ];
    // An event also has a record of its name, so a name is reported once.
    const reported = new Set<string>();
    for (const { kind, name } of types) {
      const root = roots.get(name);
      if (root === undefined || (root === kind && root !== "record")) continue;
      if (reported.has(name)) continue;
      reported.add(name);
      diags.push({
        severity: "error",
        code: "loom.duplicate-context-type",
        source: `${c.name}/${name}`,
        origin: c.origin,
        message: diagMessage("loom.duplicate-context-type#root", {
          name,
          kind,
          ctxName: c.name,
          root,
        }),
      });
    }
  }
}
