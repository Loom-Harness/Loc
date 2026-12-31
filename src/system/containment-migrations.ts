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
import type { IndexShape, SchemaSnapshot, TableShape } from "../ir/types/migrations-ir.js";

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
  readonly columns: readonly {
    schema?: string;
    table: string;
    from: string;
    to: string;
    /** The old name is a new column. */
    kept?: true;
  }[];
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
  // A renamed part's old name may belong to a new part, whose table starts empty.
  const left = tables.some(
    (r) =>
      r.from === now.name && (r.fromSchema ?? r.schema) === now.schema && !named(r.to, r.schema),
  );
  if (same && !left) return same;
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
): [string, string][] {
  const left = renames.filter(
    (r) => stored.includes(r.from) && now.includes(r.to) && (r.kept || !now.includes(r.from)),
  );
  const taken = new Set(stored);
  const out: [string, string][] = [];
  for (;;) {
    const at = left.findIndex((r) => taken.has(r.from) && !taken.has(r.to));
    if (at < 0) return out;
    const [r] = left.splice(at, 1);
    out.push([r!.from, r!.to]);
    taken.delete(r!.from);
    taken.add(r!.to);
  }
}

export function containmentPlan(
  prev: SchemaSnapshot | null,
  next: SchemaSnapshot,
  renames: readonly ClauseRename[],
  places: PlaceRenames,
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
    if (!was?.containedBy || !now.containedBy) continue;
    const at = { table: now.name, ...(now.schema === undefined ? {} : { schema: now.schema }) };
    const isHere = (r: { table: string; schema?: string }): boolean =>
      r.table === now.name && r.schema === now.schema;
    const columnNow = (column: string): string =>
      places.columns.find(
        (r) =>
          isHere(r) &&
          r.from === column &&
          has(now, r.to) &&
          !has(was, r.to) &&
          (r.kept || !has(now, column)),
      )?.to ?? column;
    const several = was.containedBy.length > 1;
    const named = has(was, CLAUSE_COLUMN);
    /** The rows of one clause, under the names the table has before or after the steps. */
    const rowsOf = (column: string, clause: string): string =>
      [
        ...(several ? [`${quoteIdent(column)} IS NOT NULL`] : []),
        ...(named ? [`${quoteIdent(CLAUSE_COLUMN)} = ${literal(clause)}`] : []),
      ].join(" AND ");
    const kept: { column: string; clause: string }[] = [];
    for (const { column: before, clauses } of was.containedBy) {
      const column = columnNow(before);
      const owner = now.containedBy.find((o) => o.column === column);
      const renamed = renamesInOrder(
        clauses,
        owner?.clauses ?? [],
        renames.filter((r) => isHere(r) && r.ownerColumn === column),
      );
      for (const clause of clauses) {
        const name = renamed.find(([from]) => from === clause)?.[1] ?? clause;
        if (owner?.clauses.includes(name)) {
          kept.push({ column, clause: name });
          continue;
        }
        // One clause became another under the same key: nothing stored names it, so its
        // rows are the new clause's.
        if (!named && !has(now, CLAUSE_COLUMN) && owner) continue;
        const rows = rowsOf(before, clause);
        plan.before.push(`DELETE FROM ${qualified(was)}${rows === "" ? "" : ` WHERE ${rows}`}`);
        const holder = was.foreignKeys.find((fk) => fk.column === before)?.refTable;
        // The table of its owner goes too, which is refused as a dropped table: a rename of
        // the owner is what would keep both.
        if (!next.tables.some((t) => tableBefore(prev, t, places.tables)?.name === holder))
          continue;
        const inPart = prev?.tables.some(
          (t) => t.name === holder && t.schema === was.schema && t.containedBy !== undefined,
        );
        plan.refusals.push(
          `  - ${qualified(was)}: the parts held as '${clause}' (${before}) have no clause left; ` +
            (inPart
              ? "it is a clause of a part, which no step can rename"
              : `if it was renamed, say so, and they stay: \`migration "…" { <Aggregate>.${clause} -> <new name> }\``),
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
    for (const { column: before } of was.containedBy) {
      const column = columnNow(before);
      const optional = was.columns.find((c) => c.name === before)?.nullable;
      if (optional && now.columns.some((c) => c.name === column && !c.nullable))
        plan.filled.push({ ...at, column });
    }
  }
  return plan;
}

/** The clause names a `contained_as IN (…)` predicate lists. */
const listed = (predicate: string | undefined): string[] =>
  [...(predicate ?? "").matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1]!.replaceAll("''", "'"));

/** The clauses of one owner that may hold several stored parts and take at most one now. */
export interface MadeSingle {
  /** By their names in the model now; empty where no stored row is in the way. */
  readonly now: readonly string[];
  /** By the names the rows are stored under. */
  readonly stored: readonly string[];
}

/** What a new unique index over an owner key says about the parts stored before it, or
 *  undefined for an index over anything else.  `was` and `now` are one table, `ownerKey` the
 *  index's owner column as stored. */
export function clausesMadeSingle(
  index: IndexShape,
  was: TableShape,
  now: TableShape | undefined,
  ownerKey: string,
): MadeSingle | undefined {
  const [column, clause, ...rest] = index.columns;
  const owner = now?.containedBy?.find((o) => o.column === column);
  if (!owner || rest.length > 0 || (clause !== undefined && clause !== CLAUSE_COLUMN))
    return undefined;
  const single = clause === undefined ? owner.clauses : listed(index.predicate);
  // A table recorded without its clauses may hold several parts under any of them.
  const stored = was.containedBy?.find((o) => o.column === ownerKey)?.clauses;
  if (!stored) return { now: single, stored: single };
  const one = was.indexes.find((i) => i.unique && i.columns[0] === ownerKey);
  const singleBefore = one ? (one.columns.length === 1 ? stored : listed(one.predicate)) : [];
  const lists = stored.filter((c) => !singleBefore.includes(c));
  // A clause that is gone may be a new one under its old name.
  const gone = lists.filter((c) => !owner.clauses.includes(c));
  const kept = single.filter((c) => lists.includes(c));
  const added = gone.length > 0 ? single.filter((c) => !stored.includes(c)) : [];
  return { now: [...kept, ...added], stored: [...kept, ...(added.length > 0 ? gone : [])] };
}

/** A `sql before` statement that keeps one part of each owner, the one with the lowest id,
 *  under each of the stored `clauses`. */
export function keepOnePart(was: TableShape, ownerKey: string, clauses: readonly string[]): string {
  const table = was.schema ? `${was.schema}.${was.name}` : was.name;
  const named = has(was, CLAUSE_COLUMN)
    ? ` AND p.${CLAUSE_COLUMN} IN (${clauses.map(literal).join(", ")}) AND kept.${CLAUSE_COLUMN} = p.${CLAUSE_COLUMN}`
    : "";
  return `DELETE FROM ${table} p USING ${table} kept WHERE kept.${ownerKey} = p.${ownerKey} AND kept.id < p.id${named}`;
}
