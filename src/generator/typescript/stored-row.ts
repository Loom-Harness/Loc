// Which row an UPDATE or a DELETE of an aggregate's root names: the one with its id, in
// the tenant it was loaded in.
//
//   … WHERE "id" = $1 AND "tenant_id" = $2
//
// The tenant comes from the record its load left (`kit/node/platform/gate.ts`), so it is
// the stored row's and not what the object says by now.  A row that is not there any more
// matches nothing, and the write is refused as one whose row is gone.

import { tenantWrites } from "../../ir/plan/tenant-writes.js";
import type { BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { T } from "./ts-symbols.js";

/** Where the root's scalars live: their own columns, or the `data` document. */
type Shape = "columns" | "document";

interface TenantField {
  readonly name: string;
  readonly optional: boolean;
}

/** The field that names the tenant of a row of `agg`, if one does. */
function tenantField(agg: EnrichedAggregateIR, ctx: BoundedContextIR): TenantField | undefined {
  const name = tenantWrites(agg, ctx)?.field;
  if (name === undefined || name === "id") return undefined;
  const field = agg.fields.find((f) => f.name === name);
  return { name, optional: field?.optional === true || field?.type.kind === "optional" };
}

/** The tenant of the row `aggregate`, as the write of a stored one names it. */
const LOADED = `${T.loadedTenant}(aggregate)`;

/** The parameter of a private `#delete` that takes the tenant, and `remove`'s argument for
 *  it, each with its leading comma. */
export function tenantOfDelete(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
): { readonly param: string; readonly arg: string } {
  const field = tenantField(agg, ctx);
  if (field === undefined) return { param: "", arg: "" };
  return {
    param: `, tenant: string${field.optional ? " | null" : ""}`,
    arg: `, ${T.loadedTenant}(row)`,
  };
}

/** The conjuncts of Drizzle's `${T.and}(…)` that name the stored row: that of `aggregate`, or
 *  of `id` inside `#delete`. */
export function drizzleStoredRow(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  table: string,
  of: "aggregate" | "delete",
  shape: Shape = "columns",
): string[] {
  const byId = `${T.eq}(${table}.id, ${of === "aggregate" ? "aggregate.id" : "id"})`;
  const field = tenantField(agg, ctx);
  if (field === undefined) return [byId];
  const tenant = of === "aggregate" ? LOADED : "tenant";
  const column =
    shape === "columns"
      ? `${table}.${field.name}`
      : `${T.sql}\`\${${table}.data}->>${`'${field.name}'`}\``;
  return [
    byId,
    field.optional
      ? `${T.sql}\`\${${column}} is not distinct from \${${tenant}}\``
      : `${T.eq}(${column}, ${tenant})`,
  ];
}

/** Drizzle's `where` argument for `conjuncts`. */
export const allOf = (conjuncts: readonly string[]): string =>
  conjuncts.length === 1 ? conjuncts[0]! : `${T.and}(${conjuncts.join(", ")})`;

/** The properties of a MikroORM `where` that name the stored row. */
export function mikroStoredRow(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  of: "aggregate" | "delete",
  shape: Shape = "columns",
): string {
  const byId = `id: ${of === "aggregate" ? "aggregate.id" : "id"} as string`;
  const field = tenantField(agg, ctx);
  if (field === undefined) return byId;
  const own = `${field.name}: ${of === "aggregate" ? LOADED : "tenant"}`;
  return `${byId}, ${shape === "columns" ? own : `data: { ${own} }`}`;
}
