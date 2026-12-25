// One page of a list read: the part every page reader spells alike.
//
//   const { rows, total } = await openBook(db).page(page, pageSize);
//   return wirePage({ items: rows, page, pageSize, total, totalPages: … }, bookWire);
//
// The rows come in the read's own order, which is total: a key or the grouping
// columns end it, so two pages never share a row or skip one.

import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { NODE_MODULES } from "./layout.js";

/** The parameters a page reader takes after its own. */
export const PAGE_PARAMS = "page: number, pageSize: number";

/** The page of `items` out of `total`, with the counts beside them. */
export const pageEnvelope = (items: string): string =>
  `{ ${items === "items" ? items : `items: ${items}`}, page, pageSize, total, totalPages: Math.ceil(total / pageSize) }`;

/** The call answering a page of `rows` out of `total`, each through `row`, the
 *  name of a serializer or a lambda. */
export function wirePageCall(rows: string, row: string): string {
  return `${ref(tsNamed(NODE_MODULES.wire, "wirePage"))}(${pageEnvelope(rows)}, ${row})`;
}

/** `count()`, drizzle's row count. */
const countOf = (): string => ref(tsNamed("drizzle-orm", "count"));

export interface StoredPage {
  /** The type of a row as `page` answers it. */
  readonly rowType: string;
  /** The drizzle table, or the MikroORM row class. */
  readonly source: string;
  /** The rows the caller may read: a drizzle condition, or a MikroORM filter. */
  readonly where: string | undefined;
  /** The columns that order the rows, by field name; together they are a key. */
  readonly order: readonly string[];
  /** The expression answering the page's rows from `rows`, as stored. */
  readonly rows: string;
}

/** The `page` method of a store whose rows sit in one table: the rows of one
 *  page, and the count of all of them.  `conn` is the store's handle. */
export function storePageLines(p: StoredPage, usingMikro: boolean): string[] {
  const head = `    async page(${PAGE_PARAMS}): Promise<{ rows: ${p.rowType}[]; total: number }> {`;
  const offset = "(page - 1) * pageSize";
  if (usingMikro) {
    const orderBy = p.order.map((c) => `${c}: "asc"`).join(", ");
    return [
      head,
      `      const [rows, total] = await conn.fork({ keepTransactionContext: true }).findAndCount(${p.source}, ${p.where ?? "{}"}, { orderBy: { ${orderBy} }, limit: pageSize, offset: ${offset} });`,
      `      return { rows: ${p.rows}, total };`,
      "    },",
    ];
  }
  const filter = p.where === undefined ? "" : `.where(${p.where})`;
  const orderBy = p.order.map((c) => `${p.source}.${c}`).join(", ");
  return [
    head,
    `      const [counted] = await conn.select({ value: ${countOf()}() }).from(${p.source})${filter};`,
    `      const rows = await conn.select().from(${p.source})${filter}.orderBy(${orderBy}).limit(pageSize).offset(${offset});`,
    `      return { rows: ${p.rows}, total: counted?.value ?? 0 };`,
    "    },",
  ];
}

/** The `page` method over rows only their stream or a merge can answer: `all` is
 *  the expression awaiting every row. */
export function memoryPageLines(rowType: string, all: string): string[] {
  return [
    `    async page(${PAGE_PARAMS}): Promise<{ rows: ${rowType}[]; total: number }> {`,
    `      const all = await ${all};`,
    "      return { rows: all.slice((page - 1) * pageSize, page * pageSize), total: all.length };",
    "    },",
  ];
}
