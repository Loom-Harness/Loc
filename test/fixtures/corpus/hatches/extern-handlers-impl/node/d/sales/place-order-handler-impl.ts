// Hand-written body the corpus ships for the node behavioural leg: it saves an
// order through the wrapper's unit of work, and for `customerId: "boom"` throws
// after the write, so the fixture observes that the write rolled back.  "hasty" and
// "late" are the same mistake twice: the save is not awaited, and the body throws, or
// answers as if it were stored.  "keep" leaves its `ctx`, a row it made and
// one it stored in `kept`, which the "kept …" requests use later.
import { type LoadedOrder, type NewOrder, newOrder, shipOrder } from "./order.gates";
import type { PlaceOrderCtx, PlaceOrderRequest, PlaceOrderResult } from "./place-order-handler-contract";

const kept: { ctx?: PlaceOrderCtx; row?: NewOrder; stored?: LoadedOrder } = {};

export async function placeOrderImpl(request: PlaceOrderRequest, ctx: PlaceOrderCtx): Promise<PlaceOrderResult> {
  const order = await newOrder(ctx.work, { customerId: request.customerId, status: "placed" });
  if (request.customerId === "hasty" || request.customerId === "late") {
    void ctx.repositories.orders.insert(order);
    if (request.customerId === "hasty") throw new Error("the external service failed");
    return order.id;
  }
  if (request.customerId === "keep") {
    kept.ctx = ctx;
    kept.row = await newOrder(ctx.work, { customerId: "kept", status: "placed" });
  }
  if (request.customerId === "kept stored row") await shipOrder(ctx.work, kept.stored!, "ups");
  if (request.customerId === "kept ctx") {
    const { work, repositories } = kept.ctx!;
    await repositories.orders.insert(await newOrder(work, { customerId: "kept", status: "placed" }));
  }
  const stored = await ctx.repositories.orders.insert(request.customerId === "kept row" ? kept.row! : order);
  if (request.customerId === "keep") kept.stored = stored;
  if (request.customerId === "boom") throw new Error("the external service failed after the write");
  return order.id;
}
