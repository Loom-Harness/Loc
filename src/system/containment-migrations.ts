// What a change of an aggregate's `contains` clauses does to the parts already stored.
//
// The rows of a part say who holds them in key columns (`src/ir/plan/part-keys.ts`), and
// those columns follow the clauses:
//
//   one clause becomes several   the rows gain `contained_as` and belong to the one there was
//   a clause is renamed          its rows take the new name
//   a clause goes                its parts go
//   an owner goes                the parts it held go, ahead of its key column
//
// A table records the clauses it was derived from (`TableShape.containedBy`), because with
// one clause no column names it.  A clause that is gone without a declared rename refuses
// the generation: the diff cannot tell a rename from a removal, and one of them deletes rows.

import { CLAUSE_COLUMN } from "../ir/plan/part-keys.js";
import type { SchemaSnapshot, TableShape } from "../ir/types/migrations-ir.js";

/** A declared rename of a clause: the owner key of its rows, and both names. */
export interface ClauseRename {
  readonly table: string;
  readonly schema?: string;
  readonly ownerColumn: string;
  readonly from: string;
  readonly to: string;
}

export interface ContainmentPlan {
  /** What the rows of a table that gains `contained_as` hold in it. */
  readonly backfills: readonly {
    table: string;
    schema?: string;
    column: string;
    valueSql: string;
    constant: boolean;
  }[];
  /** Ahead of the schema steps: the parts no clause holds any more go. */
  readonly before: readonly string[];
  /** After them: the rows of a renamed clause take its new name. */
  readonly after: readonly string[];
  /** `schema.table.column` of an owner key that is required again once `before` ran. */
  readonly filled: readonly { schema?: string; table: string; column: string }[];
  /** One line per clause whose stored parts would be deleted. */
  readonly refusals: readonly string[];
}

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const literal = (v: string): string => `'${v.replace(/'/g, "''")}'`;

export function containmentPlan(
  prev: SchemaSnapshot | null,
  next: SchemaSnapshot,
  renames: readonly ClauseRename[],
): ContainmentPlan {
  const plan = {
    backfills: [] as ContainmentPlan["backfills"][number][],
    before: [] as string[],
    after: [] as string[],
    filled: [] as ContainmentPlan["filled"][number][],
    refusals: [] as string[],
  };
  const has = (t: TableShape, column: string): boolean => t.columns.some((c) => c.name === column);
  for (const now of next.tables) {
    const was = prev?.tables.find((t) => t.name === now.name && t.schema === now.schema);
    if (!was?.containedBy || !now.containedBy) continue;
    const at = { table: now.name, ...(now.schema === undefined ? {} : { schema: now.schema }) };
    const sql = [now.schema, now.name].flatMap((n) => (n ? [quoteIdent(n)] : [])).join(".");
    const kept: { column: string; clause: string }[] = [];
    for (const { column, clauses } of was.containedBy) {
      const owner = now.containedBy.find((o) => o.column === column);
      const several = was.containedBy.length > 1;
      const held = `${quoteIdent(column)} IS NOT NULL`;
      for (const clause of clauses) {
        const rename = renames.find(
          (r) =>
            r.table === now.name &&
            r.schema === now.schema &&
            r.ownerColumn === column &&
            r.from === clause &&
            !clauses.includes(r.to),
        );
        const name = owner?.clauses.includes(clause) ? clause : rename?.to;
        const named = has(was, CLAUSE_COLUMN)
          ? `${quoteIdent(CLAUSE_COLUMN)} = ${literal(clause)}`
          : undefined;
        const rows = [...(several ? [held] : []), ...(named ? [named] : [])].join(" AND ");
        if (name !== undefined && owner?.clauses.includes(name)) {
          kept.push({ column, clause: name });
          if (name !== clause && named && has(now, CLAUSE_COLUMN))
            plan.after.push(
              `UPDATE ${sql} SET ${quoteIdent(CLAUSE_COLUMN)} = ${literal(name)} WHERE ${rows}`,
            );
          continue;
        }
        // One clause became another under the same key: nothing stored names it, so its
        // rows are the new clause's.
        if (!named && !has(now, CLAUSE_COLUMN) && owner) continue;
        plan.before.push(`DELETE FROM ${sql}${rows === "" ? "" : ` WHERE ${rows}`}`);
        plan.refusals.push(
          `  - ${sql}: the parts held as '${clause}' (${column}) have no clause left`,
        );
      }
    }
    if (has(now, CLAUSE_COLUMN) && !has(was, CLAUSE_COLUMN)) {
      const names = [...new Set(kept.map((k) => k.clause))];
      const [only] = names;
      plan.backfills.push({
        ...at,
        column: CLAUSE_COLUMN,
        // With none kept the deletes above leave no row to fill.
        valueSql:
          names.length > 1
            ? `CASE ${kept.map((k) => `WHEN ${quoteIdent(k.column)} IS NOT NULL THEN ${literal(k.clause)}`).join(" ")} END`
            : literal(only ?? now.containedBy[0]!.clauses[0]!),
        constant: names.length <= 1,
      });
    }
    for (const c of now.columns) {
      const before = was.columns.find((p) => p.name === c.name);
      const isKey = now.containedBy.some((o) => o.column === c.name);
      if (isKey && before?.nullable && !c.nullable) plan.filled.push({ ...at, column: c.name });
    }
  }
  return plan;
}
