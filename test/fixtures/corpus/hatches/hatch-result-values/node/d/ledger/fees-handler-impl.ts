// Hand-written body the corpus ships for the node behavioural leg: it returns domain
// values, and the generated route serializes them.
import { quoteOf } from "./quoted-handler-impl";
import type { FeesCtx, FeesRequest, FeesResult } from "./fees-handler-contract";

export async function feesImpl(request: FeesRequest, _ctx: FeesCtx): Promise<FeesResult> {
  return [quoteOf(request.n).fee];
}
