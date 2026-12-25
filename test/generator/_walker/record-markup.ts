// A record on a page that reads no api: the ui members a cross-frontend test
// renders when its subject is how a FIELD of a record is displayed, not how the
// record is fetched.  Only the reference pair renders a page's api reads, so a
// frozen frontend gets the record as a component parameter or as page state.

/** The members of a ui on `framework` (`elixir` for LiveView) that show records
 *  of `aggregate`.  `columns` are `Table` columns over the rows; `record` is
 *  markup over one record named `entry`.
 *
 *  The markup-file frontends take the record as a component parameter, typed
 *  with the api client's response type.  Feliz and Flutter emit a component only
 *  where a page uses it, and LiveView emits none with an array parameter, so
 *  there the records are page state. */
export function recordMarkup(
  framework: string,
  aggregate: string,
  parts: { columns?: string; record?: string },
): string {
  const table = parts.columns ? `Table { rows: rows, ${parts.columns} }` : "";
  const each = parts.record ? `For { each: rows, entry => Stack { ${parts.record} } }` : "";
  const card = parts.record
    ? `component RecordCard(entry: ${aggregate}) { body: Stack { ${parts.record} } }`
    : "";
  const state = (body: string[]): string =>
    `page Board { route: "/board" state { rows: ${aggregate}[] = [] } body: Stack { ${body
      .filter(Boolean)
      .join(", ")} } }`;
  if (framework === "feliz" || framework === "flutter") return state([table, each]);
  if (framework === "elixir") {
    return `${card}\n${table ? state([table]) : 'page Board { route: "/board" body: Text { "Board" } }'}`;
  }
  const rows = table ? `component RecordRows(rows: ${aggregate}[]) { body: ${table} }` : "";
  return `${card}\n${rows}\npage Board { route: "/board" body: Text { "Board" } }`;
}
