// The membership read the operating-tenant switch gate sends — ONE statement every
// node persistence adapter binds (`membershipAdmitsSwitch`,
// `src/ir/plan/membership-role.ts`).
//
// The gate runs before the principal is attached, under the caller's HOME
// principal, so the aggregate's own read scope (the tenant floor, the home tenant)
// would hide the very row it looks for: the statement names the operating tenant
// itself and reads the table directly.  It selects one row: the caller's active
// membership in the requested tenant.

import { aggregateTableName } from "../../ir/enrich/storage-names.js";
import type { MembershipRolePlan } from "../../ir/plan/membership-role.js";
import type { SystemIR } from "../../ir/types/loom-ir.js";
import { columnNamed } from "../../ir/util/column-name.js";
import { resolveContextSchema } from "../../ir/util/resolve-datasource.js";

/** The membership table, qualified as a statement names it. */
export function membershipTable(sys: SystemIR, plan: MembershipRolePlan): string {
  const table = `"${aggregateTableName(plan.aggregate, plan.context.aggregates)}"`;
  const schema = resolveContextSchema(plan.context, sys);
  return schema ? `"${schema}".${table}` : table;
}

/** `SELECT 1` of `user`'s active membership in `tenant`, with `{user}` and `{tenant}`
 *  tokens for the driver's own parameter syntax. */
export function activeMembershipSql(sys: SystemIR, plan: MembershipRolePlan): string {
  const q = (field: string): string => `"${columnNamed(plan.aggregate.fields, field)}"`;
  return (
    `SELECT 1 FROM ${membershipTable(sys, plan)} WHERE ${q(plan.userField)} = {user} AND ${q(plan.tenantField)} = {org} ` +
    `AND ${q(plan.statusField)} = '${plan.activeValue}' LIMIT 1`
  );
}
