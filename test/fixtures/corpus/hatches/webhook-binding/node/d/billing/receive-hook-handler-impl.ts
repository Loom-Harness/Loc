// Hand-written body the corpus ships for the node behavioural leg: a
// Stripe-shaped webhook check.  The `Signatures` port answers whether the
// signature matches the exact request body; a forged one answers the declared
// `InvalidSignature` before anything is saved.
import { newDelivery } from "./delivery.gates";
import type { ReceiveHookCtx, ReceiveHookRequest, ReceiveHookResult } from "./receive-hook-handler-contract";

export async function receiveHookImpl(request: ReceiveHookRequest, ctx: ReceiveHookCtx): Promise<ReceiveHookResult> {
  if (!(await ctx.ports.Signatures.verify(request.payload, request.signature))) {
    return { type: "InvalidSignature" };
  }
  const delivery = await newDelivery(ctx.work, {
    signature: request.signature,
    size: request.payload.byteLength,
  });
  await ctx.repositories.deliveries.insert(delivery);
  return { type: "DeliveryId", value: delivery.id };
}
