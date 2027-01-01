// Which row an UPDATE or a DELETE of an aggregate's root names: the one with its id, in
// the tenant it was loaded in.
//
//   … WHERE "id" = $1 AND "tenant_id" = $2
//
// The tenant comes from the record its load left (`kit/node/platform/gate.ts`), so it is
// the stored row's and not what the object says by now.  A row that left the tenant since,
// or was deleted, matches nothing, and the write is refused (`rowLost`).

import { tenantWrites } from "../../ir/plan/tenant-writes.js";
import type { BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import type { RootUpdate } from "./child-rows.js";
import { T } from "./ts-symbols.js";
import { tsNotFoundThrow } from "./wire-policy-ts.js";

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

/** Whether a write of `agg` names the tenant of its row. */
export const namesTenant = (agg: EnrichedAggregateIR, ctx: BoundedContextIR): boolean =>
  tenantField(agg, ctx) !== undefined;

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
): string[] {
  const byId = `${T.eq}(${table}.id, ${of === "aggregate" ? "aggregate.id" : "id"})`;
  return [byId, ...drizzleInTenant(agg, ctx, table, of)];
}

/** The conjunct that names the tenant, in the root's table or its event log.  Every
 *  saving shape keeps it in a column. */
export function drizzleInTenant(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  table: string,
  of: "aggregate" | "delete",
): string[] {
  const field = tenantField(agg, ctx);
  if (field === undefined) return [];
  const tenant = of === "aggregate" ? LOADED : "tenant";
  const column = `${table}.${field.name}`;
  return [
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
): string {
  const byId = `id: ${of === "aggregate" ? "aggregate.id" : "id"} as string`;
  return [byId, ...mikroInTenant(agg, ctx, of)].join(", ");
}

/** The property that names the tenant (`drizzleInTenant`). */
export function mikroInTenant(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  of: "aggregate" | "delete",
): string[] {
  const field = tenantField(agg, ctx);
  return field === undefined ? [] : [`${field.name}: ${of === "aggregate" ? LOADED : "tenant"}`];
}

/** The UPDATE of a root on Drizzle. */
export function drizzleRootUpdate(
  tableName: string,
  set: string,
  conjuncts: readonly string[],
): RootUpdate {
  const t = `${T.schema}.${tableName}`;
  return {
    local: "updated",
    statement: `await tx.update(${t}).set(${set}).where(${allOf(conjuncts)}).returning({ id: ${t}.id })`,
    matchedNone: "updated.length === 0",
  };
}

/** The UPDATE of a root on MikroORM, by the properties of its `where`. */
export const mikroRootUpdate = (row: string, where: string, set: string): RootUpdate => ({
  local: "affected",
  statement: `await em.nativeUpdate(${row}, { ${where} }, ${set}, { filters: false })`,
  matchedNone: "affected === 0",
});

/** The refusal of a write whose row is gone: another request deleted it or moved it to
 *  another tenant since it was loaded.  A row of a tenant answers 409, as a transaction
 *  the database refuses does, because the write cannot tell the two apart; any other row
 *  can only be deleted, and answers 404 as a load of it does. */
export function rowLost(
  indent: string,
  when: string,
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
): string {
  const refusal = !namesTenant(agg, ctx)
    ? tsNotFoundThrow(agg.name, "aggregate.id as string")
    : `throw new ${T.LostRow}("${agg.name}", aggregate.id as string);`;
  return `${indent}if (${when}) ${refusal}`;
}
