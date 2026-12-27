// Hand-written body the corpus ships for the node behavioural leg: the record-
// dispatched twin of `reserve-handler-impl.ts` — it saves an order, then
// answers the declared `OutOfStock` error for `sku: "none"`.
import { newOrder } from "./order.gates";
import type { HoldCtx, HoldRequest, HoldResult } from "./hold-handler-contract";

export async function holdImpl(request: HoldRequest, ctx: HoldCtx): Promise<HoldResult> {
  const order = await newOrder(ctx.work, { customerId: `hold:${request.sku}`, status: "held" });
  await ctx.repositories.orders.insert(order);
  if (request.sku === "none") return { type: "OutOfStock", sku: request.sku };
  return { type: "OrderId", value: order.id };
}
