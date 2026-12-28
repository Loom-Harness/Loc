// Events raised on a `tenantOwned` row carry the ROW's tenant (`eventsCarryRowTenant`):
// a save raises them with it (`raisedBy`, `platform/auth/callers.ts`), and in another
// tenant than the caller's they leave the user behind.

import { rowTenantField } from "../../ir/plan/tenant-tables.js";
import type { AggregateIR } from "../../ir/types/loom-ir.js";
import { tenantFieldName } from "../../ir/util/tenant-field.js";
import { eventsCarryRowTenant } from "../../ir/util/tenant-stance.js";
import { RUNTIME_ROW_TENANT } from "../../util/tenant-names.js";
import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { authModule } from "./layout.js";
import { T } from "./ts-symbols.js";

/** The save's partner check (`aggregateCrossOrgEmits`), inside the save's
 *  transaction: an event an operation raised in another tenant passes
 *  only while that tenant holds a partner row naming the sending tenant, else the
 *  save rolls back with 403. */
export function crossOrgSaveCheck(indent: string): string {
  const allowed = ref(tsNamed(authModule("middleware"), "crossOrgRaiseAllowed"));
  return `${indent}for (const event of pendingEvents) if (!(await ${allowed}(event, work))) throw new ${T.ForbiddenError}(\`Forbidden: \${(event as { type: string }).type} crosses to a tenant that is not a partner of the sending tenant\`);`;
}

/** The tenant of `row` its events are raised in, as an expression, or undefined when
 *  they carry the caller's. */
export function rowTenantOf(
  agg: Pick<AggregateIR, "name" | "fields" | "capabilities" | "persistedAs">,
  row = "aggregate",
): string | undefined {
  return eventsCarryRowTenant(agg) ? `${row}.${tenantFieldName(agg)}` : undefined;
}

// The statements of a save and a remove on tenant data name the row's tenant beside
// its id, for the root and for every row below it, so none can reach a row of another
// tenant.  Every helper is empty for an aggregate whose rows belong to no tenant.

/** The tenant a save writes: the root's, which the insert has stamped by the time the
 *  rows below it are written. */
const savedTenant = (agg: AggregateIR): string => `aggregate.${tenantFieldName(agg)} as string`;

/** The parameter `#delete` takes after the id, and what `remove` passes for it. */
const DELETED = "rowTenant";
export const deletedTenantParam = (agg: AggregateIR): string =>
  rowTenantField(agg) ? `, ${DELETED}: string` : "";
export const deletedTenantArg = (agg: AggregateIR, row: string): string =>
  rowTenantField(agg) ? `, ${row}.${tenantFieldName(agg)} as string` : "";

/** Whose statement a condition is in. */
export type TenantOf = "save" | "delete";
const tenantIn = (agg: AggregateIR, of: TenantOf): string =>
  of === "save" ? savedTenant(agg) : DELETED;

/** The member that stamps a row below the root, ahead of the row's own members. */
export const childTenantEntry = (agg: AggregateIR): string =>
  rowTenantField(agg) ? `${RUNTIME_ROW_TENANT}: ${savedTenant(agg)}, ` : "";

/** The Drizzle condition on the root's `table`, as conjuncts of its WHERE. */
export function rootTenantIs(agg: AggregateIR, table: string, of: TenantOf): string[] {
  const field = rowTenantField(agg);
  return field ? [`${T.eq}(${table}.${field.name}, ${tenantIn(agg, of)})`] : [];
}

/** A Drizzle WHERE over a table below the root. */
export function childWhere(agg: AggregateIR, table: string, conjuncts: string[]): string {
  const all = [
    ...(rowTenantField(agg)
      ? [`${T.eq}(${table}.${RUNTIME_ROW_TENANT}, ${savedTenant(agg)})`]
      : []),
    ...conjuncts,
  ];
  return all.length === 1 ? all[0]! : `${T.and}(${all.join(", ")})`;
}

/** The members of a MikroORM filter: on the root's row, and on a row below it. */
export const mikroRootTenant = (agg: AggregateIR, of: TenantOf): string => {
  const field = rowTenantField(agg);
  return field ? `${field.name}: ${tenantIn(agg, of)}, ` : "";
};
export const mikroChildTenant = (agg: AggregateIR, of: TenantOf): string =>
  rowTenantField(agg) ? `${RUNTIME_ROW_TENANT}: ${tenantIn(agg, of)}, ` : "";

/** The same member as an entry of a projection. */
export const childTenantProjection = (agg: AggregateIR): { fieldName: string; expr: string }[] =>
  rowTenantField(agg) ? [{ fieldName: RUNTIME_ROW_TENANT, expr: savedTenant(agg) }] : [];

/** What a part's upsert finds the stored row by: an id another tenant's row holds
 *  meets the primary key and is refused, never overwritten. */
export const conflictKey = (agg: AggregateIR, table: string): string =>
  rowTenantField(agg) ? `[${table}.${RUNTIME_ROW_TENANT}, ${table}.id]` : `${table}.id`;
