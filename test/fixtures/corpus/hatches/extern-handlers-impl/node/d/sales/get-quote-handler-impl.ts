// Hand-written body the corpus ships for the node behavioural leg.
import type { GetQuoteCtx, GetQuoteRequest, GetQuoteResult } from "./get-quote-handler-contract";

export async function getQuoteImpl(request: GetQuoteRequest, _ctx: GetQuoteCtx): Promise<GetQuoteResult> {
  return `quote:${request.sku}`;
}
