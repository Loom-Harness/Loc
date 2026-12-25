// Hand-written body the corpus ships for the node behavioural leg: it returns domain
// values, and the generated route serializes them.
import Decimal from "decimal.js";
import { AT, quoteOf } from "./quoted-handler-impl";
import type { QuoteOrCtx, QuoteOrRequest, QuoteOrResult } from "./quote-or-handler-contract";

export async function quoteOrImpl(request: QuoteOrRequest, _ctx: QuoteOrCtx): Promise<QuoteOrResult> {
  if (request.n === 0) return { type: "Declined", missing: new Decimal("1.5"), until: AT };
  return { type: "Quote", ...quoteOf(request.n) };
}
