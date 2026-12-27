// What the two operator jobs of a deployable delete, and what the tenant purge
// reports instead of deleting (docs/tenancy.md → "Purging a closed tenant",
// docs/boundaries.md).
//
//   - The tenant purge deletes the rows of one closed tenant.
//   - The audit purge deletes audit entries and access records older than a
//     retention period.  Nothing else removes either: they outlive the tenant
//     they are about until their age is up.
//
// A table is purged only when the MODEL says its rows are a tenant's: a
// `tenantOwned` aggregate, its event stream, a tenant's fold or workflow
// instance, a delivery row, the record of an upload, or the parts of such a row,
// reached by their cascading foreign key.  A `tenant_id` column alone decides nothing, because
// shared data may declare a field of that name.  Every table that is not purged
// is one the job reads and reports when a row in it still names the tenant, so
// a table this list misses is seen rather than lost.

import { AUDIT_RECORDS_PK, AUDIT_RECORDS_TABLE } from "../../util/audit-records-table.js";
import { ACCESS_RECORD_AGGREGATE, AUDIT_STORE } from "../../util/builtin-aggregates.js";
import { ACCESS_RECORD_FIELDS } from "../../util/principal.js";
import { TENANT_COLUMN } from "../../util/tenant-names.js";
import { foldTenancyFor } from "../enrich/fold-tenancy.js";
import {
  aggregateTableName,
  projectionTableName,
  tableNameFor,
  workflowStateTable,
} from "../enrich/storage-names.js";
import { eventLogCarriesTenant } from "../enrich/stream-tenancy.js";
import type { BoundedContextIR, DeployableIR, SystemIR } from "../types/loom-ir.js";
import type { TableShape } from "../types/migrations-ir.js";
import { valueColumn } from "../util/column-name.js";
import { databaseOf } from "../util/databases.js";
import { tenantFieldName } from "../util/tenant-field.js";
import { classifyTenantStance } from "../util/tenant-stance.js";
import { eventLogTable } from "./event-log.js";
import { foldTables } from "./fold-parts.js";
import type { ChainHistory } from "./migration-chains.js";
import { workflowInstanceRowScope } from "./route-scope.js";
import type { SystemTables } from "./system-tables.js";
import { scopeTenant } from "./tenant-scope.js";

/** How a table's row names its tenant. */
export type TenantKey =
  | { readonly kind: "column"; readonly column: string }
  /** A field of the row's JSON document. */
  | { readonly kind: "document"; readonly field: string }
  /** The tenant of the row `column` points to. */
  | { readonly kind: "owner"; readonly column: string; readonly owner: TenantTable };

/** A table as SQL names it. */
export interface TableName {
  readonly schema: string | undefined;
  readonly name: string;
}

/** A table holding rows of a tenant. */
export interface TenantTable extends TableName {
  readonly tenant: TenantKey;
}

/** A table one of the jobs reads or deletes from, and the databases it is in
 *  (absent on a deployable with one database). */
export interface InDatabases<T> {
  readonly table: T;
  readonly databases?: readonly string[];
}

const PROVENANCE_TABLE = "provenance_records";

interface FinalTable extends InDatabases<TableShape> {
  readonly chain: Pick<ChainHistory, "kind" | "name">;
}

/** The tables each chain of `histories` leaves, after its last generation. */
function finalTables(histories: readonly ChainHistory[]): FinalTable[] {
  return histories.flatMap((h) =>
    (h.migrations.at(-1)?.next.tables ?? []).map((table) => ({
      table,
      chain: { kind: h.kind, name: h.name },
      ...(h.databases ? { databases: h.databases } : {}),
    })),
  );
}

/** The columns that date a row of `t`, where it is the table of audit entries, change
 *  records or access records.  An access record has two: the app moves `lastSeen`, so
 *  it alone could date a row back into the purge.  The
 *  change records are told from an author's own `audit_records` by their key. */
function agedColumns(t: TableShape): readonly string[] | undefined {
  if (t.name === AUDIT_RECORDS_TABLE && t.primaryKey[0] === AUDIT_RECORDS_PK) return ["at"];
  for (const [builtin, columns] of [
    [AUDIT_STORE.name, ["at"]],
    [
      ACCESS_RECORD_AGGREGATE.name,
      [valueColumn(ACCESS_RECORD_FIELDS.firstSeen), valueColumn(ACCESS_RECORD_FIELDS.lastSeen)],
    ],
  ] as const) {
    const named = t.declaration === undefined || t.declaration === builtin;
    if (named && t.name === tableNameFor(builtin)) return columns;
  }
  return undefined;
}

/** The lineage records: what a tenant's own fields were computed from, so they go
 *  with the tenant's rows and not by the audit retention. */
const isProvenance = (t: TableShape): boolean =>
  t.name === PROVENANCE_TABLE && t.primaryKey[0] === "trace_id";

/** `ctx`'s tables whose own rows belong to a tenant, by name: an aggregate's with
 *  its tenant field, any other with none. */
function ownedTables(
  ctx: BoundedContextIR,
  sys: Pick<SystemIR, "tenancy">,
): ReadonlyMap<string, string | undefined> {
  // An event-sourced workflow's instance is its stream in the context's log.
  const instances = ctx.workflows.filter((w) => workflowInstanceRowScope(w));
  const logged = eventLogCarriesTenant(ctx) || instances.some((w) => w.eventSourced);
  return new Map<string, string | undefined>([
    ...ctx.aggregates
      .filter((a) => classifyTenantStance(a, sys) === "tenantOwned")
      .map((a) => [aggregateTableName(a, ctx.aggregates), tenantFieldName(a)] as const),
    ...(logged ? [[eventLogTable(ctx.name), undefined] as const] : []),
    ...foldTables(ctx.projections)
      .filter((p) => foldTenancyFor(p))
      .map((p) => [projectionTableName(p), undefined] as const),
    ...instances.map((w) => [workflowStateTable(w), undefined] as const),
  ]);
}

/** What the purge of one tenant does with each table of a deployable. */
export interface TenantPurge {
  /** Tables whose rows of the tenant are deleted, a part's after its owner's. */
  readonly purged: readonly InDatabases<TenantTable>[];
  /** Every other table: a row in one that names the tenant is reported. */
  readonly kept: readonly InDatabases<TableName>[];
  /** The tables, of both lists, whose rows can hold an uploaded file: an
   *  aggregate's and its parts'.  A delivery row, a fold or a history entry that
   *  repeats a file's key does not hold the file. */
  readonly holders: readonly TableName[];
  /** The lineage tables, with the types whose lineage names its tenant: a row of
   *  one that does not was written before the column existed, and no purge can
   *  tell whose it is.  The job counts them. */
  readonly unattributed: readonly InDatabases<TableName & { readonly types: readonly string[] }>[];
}

export function tenantPurge(
  sys: Pick<SystemIR, "tenancy">,
  contexts: readonly BoundedContextIR[],
  histories: readonly ChainHistory[],
  systemTables: SystemTables,
): TenantPurge {
  const owned = new Map(contexts.map((c) => [c.name, ownedTables(c, sys)] as const));
  const all = finalTables(histories);
  const keyOf = (schema: string | undefined, name: string): string => `${schema ?? ""}.${name}`;
  const found = new Map<string, InDatabases<TenantTable>>();
  const add = (t: FinalTable, tenant: TenantKey): void => {
    const { schema, name } = t.table;
    found.set(keyOf(schema, name), {
      table: { schema, name, tenant },
      ...(t.databases ? { databases: t.databases } : {}),
    });
  };
  for (const t of all) {
    if (agedColumns(t.table) !== undefined) continue;
    const has = (column: string): boolean => t.table.columns.some((c) => c.name === column);
    if (t.chain.kind === "deployable") {
      const { outbox, upload } = systemTables.name;
      if ((t.table.name === outbox || t.table.name === upload) && has("tenant"))
        add(t, { kind: "column", column: "tenant" });
      continue;
    }
    const tables = owned.get(t.chain.name);
    if (!tables?.has(t.table.name) && !isProvenance(t.table)) continue;
    const field = tables?.get(t.table.name);
    if (has(TENANT_COLUMN)) add(t, { kind: "column", column: TENANT_COLUMN });
    // The one other shape of an aggregate's row: its state as a document.
    else if (has("data") && field !== undefined) add(t, { kind: "document", field });
  }
  // Parts of parts: until no table is newly reached.
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of all) {
      if (found.has(keyOf(t.table.schema, t.table.name))) continue;
      for (const fk of t.table.foreignKeys) {
        if (fk.onDelete !== "cascade") continue;
        const owner = found.get(keyOf(fk.refSchema ?? t.table.schema, fk.refTable));
        if (!owner) continue;
        add(t, { kind: "owner", column: fk.column, owner: owner.table });
        grew = true;
        break;
      }
    }
  }
  const derived = new Map(
    contexts.map((c) => [
      c.name,
      new Set([
        ...foldTables(c.projections).map(projectionTableName),
        ...c.workflows.map(workflowStateTable),
      ]),
    ]),
  );
  return {
    holders: all
      .filter(
        ({ table, chain }) =>
          chain.kind === "context" &&
          agedColumns(table) === undefined &&
          !isProvenance(table) &&
          !derived.get(chain.name)?.has(table.name),
      )
      .map(({ table }) => ({ schema: table.schema, name: table.name })),
    unattributed: all.flatMap((t) => {
      const ctx = contexts.find((c) => c.name === t.chain.name);
      if (t.chain.kind !== "context" || !ctx || !isProvenance(t.table)) return [];
      const types = ctx.aggregates
        .filter((a) => scopeTenant(a) !== undefined)
        .flatMap((a) => [a.name, ...a.parts.map((p) => p.name)]);
      if (types.length === 0) return [];
      const { schema, name } = t.table;
      return [
        {
          table: { schema, name, types },
          ...(t.databases ? { databases: t.databases } : {}),
        },
      ];
    }),
    purged: [...found.values()],
    kept: all
      .filter((t) => !found.has(keyOf(t.table.schema, t.table.name)))
      .map((t) => ({
        table: { schema: t.table.schema, name: t.table.name },
        ...(t.databases ? { databases: t.databases } : {}),
      })),
  };
}

/** A table the audit purge deletes from, and the columns that must all lie before the
 *  cutoff. */
export interface AgedTable extends TableName {
  readonly at: readonly string[];
}

/** Every table the audit retention covers: the per-context change records, the
 *  built-in `AuditEntry` store, and the access records. */
export function agedTables(histories: readonly ChainHistory[]): InDatabases<AgedTable>[] {
  const seen = new Set<string>();
  return finalTables(histories).flatMap((t) => {
    const { schema, name } = t.table;
    const at = agedColumns(t.table);
    const key = `${schema ?? ""}.${name}`;
    if (at === undefined || seen.has(key)) return [];
    seen.add(key);
    return [{ table: { schema, name, at }, ...(t.databases ? { databases: t.databases } : {}) }];
  });
}

/** Where data of a tenant may be that its purge neither deletes nor finds, in
 *  words: the job prints this list, so an operator knows what is left to do. */
export function uncoveredPlaces(
  sys: Pick<SystemIR, "dataSources" | "storages" | "deployables">,
  deployable: Pick<DeployableIR, "name" | "dataSourceNames">,
  histories: readonly ChainHistory[],
  systemTables: SystemTables,
  brokerChannels: readonly string[],
): string[] {
  const tables = finalTables(histories).map((t) => t.table);
  const wired = sys.dataSources.filter((r) => deployable.dataSourceNames.includes(r.name));
  const storageType = (name: string): string | undefined =>
    sys.storages.find((s) => s.name === name)?.type;
  const resource = (r: (typeof wired)[number]): string | undefined => {
    switch (r.kind) {
      case "objectStore":
        return `object store '${r.name}': ${
          tables.some((t) => t.name === systemTables.name.upload)
            ? "uploads from before they were recorded that no row holds"
            : "uploads no row holds"
        }, files whose key names no tenant, and objects the app wrote itself`;
      case "queue":
        return `queue '${r.name}': messages not yet read`;
      case "mailer":
        return `mailer '${r.name}': mail already sent`;
      case "api":
        return `api '${r.name}': what the app sent to it`;
      case "cache":
        return storageType(r.storageName) === "redis"
          ? `cache '${r.name}': cached rows, until they expire`
          : undefined;
      default:
        return undefined;
    }
  };
  return [
    ...wired.flatMap((r) => resource(r) ?? []),
    ...brokerChannels.map((c) => `channel '${c}': messages the broker still holds`),
    ...(tables.some((t) => t.name === systemTables.name.idempotencyKey)
      ? ["answers kept for repeated request keys, for a day"]
      : []),
    ...(tables.some((t) => t.name === systemTables.name.sendResult)
      ? ["stored results of sends between this deployable's databases, which name no tenant"]
      : []),
    ...sys.deployables
      .filter((d) => d.name !== deployable.name && databaseOf(sys, d) !== undefined)
      .map((d) => `deployable '${d.name}': shared data in its own database`),
    "database backups, database logs and application logs",
  ];
}
