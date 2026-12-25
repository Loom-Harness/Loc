// Hand-written body the corpus ships for the node behavioural leg: it returns domain
// values, and the generated route serializes them.
import { quoteOf } from "./quoted-handler-impl";
import type { QuotesCtx, QuotesRequest, QuotesResult } from "./quotes-handler-contract";

export async function quotesImpl(request: QuotesRequest, _ctx: QuotesCtx): Promise<QuotesResult> {
  return [quoteOf(request.n)];
}
