// Hand-written body the corpus ships for the node behavioural leg: it builds the page
// the request asks for.
import type { QuoteListCtx, QuoteListRequest, QuoteListResult } from "./quote-list-handler-contract";
import { quoteOf } from "./quoted-handler-impl";

export async function quoteListImpl(request: QuoteListRequest, _ctx: QuoteListCtx): Promise<QuoteListResult> {
  const { most, page, pageSize, sort, dir } = request;
  const all = Array.from({ length: most }, (_, i) => quoteOf(i + 1));
  if (sort === "total" && dir === "desc") all.reverse();
  const items = all.slice((page - 1) * pageSize, page * pageSize);
  return { items, page, pageSize, total: most, totalPages: Math.ceil(most / pageSize) };
}
