// Hand-written body the corpus ships for the node behavioural leg: it returns domain
// values, and the generated route serializes them.
import Decimal from "decimal.js";
import type { PayingRowCtx, PayingRowRequest, PayingRowResult } from "./paying-row-handler-contract";

export async function payingRowImpl(request: PayingRowRequest, _ctx: PayingRowCtx): Promise<PayingRowResult> {
  return { account: request.account, paid: new Decimal("2.5") };
}
