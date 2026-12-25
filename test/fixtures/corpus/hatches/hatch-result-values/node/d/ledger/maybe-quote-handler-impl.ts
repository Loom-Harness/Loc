// Hand-written body the corpus ships for the node behavioural leg: it returns domain
// values, and the generated route serializes them.
import { quoteOf } from "./quoted-handler-impl";
import type { MaybeQuoteCtx, MaybeQuoteRequest, MaybeQuoteResult } from "./maybe-quote-handler-contract";

export async function maybeQuoteImpl(request: MaybeQuoteRequest, _ctx: MaybeQuoteCtx): Promise<MaybeQuoteResult> {
  return request.n === 0 ? null : quoteOf(request.n);
}
