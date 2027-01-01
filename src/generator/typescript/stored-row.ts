// Which row an UPDATE or a DELETE of an aggregate's root names: the one with its id, in
// the tenant it was loaded in.
//
//   … WHERE "id" = $1 AND "tenant_id" = $2
//
// The tenant comes from the record its load left (`kit/node/platform/gate.ts`), so it is
// the stored row's and not what the object says by now.  A row that left the tenant since,
// or was deleted, matches nothing, and the write is refused (`rowLost`).

import { savesAsRead } from "../../ir/plan/list-judged.js";
import { tenantWrites } from "../../ir/plan/tenant-writes.js";
import type { BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { plainSet, type RootUpdate } from "./child-rows.js";
import { DB, T } from "./ts-symbols.js";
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

/** The version Postgres gives the row of a Drizzle `table`, as text. */
const drizzleXmin = (table: string): string => `${T.sql}<string>\`\${${table}}.xmin::text\``;

/** The columns a Drizzle read of roots selects: all, and the version where a save asks for it
 *  (`savesAsRead`). */
export const drizzleRootColumns = (agg: EnrichedAggregateIR, table: string): string =>
  savesAsRead(agg) ? `{ ...${T.getTableColumns}(${table}), xmin: ${drizzleXmin(table)} }` : "";

/** The version the stored row of `aggregate` has now, as an awaited expression over the
 *  Drizzle `tx` of its save. */
export const drizzleVersion = (table: string): string =>
  `(await tx.select({ xmin: ${drizzleXmin(table)} }).from(${table}).where(${T.eq}(${table}.id, aggregate.id)))[0]?.xmin`;

/** The version of the row a removal takes, locked until it is gone, as an awaited expression over
 *  the Drizzle `work`. */
export const drizzleRemovalVersion = (table: string): string =>
  `(await work.run(async (handle) => ${T.sqlOf}<${DB}>(handle).select({ xmin: ${drizzleXmin(table)} }).from(${table}).where(${T.eq}(${table}.id, row.id)).for("update")))[0]?.xmin`;

/** The same over MikroORM. */
export const mikroRemovalVersion = (row: string): string =>
  `(await this.#query((em) => em.findOne(${row}, { id: row.id as string }, { filters: false, refresh: true, lockMode: ${T.LockMode}.PESSIMISTIC_WRITE }), work))?.xmin`;

/** The version the saved row has now, over the MikroORM `em`. */
export const mikroVersion = (row: string): string =>
  `(await em.findOne(${row}, { id: aggregate.id as string }, { filters: false, refresh: true }))?.xmin`;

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
  agg: EnrichedAggregateIR,
  tableName: string,
  set: string,
  conjuncts: readonly string[],
  /** `set` says itself what a write of the plain fields is. */
  { db = "tx", whole = false }: { readonly db?: string; readonly whole?: boolean } = {},
): RootUpdate {
  const t = `${T.schema}.${tableName}`;
  return {
    local: "updated",
    statement: (read) => {
      const xmin = read?.xmin;
      const same =
        xmin && `${xmin} === undefined ? undefined : ${T.eq}(${drizzleXmin(t)}, ${xmin})`;
      const where = allOf(same ? [...conjuncts, same] : conjuncts);
      return `await ${db}.update(${t}).set(${whole ? set : plainSet(agg, set, read?.plain)}).where(${where}).returning({ id: ${t}.id })`;
    },
    count: (rows) => `${rows}.length`,
  };
}

/** The UPDATE of a root on MikroORM, by the properties of its `where`. */
export const mikroRootUpdate = (
  agg: EnrichedAggregateIR,
  row: string,
  where: string,
  set: string,
  whole = false,
): RootUpdate => ({
  local: "affected",
  statement: (read) =>
    `await em.nativeUpdate(${row}, { ${where}${read ? `, ...(${read.xmin} === undefined ? {} : { xmin: ${read.xmin} })` : ""} }, ${whole ? set : plainSet(agg, set, read?.plain)}, { filters: false })`,
  count: (affected) => affected,
});

/** The refusal of a write that matched no row: another request deleted it or moved it to
 *  another tenant since it was loaded.  A row of a tenant answers 409, as a transaction
 *  the database refuses does, because the write cannot tell the two apart; any other row
 *  can only be deleted, and answers 404 as a load of it does. */
export function rowLost(
  indent: string,
  when: string,
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
): string {
  const refusal =
    tenantField(agg, ctx) === undefined
      ? tsNotFoundThrow(agg.name, "aggregate.id as string")
      : `throw new ${T.LostRow}("${agg.name}", aggregate.id as string);`;
  return `${indent}if (${when}) ${refusal}`;
}

/** What a DELETE that names the row's tenant does when it matched none.  A row of no
 *  tenant is gone already then, which is what its DELETE wants. */
const deleteLost = (indent: string, when: string, agg: EnrichedAggregateIR): string =>
  `${indent}if (${when}) throw new ${T.LostRow}("${agg.name}", id as string);`;

/** The DELETE of a row that keeps no version, on Drizzle.  `statement` writes it, with
 *  what follows its `where(…)`. */
export function drizzleDeleteLines(
  indent: string,
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  table: string,
  statement: (rest: string) => string,
): string[] {
  if (tenantField(agg, ctx) === undefined) return [`${indent}${statement("")};`];
  return [
    `${indent}const deleted = ${statement(`.returning({ id: ${table}.id })`)};`,
    deleteLost(indent, "deleted.length === 0", agg),
  ];
}

/** The same on MikroORM, whose `statement` answers how many rows went. */
export function mikroDeleteLines(
  indent: string,
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  statement: string,
): string[] {
  if (tenantField(agg, ctx) === undefined) return [`${indent}${statement};`];
  return [`${indent}const deleted = ${statement};`, deleteLost(indent, "deleted === 0", agg)];
}
