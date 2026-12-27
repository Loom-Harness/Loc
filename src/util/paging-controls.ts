// The paging controls a call on a paged list read takes after its own
// arguments and a paged handler's `query` record declares, in wire order.  The
// wire names them `page`, `pageSize`, `sort` and
// `dir`; the sort pair is spelled as `Table` spells it, because `sort:` inside a
// call is a repository's `sort: [...]` slot.  Each is optional, and an omitted
// one takes its default (`page` 1, `pageSize` 20, `sortKey` "id", `sortDir`
// "asc").  Shared by the argument check (`ir/plan/page-calls.ts`) and the hook
// binding (`generator/_walker/api-hook-detector.ts`).
export const PAGING_CONTROLS = ["page", "pageSize", "sortKey", "sortDir"] as const;
export type PagingControl = (typeof PAGING_CONTROLS)[number];

/** The query key each control rides the request as. */
export const PAGING_WIRE: Readonly<Record<PagingControl, string>> = {
  page: "page",
  pageSize: "pageSize",
  sortKey: "sort",
  sortDir: "dir",
};

/** The control a model names `name`, or undefined. */
export function pagingControl(name: string): PagingControl | undefined {
  return PAGING_CONTROLS.find((c) => c === name);
}

/** The control whose query key `key` is, when a model spells it another way:
 *  `sortKey` for `sort`, `sortDir` for `dir`. */
export function controlForWireKey(key: string): PagingControl | undefined {
  return PAGING_CONTROLS.find((c) => c !== key && PAGING_WIRE[c] === key);
}
