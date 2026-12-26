// Hand-written body the corpus ships for the node behavioural leg: it saves an
// order through the wrapper's unit of work, and for `customerId: "boom"` throws
// after the write, so the fixture observes that the write rolled back.
import { newOrder } from "./order.gates";
import type { PlaceOrderCtx, PlaceOrderRequest, PlaceOrderResult } from "./place-order-handler-contract";

export async function placeOrderImpl(request: PlaceOrderRequest, ctx: PlaceOrderCtx): Promise<PlaceOrderResult> {
  const order = await newOrder(ctx.work, { customerId: request.customerId, status: "placed" });
  await ctx.repositories.orders.insert(order);
  if (request.customerId === "boom") throw new Error("the external service failed after the write");
  return order.id;
}
