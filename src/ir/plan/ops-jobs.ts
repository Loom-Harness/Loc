// What the two operator jobs of a deployable delete (docs/tenancy.md → "Purging
// a closed org", docs/boundaries.md):
//
//   - the org purge: every row of one closed org, in every table the deployable's
//     migration chains leave behind, so a table a later feature adds is covered
//     without being listed;
//   - the audit purge: audit entries older than a retention period.
//
// A table's rows belong to an org in one of four ways: it has a `tenant_id`
// column; it is the delivery outbox, whose column is `tenant`; it stores its
// aggregate as one document, which carries `tenantId`; or it holds the parts of
// such a row (a child, value-collection or join table), reached by its cascading
// foreign key.  Every other table is shared data or the registry, and stays: the
// registry row is what says the org is closed (`closed-org.ts`).
//
// `provenance_records` names no row and no org, so neither job can select from it.

import { AUDIT_RECORDS_TABLE } from "../../util/audit-records-table.js";
import { AUDIT_STORE } from "../../util/builtin-aggregates.js";
import { tableNameFor } from "../../util/storage-names.js";
import type { BoundedContextIR, SystemIR } from "../types/loom-ir.js";
import type { SchemaSnapshot, TableShape } from "../types/migrations-ir.js";
import { classifyTenantStance, TENANT_OWNED_TENANT_ID_FIELD } from "../util/tenant-stance.js";
import type { ChainHistory } from "./migration-chains.js";
import type { SystemTables } from "./system-tables.js";

/** How a table's row names its org. */
export type OrgKey =
  | { readonly kind: "column"; readonly column: string }
  /** A field of the row's JSON document. */
  | { readonly kind: "document"; readonly field: string }
  /** The org of the row `column` points to. */
  | { readonly kind: "owner"; readonly column: string; readonly owner: OrgTable };

/** A table holding rows of an org. */
export interface OrgTable {
  readonly schema: string | undefined;
  readonly name: string;
  readonly org: OrgKey;
}

/** A table one of the jobs deletes from, and the databases it is in (absent on a
 *  deployable with one database). */
export interface InDatabases<T> {
  readonly table: T;
  readonly databases?: readonly string[];
}

const TENANT_COLUMN = "tenant_id";

/** The tables each chain of `histories` leaves, after its last generation. */
function finalTables(histories: readonly ChainHistory[]): InDatabases<TableShape>[] {
  return histories.flatMap((h) => {
    const last: SchemaSnapshot | undefined = h.migrations.at(-1)?.next;
    return (last?.tables ?? []).map((table) => ({
      table,
      ...(h.databases ? { databases: h.databases } : {}),
    }));
  });
}

/** Every table holding rows of an org, a part's table after its owner's. */
export function orgTables(
  sys: Pick<SystemIR, "tenancy">,
  contexts: readonly BoundedContextIR[],
  histories: readonly ChainHistory[],
  systemTables: SystemTables,
): InDatabases<OrgTable>[] {
  const documents = new Set(
    contexts
      .flatMap((c) => c.aggregates)
      .filter((a) => a.savingShape === "document" && classifyTenantStance(a, sys) === "tenantOwned")
      .map((a) => a.name),
  );
  const all = finalTables(histories);
  const keyOf = (schema: string | undefined, name: string): string => `${schema ?? ""}.${name}`;
  const found = new Map<string, InDatabases<OrgTable>>();
  const add = (t: InDatabases<TableShape>, org: OrgKey): void => {
    const { schema, name } = t.table;
    found.set(keyOf(schema, name), { ...t, table: { schema, name, org } });
  };
  for (const t of all) {
    const has = (column: string): boolean => t.table.columns.some((c) => c.name === column);
    if (has(TENANT_COLUMN)) add(t, { kind: "column", column: TENANT_COLUMN });
    else if (t.table.name === systemTables.name.outbox && has("tenant"))
      add(t, { kind: "column", column: "tenant" });
    else if (t.table.declaration !== undefined && documents.has(t.table.declaration))
      add(t, { kind: "document", field: TENANT_OWNED_TENANT_ID_FIELD });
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
  return [...found.values()];
}

/** A table of audit entries, each with the instant (`at`) it was written. */
export interface AuditTable {
  readonly schema: string | undefined;
  readonly name: string;
}

/** Every audit table: the per-context change records and the built-in
 *  `AuditEntry` store. */
export function auditTables(histories: readonly ChainHistory[]): InDatabases<AuditTable>[] {
  const names = new Set([AUDIT_RECORDS_TABLE, tableNameFor(AUDIT_STORE.name)]);
  const seen = new Set<string>();
  return finalTables(histories).flatMap((t) => {
    const { schema, name } = t.table;
    const key = `${schema ?? ""}.${name}`;
    if (!names.has(name) || seen.has(key)) return [];
    seen.add(key);
    return [{ ...t, table: { schema, name } }];
  });
}
