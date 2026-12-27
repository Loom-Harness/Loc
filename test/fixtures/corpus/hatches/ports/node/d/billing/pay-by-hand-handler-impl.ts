// Hand-written body the corpus ships for the node behavioural leg: it charges
// through `ctx.ports`, then reads back the key the provider saw.  The charge is
// keyed under `ctx.idempotencyKey`, so the key starts with it; when it does
// not, the body answers a ref that says so and the fixture's check fails.
import type { PayByHandCtx, PayByHandRequest, PayByHandResult } from "./pay-by-hand-handler-contract";

export async function payByHandImpl(request: PayByHandRequest, ctx: PayByHandCtx): Promise<PayByHandResult> {
  const charged = await ctx.ports.PaymentGateway.charge(request.token, 900);
  if (charged.type !== "ChargeRef") return charged;
  const key = await ctx.ports.PaymentGateway.lastKey();
  const keyed = key.startsWith(`${ctx.idempotencyKey}:PaymentGateway.charge:`);
  return { type: "ChargeRef", ref: keyed ? charged.ref : `unkeyed ${key}` };
}
