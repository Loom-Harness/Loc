// A single containment that is not `?` holds a part from the moment the object
// exists (D-ABSENCE-MODEL: `T?` is the only "may be missing"), so whatever
// makes the object must set it: every create of an aggregate, and every literal
// of a part.

import { diagMessage } from "../../../diagnostics/messages.js";
import type { AggregateIR, ContainmentIR, EnrichedLoomModel } from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { forEachModelExpr } from "../../util/model-exprs.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export const REQUIRED_CONTAINMENT_CODE = "loom.containment-required-unset";

const required = (contains: readonly ContainmentIR[]): ContainmentIR[] =>
  contains.filter((c) => !c.collection && !c.optional);

/** Whether every way of creating `agg` sets `name`.  A create sets it by a
 *  statement of its own body; an event-sourced aggregate's creates raise events,
 *  and its appliers hold the state.  An aggregate with no declared create is
 *  built from its fields alone. */
function createsSet(agg: AggregateIR, name: string): boolean {
  if (agg.persistedAs === "eventLog") {
    return (agg.appliers ?? []).some((a) =>
      a.statements.some((s) => s.kind === "assign" && s.target.segments[0] === name),
    );
  }
  const creates = agg.creates ?? [];
  return (
    creates.length > 0 &&
    creates.every((c) =>
      c.statements.some((s) => s.kind === "assign" && s.target.segments[0] === name),
    )
  );
}

export function validateRequiredContainments(
  loom: EnrichedLoomModel,
  diags: LoomDiagnostic[],
): void {
  for (const ctx of allContexts(loom)) {
    const parts = new Map(ctx.aggregates.flatMap((a) => a.parts.map((p) => [p.name, p])));
    for (const agg of ctx.aggregates) {
      if (agg.isAbstract || agg.builtin) continue;
      for (const c of required(agg.contains)) {
        if (createsSet(agg, c.name)) continue;
        diags.push({
          severity: "error",
          code: REQUIRED_CONTAINMENT_CODE,
          message: diagMessage("loom.containment-required-unset", {
            owner: agg.name,
            name: c.name,
            part: c.partName,
          }),
          source: `${ctx.name}/${agg.name}`,
          origin: agg.origin,
        });
      }
    }
    // A part is made by its literal, which names the containments it sets.
    const seen = new Set<string>();
    forEachModelExpr(loom, ({ expr, source }) => {
      walkExprDeep(expr, (e) => {
        if (e.kind !== "new") return;
        const part = parts.get(e.partName);
        for (const c of required(part?.contains ?? [])) {
          if (e.fields.some((f) => f.name === c.name)) continue;
          const key = `${e.partName}.${c.name}`;
          if (seen.has(key)) continue;
          seen.add(key);
          diags.push({
            severity: "error",
            code: REQUIRED_CONTAINMENT_CODE,
            message: diagMessage("loom.containment-required-unset#literal", {
              owner: e.partName,
              name: c.name,
              part: c.partName,
            }),
            source,
            origin: e.origin,
          });
        }
      });
    });
  }
}
