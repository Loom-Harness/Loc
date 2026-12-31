import { DELIVERY_COLUMNS } from "../ir/plan/delivery.js";
import { PRINCIPAL_COPY_RENAMES, type PrincipalCopyRename } from "../ir/plan/principal-copy.js";
import type { SchemaSnapshot, TableShape } from "../ir/types/migrations-ir.js";
import { valueColumn } from "../ir/util/column-name.js";
import { AUDIT_STORE } from "../util/builtin-aggregates.js";

// ---------------------------------------------------------------------------
// Renamed fields of the caller's copy (`src/ir/plan/principal-copy.ts`).
//
// The copy is stored as JSON: in the `actor` of an audit row, and in the
// `origin` of an outbox row and of its payload (a parked delivery included).
// Renaming one of its fields leaves every stored copy with the old key, which
// no reader looks for, so the rename is a data step of the migration chain,
// recorded once per chain in the snapshot's `appliedDataMigrations` ledger.
//
// The audit log is append-only history of what was written.  This step keeps
// each value and renames the key it sits under, so the record says the same.
// Only a live backend writes the copy; a frozen one stores the declared claims.
// ---------------------------------------------------------------------------

const AUDIT_COLUMNS = AUDIT_STORE.fields.map((f) => valueColumn(f.column));

const renameKey = (r: PrincipalCopyRename): string => `caller-copy:${r.from}->${r.to}`;

/** The stored copies of `t`: the JSON column and the path of each copy in it. */
function storedCopies(t: TableShape): { column: string; paths: readonly (readonly string[])[] }[] {
  const json = (name: string): boolean =>
    t.columns.some((c) => c.name === name && c.type.kind === "json");
  // The audit store and the outbox, each by its columns: a model may choose the
  // plural that names the one, and the other is named after its deployable.
  const holds = (names: readonly string[]): boolean =>
    names.every((n) => t.columns.some((c) => c.name === n));
  if (json("actor") && holds(AUDIT_COLUMNS)) return [{ column: "actor", paths: [[]] }];
  if (json("origin") && holds(DELIVERY_COLUMNS.map((c) => c.name)))
    return [
      { column: "origin", paths: [["actor"], ["cause"]] },
      // The relay reads the origin out of the payload.
      {
        column: "payload",
        paths: [
          ["__origin", "actor"],
          ["__origin", "cause"],
        ],
      },
    ];
  return [];
}

const qi = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const path = (keys: readonly string[]): string => `'{${keys.join(",")}}'`;

/** The data steps a recorded chain still owes, and the ledger keys of every
 *  rename this generation settles: a table created now holds no old row, so its
 *  renames are recorded as applied with no step. */
export function callerCopyRenames(
  baseline: SchemaSnapshot | null,
  next: SchemaSnapshot,
  renames: readonly PrincipalCopyRename[] = PRINCIPAL_COPY_RENAMES,
): { steps: { key: string; sql: string }[]; settled: string[] } {
  const applied = new Set(baseline?.appliedDataMigrations ?? []);
  const steps: { key: string; sql: string }[] = [];
  const settled: string[] = [];
  const held = next.tables.filter((t) => storedCopies(t).length > 0);
  if (held.length === 0) return { steps, settled };
  const existed = (t: TableShape): boolean =>
    baseline?.tables.some((b) => b.name === t.name && b.schema === t.schema) ?? false;
  for (const r of renames) {
    const key = renameKey(r);
    if (applied.has(key)) continue;
    settled.push(key);
    for (const t of held.filter(existed)) {
      const table = t.schema ? `${qi(t.schema)}.${qi(t.name)}` : qi(t.name);
      for (const { column, paths } of storedCopies(t)) {
        const col = qi(column);
        for (const p of paths) {
          const from = path([...p, r.from]);
          steps.push({
            key,
            sql:
              `UPDATE ${table} SET ${col} = jsonb_set(${col} #- ${from}, ${path([...p, r.to])}, ` +
              `${col} #> ${from}) WHERE ${col} #> ${from} IS NOT NULL;`,
          });
        }
      }
    }
  }
  return { steps, settled };
}
