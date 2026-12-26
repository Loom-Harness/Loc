// Auto-generated.
// Multi-row writes of a save: one statement per batch of rows, not one per row.
import * as orm from "drizzle-orm";

/** `rows` in slices small enough for one statement's parameter limit; no slice
 *  for no rows, so an empty collection sends nothing. */
export function batches<T>(rows: readonly T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < rows.length; at += size) out.push(rows.slice(at, at + size));
  return out;
}

/** What a multi-row upsert may set: the columns of the table, by name. */
type Proposed<T extends orm.Table> = { [Column in keyof T["$inferInsert"]]?: orm.SQL };

/** The `SET` of a multi-row upsert: each column the rows carry takes the value
 *  the conflicting insert proposed for that row. */
export function proposed<T extends orm.Table>(table: T, row: object): Proposed<T> {
  const columns: Record<string, { name: string }> = orm.getTableColumns(table);
  const set = Object.keys(row).map((key) => [
    key,
    orm.sql`excluded.${orm.sql.identifier(columns[key]!.name)}`,
  ]);
  return Object.fromEntries(set) as Proposed<T>;
}
