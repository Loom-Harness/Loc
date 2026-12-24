// Hand-written body the corpus ships for the node behavioural leg: it returns domain
// values, and the generated route serializes them.
import { quoteOf } from "./quoted-handler-impl";
import type { PricedCtx, PricedRequest, PricedResult } from "./priced-handler-contract";

export async function pricedImpl(request: PricedRequest, _ctx: PricedCtx): Promise<PricedResult> {
  return quoteOf(request.n).total;
}
