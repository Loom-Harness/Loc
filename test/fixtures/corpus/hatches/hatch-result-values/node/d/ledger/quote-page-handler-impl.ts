// Hand-written body the corpus ships for the node behavioural leg: it returns domain
// values, and the generated route serializes them.
import { quoteOf } from "./quoted-handler-impl";
import type { QuotePageCtx, QuotePageRequest, QuotePageResult } from "./quote-page-handler-contract";

export async function quotePageImpl(request: QuotePageRequest, _ctx: QuotePageCtx): Promise<QuotePageResult> {
  return { items: [quoteOf(request.n)], page: 1, pageSize: 20, total: 1, totalPages: 1 };
}
