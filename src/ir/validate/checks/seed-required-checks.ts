// `loom.seed-missing-field` — a seed row leaves out a value its aggregate needs — and
// `loom.seed-not-constructible`: a domain row of an aggregate that has no factory to
// run, because it declares no `create` and an invariant reaches outside the create
// input (`isConstructible`).
//
// A domain row runs the aggregate's `create`, which needs its required input.  A
// `raw` row is an INSERT past it: it needs every column the database neither
// leaves empty nor fills by a default of its own, among them the ones `create`
// or a stamp would have set.  Without one the seeder fails to compile, or fails
// on the first boot.  A value object written in the row needs its own required
// fields the same way.

import { diagMessage } from "../../../diagnostics/messages.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import {
  constructionBlockingInvariants,
  createInputFields,
  isConstructible,
  isRequiredCreateInput,
  omittableCreateInputs,
} from "../../enrich/wire-projection.js";
import type { AggregateIR, BoundedContextIR, ExprIR, FieldIR } from "../../types/loom-ir.js";
import { sqlLiteralColumnDefault } from "../../util/sql-renderable-expr.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateSeedRequiredFields(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const seed of ctx.seeds ?? []) {
    for (const row of seed.rows) {
      const agg = ctx.aggregates.find((a) => a.name === row.aggregate);
      if (!agg) continue;
      const named = new Map(row.fields.map((f) => [f.name, f.value]));
      const raw = seed.path === "raw";
      if (!raw && agg.persistedAs !== "eventLog" && !agg.isAbstract && !isConstructible(agg)) {
        diags.push({
          severity: "error",
          code: "loom.seed-not-constructible",
          message: diagMessage("loom.seed-not-constructible", {
            aggregate: row.aggregate,
            invariants: constructionBlockingInvariants(agg)
              .map((i) => `\`${i}\``)
              .join(", "),
          }),
          source: `${ctx.name}/seed ${seed.dataset}`,
          origin: ctx.origin,
        });
        continue;
      }
      const missing = (raw ? [] : requiredInputs(agg)).filter((n) => !named.has(n));
      for (const f of raw ? requiredColumns(agg) : []) {
        if (named.has(f.name)) continue;
        diags.push({
          severity: "error",
          code: "loom.seed-missing-field",
          message:
            f.type.kind === "array" || f.type.kind === "valueobject"
              ? diagMessage("loom.seed-missing-field#raw-unwritable", {
                  aggregate: row.aggregate,
                  field: f.name,
                })
              : diagMessage("loom.seed-missing-field#raw", {
                  aggregate: row.aggregate,
                  field: f.name,
                }),
          source: `${ctx.name}/seed ${seed.dataset}`,
          origin: ctx.origin,
        });
      }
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

/** The fields of `agg` whose column an INSERT has to fill: required, with no
 *  constant default the table repeats.  The row version has one of its own, and
 *  a list of references is stored in a join table. */
function requiredColumns(agg: AggregateIR): FieldIR[] {
  return agg.fields.filter(
    (f) =>
      !f.optional &&
      f.type.kind !== "optional" &&
      !(f.default && sqlLiteralColumnDefault(f.default)) &&
      !(f.type.kind === "array" && f.type.element.kind === "id") &&
      f.name !== ROW_VERSION_FIELD,
  );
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
