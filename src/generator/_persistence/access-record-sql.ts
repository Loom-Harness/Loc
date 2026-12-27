// The access-record write — ONE set of SQL statements every node persistence
// adapter sends (`src/ir/plan/access-record.ts`).
//
// A switch away from the home tenant leaves one row per actor, reason and
// UTC day in the operating tenant.  The write is one transaction of three
// statements:
//
//   1. a transaction-scoped advisory lock on a hash of (tenant, actor, reason,
//      UTC day) — the row has no unique index to arbitrate on, so two
//      concurrent first switches of a day would otherwise both find nothing and
//      both insert; the lock makes the second wait until the first has
//      committed, and then it finds the row and updates it;
//   2. an UPDATE of the day's row: `lastSeen` now, `count + 1`;
//   3. an INSERT with `count = 1`, run only when the UPDATE found no row.
//
// The statements carry `{tenant}`, `{actor}` and `{reason}` tokens for the
// driver's own parameter syntax.  The UTC day comes from the database clock in
// every statement, so the lock key and the row match agree on it.

import { aggregateTableName } from "../../ir/enrich/storage-names.js";
import { accessRecord } from "../../ir/plan/access-record.js";
import type { SystemIR } from "../../ir/types/loom-ir.js";
import { columnNamed } from "../../ir/util/column-name.js";
import { resolveContextSchema } from "../../ir/util/resolve-datasource.js";
import { TENANT_OWNED_TENANT_ID_FIELD } from "../../ir/util/tenant-stance.js";
import { ACCESS_RECORD_FIELDS as F } from "../../util/principal.js";

export type AccessRecordParam = "org" | "actor" | "reason";

export interface AccessRecordStatements {
  readonly lock: string;
  readonly update: string;
  readonly insert: string;
}

/** The quoted, schema-qualified table of the access-record aggregate, or
 *  `undefined` when the system declares none. */
export function accessRecordTableSql(sys: SystemIR): string | undefined {
  const plan = accessRecord(sys);
  if (!plan) return undefined;
  const table = `"${aggregateTableName(plan.aggregate, plan.context.aggregates)}"`;
  const schema = resolveContextSchema(plan.context, sys);
  return schema ? `"${schema}".${table}` : table;
}

const UTC_TODAY = `(clock_timestamp() AT TIME ZONE 'UTC')::date`;

/** The three statements over the access-record table, or `undefined` when the
 *  system declares none. */
export function accessRecordStatements(sys: SystemIR): AccessRecordStatements | undefined {
  const table = accessRecordTableSql(sys);
  const record = accessRecord(sys)?.aggregate;
  if (!table || !record) return undefined;
  const q = (field: string): string => `"${columnNamed(record.fields, field)}"`;
  const tenant = q(TENANT_OWNED_TENANT_ID_FIELD);
  const [actor, reason, firstSeen, lastSeen, count] = [
    q(F.actor),
    q(F.reason),
    q(F.firstSeen),
    q(F.lastSeen),
    q(F.count),
  ];
  return {
    lock:
      `SELECT pg_advisory_xact_lock(hashtext(concat_ws('|', {org}::text, {actor}::text, {reason}::text, ` +
      `(${UTC_TODAY})::text)))`,
    update:
      `UPDATE ${table} SET ${lastSeen} = clock_timestamp(), ${count} = ${count} + 1 ` +
      `WHERE ${tenant} = {org} AND ${actor} = {actor} AND ${reason} = {reason} ` +
      `AND (${firstSeen} AT TIME ZONE 'UTC')::date = ${UTC_TODAY} RETURNING "id"`,
    insert:
      `INSERT INTO ${table} ("id", ${tenant}, ${actor}, ${reason}, ${firstSeen}, ${lastSeen}, ${count}) ` +
      `VALUES (gen_random_uuid(), {org}, {actor}, {reason}, clock_timestamp(), clock_timestamp(), 1)`,
  };
}

/** The parameters `text` names, in order of appearance. */
export function accessRecordParams(text: string): AccessRecordParam[] {
  return [...text.matchAll(/\{(org|actor|reason)\}/g)].map((m) => m[1] as AccessRecordParam);
}
