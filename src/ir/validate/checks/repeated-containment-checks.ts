// An aggregate stored as tables contains a part type once: the rows of a part live in one
// table, keyed by their parent, so two clauses would read and overwrite each other's rows.
// A shape that folds its parts into the row, and an event log, keep each clause apart.
//
// In every shape a part is contained either by the root or by other parts: one inside a
// part is built without its parent (`nested` on the `new` expression), one in the root with
// it, and its class takes one of the two.

import { diagMessage } from "../../../diagnostics/messages.js";
import { allContexts, type EnrichedLoomModel } from "../../types/loom-ir.js";
import { containmentsOfPart } from "../../util/containment-parent.js";
import { aggregateIsEventSourced, effectiveSavingShape } from "../../util/resolve-datasource.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateRepeatedContainments(
  loom: EnrichedLoomModel,
  diags: LoomDiagnostic[],
): void {
  for (const ctx of allContexts(loom)) {
    for (const agg of ctx.aggregates) {
      if (agg.isAbstract || agg.builtin) continue;
      const tables = !aggregateIsEventSourced(agg) && effectiveSavingShape(agg) === "relational";
      for (const part of agg.parts) {
        const sites = containmentsOfPart(agg, part.name);
        const mixed = sites.some((s) => s.nested) && sites.some((s) => !s.nested);
        if (sites.length < 2 || !(tables || mixed)) continue;
        const owner = agg.name;
        const names = sites.map((s) => `'${s.owner}.${s.containment.name}'`).join(", ");
        diags.push({
          severity: "error",
          code: "loom.containment-part-repeated-unsupported",
          message: tables
            ? diagMessage("loom.containment-part-repeated-unsupported", {
                owner,
                part: part.name,
                sites: names,
              })
            : diagMessage("loom.containment-part-repeated-unsupported#mixed", {
                owner,
                part: part.name,
                sites: names,
              }),
          source: `${ctx.name}/${agg.name}`,
          origin: agg.origin,
        });
      }
    }
  }
}
