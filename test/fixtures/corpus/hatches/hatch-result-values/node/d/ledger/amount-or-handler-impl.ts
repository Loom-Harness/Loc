// Hand-written body the corpus ships for the node behavioural leg: it returns domain
// values, and the generated route serializes them.
import Decimal from "decimal.js";
import { AT, quoteOf } from "./quoted-handler-impl";
import type { AmountOrCtx, AmountOrRequest, AmountOrResult } from "./amount-or-handler-contract";

export async function amountOrImpl(request: AmountOrRequest, _ctx: AmountOrCtx): Promise<AmountOrResult> {
  if (request.n === 0) return { type: "Declined", missing: new Decimal("1.5"), until: AT };
  return { type: "money", value: quoteOf(request.n).total };
}
