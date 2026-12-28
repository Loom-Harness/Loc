// `src/lib/sort-header.tsx` — the clickable header of a sortable `Table` column
// on the reference frontend and pack.  Emitted only when a page renders one.

export const REACT_SORT_HEADER_PATH = "src/lib/sort-header.tsx";
export const SORT_HEADER_MARKER = "<SortHeader ";

export const REACT_SORT_HEADER = `// Auto-generated.  Do not edit by hand.
import type { ReactNode } from "react";

/** The \`aria-sort\` of a column's header cell. */
export function ariaSort(field: string, sortKey: string, sortDir: string) {
  if (sortKey !== field) return "none";
  return sortDir === "asc" ? "ascending" : "descending";
}

/** A column header that sorts the table: a click selects the column, the next one
 *  turns the order around.  The arrow only draws what \`aria-sort\` states. */
export function SortHeader<Key extends string>({ field, sortKey, sortDir, onSort, children }: {
  field: Key;
  sortKey: Key;
  sortDir: string;
  onSort: (key: Key, dir: "asc" | "desc") => void;
  children: ReactNode;
}) {
  const active = sortKey === field;
  const arrow = sortDir === "asc" ? " ↑" : " ↓";
  return (
    <button
      type="button"
      style={{ background: "none", border: "none", padding: 0, font: "inherit", cursor: "pointer", userSelect: "none" }}
      onClick={() => onSort(field, active && sortDir === "asc" ? "desc" : "asc")}
    >
      {children}
      <span aria-hidden="true">{active ? arrow : ""}</span>
    </button>
  );
}
`;
