// Hand-written body the corpus ships for the node behavioural leg: it saves an
// order, then answers the declared `OutOfStock` error for `sku: "none"`, so the
// fixture observes that a declared error rolls the write back.
import { newOrder } from "./order.gates";
import type { ReserveCtx, ReserveRequest, ReserveResult } from "./reserve-handler-contract";

export async function reserveImpl(request: ReserveRequest, ctx: ReserveCtx): Promise<ReserveResult> {
  const order = await newOrder(ctx.work, { customerId: `reserve:${request.sku}`, status: "reserved" });
  await ctx.repositories.orders.insert(order);
  if (request.sku === "none") return { type: "OutOfStock", sku: request.sku };
  return { type: "OrderId", value: order.id };
}
