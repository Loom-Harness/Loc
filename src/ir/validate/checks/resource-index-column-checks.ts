// -------------------------------------------------------------------------
// `resource index: [Entity.col]` needs a table with that column.  The entity
// and the field are checked by `resource-capability-checks.ts`; here the field
// is checked against how its rows are stored, since an entry the schema cannot
// place either vanishes from the migration or names a column the table lacks
// and fails when the migration runs.
//
// Which tables hold a subtype's or a base's fields is `storingAggregates`, the
// answer the migration builder places the index by.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type { EnrichedBoundedContextIR, EnrichedLoomModel, TypeIR } from "../../types/loom-ir.js";
import { storingAggregates } from "../../util/inheritance.js";
import { effectiveSavingShape } from "../../util/resolve-datasource.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateResourceIndexColumns(
  loom: EnrichedLoomModel,
  diags: LoomDiagnostic[],
): void {
  for (const sys of loom.systems) {
    const contexts = sys.subdomains.flatMap((s) => s.contexts);
    for (const r of sys.dataSources) {
      const ctx = contexts.find((c) => c.name === r.contextName);
      if (r.kind !== "state" || !ctx) continue;
      const label = `resource '${r.name}'`;
      const source = `${sys.name}/${label}`;
      for (const spec of r.manualIndexes ?? []) {
        const owner = ctx.aggregates.find(
          (a) => a.name === spec.entity || a.parts.some((p) => p.name === spec.entity),
        );
        if (!owner) continue;
        const part = owner.parts.find((p) => p.name === spec.entity);
        const fields = (part ?? owner).fields;
        for (const col of spec.columns) {
          const field = fields.find((f) => f.name === col);
          if (!field) continue;
          const holders = storingAggregates(owner, ctx.aggregates) as typeof ctx.aggregates;
          if (holders.length === 0) {
            diags.push({
              severity: "error",
              code: "loom.resource-index-no-column",
              source,
              message: diagMessage("loom.resource-index-no-column#abstract", {
                label,
                entity: spec.entity,
                col,
              }),
            });
            continue;
          }
          const stored = holders.map((a) => storedWithout(a, !!part)).find((s) => s !== undefined);
          if (stored) {
            diags.push({
              severity: "error",
              code: "loom.resource-index-no-column",
              source,
              message: diagMessage("loom.resource-index-no-column#storage", {
                label,
                entity: spec.entity,
                col,
                stored,
              }),
            });
            continue;
          }
          const relational = holders.some((a) => effectiveSavingShape(a) === "relational");
          if (relational && spreadsOverColumns(field.type)) {
            diags.push({
              severity: "error",
              code: "loom.resource-index-no-column",
              source,
              message: diagMessage("loom.resource-index-no-column#field", {
                label,
                entity: spec.entity,
                col,
              }),
            });
          }
        }
      }
    }
  }
}

/** How `agg`'s rows are stored, when that leaves the entity no columns. */
function storedWithout(
  agg: EnrichedBoundedContextIR["aggregates"][number],
  isPart: boolean,
): string | undefined {
  if (agg.persistedAs === "eventLog") return "as an event stream";
  const shape = effectiveSavingShape(agg);
  if (shape === "document") return "inside one JSON document ('shape: document')";
  if (shape === "embedded" && isPart) return "inside its root's JSON column ('shape: embedded')";
  return undefined;
}

/** A field a relational table holds as several columns, or in a child or join
 *  table, so no column carries the field's name. */
export function spreadsOverColumns(type: TypeIR): boolean {
  if (type.kind === "optional") return spreadsOverColumns(type.inner);
  if (type.kind === "array")
    return type.element.kind !== "primitive" && type.element.kind !== "enum";
  return type.kind === "valueobject";
}
