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
import { columnNamed } from "../../ir/util/column-name.js";
import { resolveContextSchema } from "../../ir/util/resolve-datasource.js";
import { TENANT_OWNED_TENANT_ID_FIELD } from "../../ir/util/tenant-stance.js";
import { ACCESS_RECORD_FIELDS as A } from "../../util/principal.js";

/** The quoted column of `field` of `agg`. */
const q = (agg: AggregateIR, field: string): string => `"${columnNamed(agg.fields, field)}"`;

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
  const statuses = HISTORY_ACTOR_MEMBER_STATUSES.map((s) => `'${s}'`).join(", ");
  const members = m
    ? `SELECT ${q(m.aggregate, m.userField)}::text AS member, ${q(m.aggregate, m.roleField)} AS role, "name" AS name, ${q(m.aggregate, m.statusField)}::text AS status ` +
      `FROM ${tableSql(sys, m.context, m.aggregate)} ` +
      `WHERE ${q(m.aggregate, TENANT_OWNED_TENANT_ID_FIELD)}::text = ? AND ${q(m.aggregate, m.userField)}::text IN (?) AND ${q(m.aggregate, m.statusField)}::text IN (${statuses})`
    : undefined;
  const ar = hosts.accessRecord;
  const access = ar
    ? `SELECT ${q(ar.aggregate, A.actor)}::text AS actor, ${q(ar.aggregate, A.reason)} AS reason, ${q(ar.aggregate, A.firstSeen)} AS first_seen ` +
      `FROM ${tableSql(sys, ar.context, ar.aggregate)} ` +
      `WHERE ${q(ar.aggregate, TENANT_OWNED_TENANT_ID_FIELD)}::text = ? AND ${q(ar.aggregate, A.actor)}::text IN (?) ORDER BY ${q(ar.aggregate, A.firstSeen)}`
    : undefined;
  return { members, access };
}
