// Hand-written body the corpus ships for the node behavioural leg: the record-
// dispatched twin of `reserve-handler-impl.ts` — it saves an order, then
// answers the declared `OutOfStock` error for `sku: "none"`.
import type * as Ids from "../domain/ids";
import type { OrderRepository } from "../db/repositories/order-repository";
import type * as Events from "../domain/events";
import { Order } from "../domain/order";

export interface HoldCtx {
  repositories: { orders: OrderRepository };
  emit(event: Events.DomainEvent): void;
}

export async function holdImpl(
  request: { sku: string },
  ctx: HoldCtx,
): Promise<{ type: "OrderId"; value: Ids.OrderId } | { type: "OutOfStock"; sku: string }> {
  const order = Order.create({ customerId: `hold:${request.sku}`, status: "held" });
  await ctx.repositories.orders.save(order);
  if (request.sku === "none") return { type: "OutOfStock", sku: request.sku };
  return { type: "OrderId", value: order.id };
}
