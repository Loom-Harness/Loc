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
// A renamed part or owner renames the table or the key, and holds the same rows.

import { CLAUSE_COLUMN } from "../ir/plan/part-keys.js";
import type { SchemaSnapshot, TableShape } from "../ir/types/migrations-ir.js";

/** A declared rename of a clause: the owner key of its rows, and both names.  The table and
 *  the key are the ones after this generation. */
export interface ClauseRename {
  readonly table: string;
  readonly schema?: string;
  readonly ownerColumn: string;
  readonly from: string;
  readonly to: string;
  /** A new clause takes the old name, so the rows leave a clause that is still there. */
  readonly kept?: boolean;
}

/** The renames this generation makes of tables and of columns; a column's table is named as
 *  it is afterwards. */
export interface PlaceRenames {
  readonly tables: readonly {
    schema?: string;
    fromSchema?: string | null;
    from: string;
    to: string;
  }[];
  readonly columns: readonly { schema?: string; table: string; from: string; to: string }[];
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
  /** One line per clause whose stored parts would be deleted, and per trade of two names. */
  readonly refusals: readonly string[];
}

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const literal = (v: string): string => `'${v.replace(/'/g, "''")}'`;
const qualified = (t: TableShape): string =>
  [t.schema, t.name].flatMap((n) => (n ? [quoteIdent(n)] : [])).join(".");
const has = (t: TableShape, column: string): boolean => t.columns.some((c) => c.name === column);

/** The recorded table whose rows `now` holds. */
function tableBefore(
  prev: SchemaSnapshot | null,
  now: TableShape,
  tables: PlaceRenames["tables"],
): TableShape | undefined {
  const named = (name: string, schema: string | undefined): TableShape | undefined =>
    prev?.tables.find((t) => t.name === name && t.schema === schema);
  const same = named(now.name, now.schema);
  if (same) return same;
  for (const r of tables) {
    if (r.to !== now.name || r.schema !== now.schema) continue;
    const from = r.fromSchema === undefined ? r.schema : (r.fromSchema ?? undefined);
    const was = named(r.from, from);
    if (was) return was;
  }
  return undefined;
}

/** The declared renames of one owner's clauses, each after the one that frees its new name.
 *  Two clauses never become one: a rename onto a name that stays stored is left out. */
function renamesInOrder(
  stored: readonly string[],
  now: readonly string[],
  renames: readonly ClauseRename[],
): Map<string, string> {
  const left = renames.filter(
    (r) => stored.includes(r.from) && now.includes(r.to) && (r.kept || !now.includes(r.from)),
  );
  const taken = new Set(stored);
  const out = new Map<string, string>();
  for (;;) {
    const at = left.findIndex((r) => !out.has(r.from) && !taken.has(r.to));
    if (at < 0) return out;
    const [r] = left.splice(at, 1);
    out.set(r!.from, r!.to);
    taken.delete(r!.from);
    taken.add(r!.to);
  }
}

/** The one clause that held the rows of a table recorded without its clauses: there never was
 *  a second one then.  Undefined where no column names a clause now either; a refusal where
 *  the owner has several it could have been. */
function onlyClause(
  was: TableShape,
  now: TableShape,
  columnNow: (column: string) => string,
  renames: readonly ClauseRename[],
): TableShape["containedBy"] | string {
  if (!has(now, CLAUSE_COLUMN)) return undefined;
  for (const { name: column } of was.columns) {
    const owner = now.containedBy?.find((o) => o.column === columnNow(column));
    if (!owner) continue;
    const renamed = renames.filter((r) => r.ownerColumn === owner.column);
    if (renamed.length === 1) return [{ column, clauses: [renamed[0]!.from] }];
    if (owner.clauses.length === 1) return [{ column, clauses: [...owner.clauses] }];
    return (
      `  - ${qualified(was)}: recorded before the migrations named the clause of a part, so ` +
      `nothing says whether its rows are '${owner.clauses.join("' or '")}'; first record any ` +
      `other change of this context with the one clause there was`
    );
  }
  return undefined;
}

export function containmentPlan(
  prev: SchemaSnapshot | null,
  next: SchemaSnapshot,
  renames: readonly ClauseRename[],
  places: PlaceRenames,
  /** Renames that trade the names of two clauses, each pair once. */
  traded: readonly ClauseRename[],
): ContainmentPlan {
  const plan = {
    backfills: [] as ContainmentPlan["backfills"][number][],
    before: [] as string[],
    after: [] as string[],
    filled: [] as ContainmentPlan["filled"][number][],
    refusals: [] as string[],
  };
  for (const now of next.tables) {
    const was = tableBefore(prev, now, places.tables);
    if (!was || !now.containedBy) continue;
    const at = { table: now.name, ...(now.schema === undefined ? {} : { schema: now.schema }) };
    const isHere = (r: { table: string; schema?: string }): boolean =>
      r.table === now.name && r.schema === now.schema;
    const columnNow = (column: string): string =>
      has(now, column)
        ? column
        : (places.columns.find((r) => isHere(r) && r.from === column && has(now, r.to))?.to ??
          column);
    const recorded = was.containedBy ?? onlyClause(was, now, columnNow, renames.filter(isHere));
    if (recorded === undefined) continue;
    if (typeof recorded === "string") {
      plan.refusals.push(recorded);
      plan.before.push(`DELETE FROM ${qualified(was)}`);
      const valueSql = literal(now.containedBy[0]!.clauses[0]!);
      plan.backfills.push({ ...at, column: CLAUSE_COLUMN, valueSql, constant: true });
      continue;
    }
    const several = recorded.length > 1;
    const named = has(was, CLAUSE_COLUMN);
    /** The rows of one clause, under the names the table has before or after the steps. */
    const rowsOf = (column: string, clause: string): string =>
      [
        ...(several ? [`${quoteIdent(column)} IS NOT NULL`] : []),
        ...(named ? [`${quoteIdent(CLAUSE_COLUMN)} = ${literal(clause)}`] : []),
      ].join(" AND ");
    const kept: { column: string; clause: string }[] = [];
    for (const { column: before, clauses } of recorded) {
      const column = columnNow(before);
      const owner = now.containedBy.find((o) => o.column === column);
      // Both names are there before and after, so nothing in the schema would say the trade
      // has been made, and it would be made again.
      for (const t of traded.filter((r) => isHere(r) && r.ownerColumn === column)) {
        if (![t.from, t.to].every((c) => clauses.includes(c) && owner?.clauses.includes(c)))
          continue;
        plan.refusals.push(
          `  - ${qualified(was)}: '${t.from}' and '${t.to}' trade names in one step, which moves no parts; rename one of them to a third name in a migration of its own, or take the step out`,
        );
      }
      const renamed = renamesInOrder(
        clauses,
        owner?.clauses ?? [],
        renames.filter((r) => isHere(r) && r.ownerColumn === column),
      );
      for (const clause of clauses) {
        const name = renamed.get(clause) ?? clause;
        if (owner?.clauses.includes(name)) {
          kept.push({ column, clause: name });
          continue;
        }
        // One clause became another under the same key: nothing stored names it, so its
        // rows are the new clause's.
        if (!named && !has(now, CLAUSE_COLUMN) && owner) continue;
        const rows = rowsOf(before, clause);
        plan.before.push(`DELETE FROM ${qualified(was)}${rows === "" ? "" : ` WHERE ${rows}`}`);
        plan.refusals.push(
          `  - ${qualified(was)}: the parts held as '${clause}' (${before}) have no clause left`,
        );
      }
      if (!named || !has(now, CLAUSE_COLUMN)) continue;
      for (const [from, to] of renamed)
        plan.after.push(
          `UPDATE ${qualified(now)} SET ${quoteIdent(CLAUSE_COLUMN)} = ${literal(to)} WHERE ${rowsOf(column, from)}`,
        );
    }
    if (has(now, CLAUSE_COLUMN) && !named) {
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
    for (const { column: before } of recorded) {
      const column = columnNow(before);
      const optional = was.columns.find((c) => c.name === before)?.nullable;
      if (optional && now.columns.some((c) => c.name === column && !c.nullable))
        plan.filled.push({ ...at, column });
    }
  }
  return plan;
}
