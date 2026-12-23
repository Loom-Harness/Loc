// The history actors' reads — ONE set of SQL statements every node persistence
// adapter sends (`src/ir/plan/history-actor.ts`).
//
// Two reads, all over the deployable's own database, none through a read
// scope: the history read has already resolved the viewed row through its
// repository, and each statement names the viewed tenant itself.
//
//   members   the membership rows of the distinct actors in the viewed tenant
//   access    the access records of the actors whose home tenant is not the
//             viewed tenant, in the viewed tenant
//
// `?` marks a bound value; a value that is an array stands for a list of
// values (`IN (?)`), expanded by the caller.

import { aggregateTableName } from "../../ir/enrich/storage-names.js";
import type { HistoryActorHosts } from "../../ir/plan/history-actor.js";
import { HISTORY_ACTOR_MEMBER_STATUSES } from "../../ir/plan/history-actor.js";
import type { AggregateIR, BoundedContextIR, SystemIR } from "../../ir/types/loom-ir.js";
import { resolveContextSchema } from "../../ir/util/resolve-datasource.js";
import { TENANT_OWNED_TENANT_ID_FIELD } from "../../ir/util/tenant-stance.js";
import { snake } from "../../util/naming.js";
import { ACCESS_RECORD_FIELDS as A } from "../../util/principal.js";

const q = (field: string): string => `"${snake(field)}"`;

function tableSql(sys: SystemIR, ctx: BoundedContextIR, agg: AggregateIR): string {
  const table = `"${aggregateTableName(agg, ctx.aggregates)}"`;
  const schema = resolveContextSchema(ctx, sys);
  return schema ? `"${schema}".${table}` : table;
}

export interface HistoryActorStatements {
  /** `[tenant, userIds]` → `member`, `role`, `name`, `status` rows. */
  readonly members: string | undefined;
  /** `[tenant, userIds]` → `actor`, `reason`, `first_seen` rows, oldest first. */
  readonly access: string | undefined;
}

/** The statements for one deployable's `hosts` (`historyActorHosts`). */
export function historyActorStatements(
  sys: SystemIR,
  hosts: HistoryActorHosts,
): HistoryActorStatements {
  const m = hosts.membership;
  const tenant = q(TENANT_OWNED_TENANT_ID_FIELD);
  const statuses = HISTORY_ACTOR_MEMBER_STATUSES.map((s) => `'${s}'`).join(", ");
  const members = m
    ? `SELECT ${q(m.userField)}::text AS member, ${q(m.roleField)} AS role, "name" AS name, ${q(m.statusField)}::text AS status ` +
      `FROM ${tableSql(sys, m.context, m.aggregate)} ` +
      `WHERE ${tenant}::text = ? AND ${q(m.userField)}::text IN (?) AND ${q(m.statusField)}::text IN (${statuses})`
    : undefined;
  const ar = hosts.accessRecord;
  const access = ar
    ? `SELECT ${q(A.actor)}::text AS actor, ${q(A.reason)} AS reason, ${q(A.firstSeen)} AS first_seen ` +
      `FROM ${tableSql(sys, ar.context, ar.aggregate)} ` +
      `WHERE ${tenant}::text = ? AND ${q(A.actor)}::text IN (?) ORDER BY ${q(A.firstSeen)}`
    : undefined;
  return { members, access };
}
