// Auto-generated.
// The multi-row upsert of a save on Drizzle.
import * as orm from "drizzle-orm";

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
