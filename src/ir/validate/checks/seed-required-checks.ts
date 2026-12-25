// `loom.seed-missing-field` — a seed row leaves out a value its aggregate needs.
//
// A domain row runs the aggregate's `create`, and a `raw` row is an INSERT:
// neither has a value for a required field the row does not name, so the seeder
// fails to compile, or fails on the first boot.  A value object written in the
// row needs its own required fields the same way.

import { diagMessage } from "../../../diagnostics/messages.js";
import {
  createInputFields,
  isRequiredCreateInput,
  omittableCreateInputs,
} from "../../enrich/wire-projection.js";
import type { AggregateIR, BoundedContextIR, ExprIR, FieldIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateSeedRequiredFields(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const seed of ctx.seeds ?? []) {
    for (const row of seed.rows) {
      const agg = ctx.aggregates.find((a) => a.name === row.aggregate);
      if (!agg) continue;
      const named = new Map(row.fields.map((f) => [f.name, f.value]));
      const missing = requiredInputs(agg).filter((n) => !named.has(n));
      for (const f of agg.fields) missing.push(...missingInside(ctx, f, named.get(f.name), f.name));
      for (const field of missing)
        diags.push({
          severity: "error",
          code: "loom.seed-missing-field",
          message: diagMessage("loom.seed-missing-field", { aggregate: row.aggregate, field }),
          source: `${ctx.name}/seed ${seed.dataset}`,
          origin: ctx.origin,
        });
    }
  }
}

/** What `create` cannot do without: its required fields, or, on an event-sourced
 *  aggregate, the required parameters of its create action. */
function requiredInputs(agg: AggregateIR): string[] {
  if (agg.persistedAs === "eventLog")
    return (agg.creates?.[0]?.params ?? []).filter(isRequiredCreateInput).map((p) => p.name);
  const omittable = omittableCreateInputs(agg);
  return createInputFields(agg)
    .map((f) => f.name)
    .filter((n) => !omittable.has(n));
}

/** The required fields an object literal written for a value object leaves out. */
function missingInside(
  ctx: BoundedContextIR,
  field: FieldIR,
  value: ExprIR | undefined,
  path: string,
): string[] {
  const type = field.type.kind === "optional" ? field.type.inner : field.type;
  if (value?.kind !== "object" || type.kind !== "valueobject") return [];
  const vo = ctx.valueObjects.find((v) => v.name === type.name);
  const named = new Map(value.fields.map((f) => [f.name, f.value]));
  return (vo?.fields ?? []).flatMap((f) => {
    const at = `${path}.${f.name}`;
    if (named.has(f.name)) return missingInside(ctx, f, named.get(f.name), at);
    return f.optional || f.default || f.type.kind === "optional" ? [] : [at];
  });
}
