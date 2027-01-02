// `matches(q, title, …)` over columns, as the query builder takes it.
import { type Column, type SQL, sql } from "drizzle-orm";
import { WORD_VECTOR, wordQuery } from "../kernel/words";

/** The words of `columns` together.  The `search(…)` index of a table holds this
 *  expression, so a query that spells it otherwise would not use the index. */
export function wordVector(...columns: Column[]): SQL {
  const text = sql.join(
    columns.map((column) => sql`coalesce(${column}, '')`),
    sql.raw(" || ' ' || "),
  );
  return sql`${sql.raw(WORD_VECTOR[0])}${text}${sql.raw(WORD_VECTOR[1])}`;
}

/** Whether every word of `asked` starts a word in one of `columns`. */
export function wordMatch(asked: string | null | undefined, ...columns: Column[]): SQL {
  const query = wordQuery(asked);
  return query === "" ? sql`true` : sql`${wordVector(...columns)} @@ ${query}::tsquery`;
}
