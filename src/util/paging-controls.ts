// The paging controls a call on a paged list read takes after its own
// arguments, in wire order.  The wire names them `page`, `pageSize`, `sort` and
// `dir`; the sort pair is spelled as `Table` spells it, because `sort:` inside a
// call is a repository's `sort: [...]` slot.  Each is optional, and an omitted
// one takes its default (`page` 1, `pageSize` 20, `sortKey` "id", `sortDir`
// "asc").  Shared by the argument check (`ir/plan/page-calls.ts`) and the hook
// binding (`generator/_walker/api-hook-detector.ts`).
export const PAGING_CONTROLS = ["page", "pageSize", "sortKey", "sortDir"] as const;
