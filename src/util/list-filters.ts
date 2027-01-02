// The names of a list's search and filter values: the fields of the `query` record that
// `has handlers(search: …, filters: …)` writes, which are also the parameters of the list
// route.  The page side finds the controls of a hand-written record by the same names.

/** The text a list is searched for. */
export const SEARCH_PARAM = "q";

/** The two ends of a range over the field `name`.  A day is a span of a `datetime`, so
 *  its upper end is left out (`dueFrom` up to, not at, `dueBefore`); every other type
 *  holds single values, and both ends are in (`costFrom`, `costTo`). */
export function rangeParams(name: string, type: string): readonly [from: string, to: string] {
  return [`${name}From`, type === "datetime" ? `${name}Before` : `${name}To`];
}
