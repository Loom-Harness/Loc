// Hand-written body the corpus ships for the node behavioural leg: it returns domain
// values, and the generated route serializes them.
import { quoteOf } from "./quoted-handler-impl";
import type { DatedCtx, DatedRequest, DatedResult } from "./dated-handler-contract";

export async function datedImpl(request: DatedRequest, _ctx: DatedCtx): Promise<DatedResult> {
  return quoteOf(request.n).at;
}
