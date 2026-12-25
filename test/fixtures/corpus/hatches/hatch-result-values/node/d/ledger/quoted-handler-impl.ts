// Hand-written body the corpus ships for the node behavioural leg: it returns domain
// values, and the generated route serializes them.
import Decimal from "decimal.js";
import type { Quote } from "./record-types";
import { Fee } from "./value-objects";
import type { QuotedCtx, QuotedRequest, QuotedResult } from "./quoted-handler-contract";

export const AT = new Date("2026-01-02T03:04:05.000Z");

export function quoteOf(n: number): Quote {
  const fee = new Fee(new Decimal("0.5"), AT, "k-basis");
  return { total: new Decimal(n).plus("0.5"), at: AT, fee, note: null };
}

export async function quotedImpl(request: QuotedRequest, _ctx: QuotedCtx): Promise<QuotedResult> {
  return quoteOf(request.n);
}
