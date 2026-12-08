// Hand-written body the corpus ships for the node behavioural leg: it saves an
// order, then answers the declared `OutOfStock` error for `sku: "none"`, so the
// fixture observes that a declared error rolls the write back.
import type * as Ids from "./ids";
import type { OrderRepository } from "./order.repository";
import type * as Events from "./events";
import { Order } from "./order";

export interface ReserveCtx {
  repositories: { orders: OrderRepository };
  emit(event: Events.DomainEvent): void;
}

export async function reserveImpl(
  request: { sku: string },
  ctx: ReserveCtx,
): Promise<{ type: "OrderId"; value: Ids.OrderId } | { type: "OutOfStock"; sku: string }> {
  const order = Order.create({ customerId: `reserve:${request.sku}`, status: "reserved" });
  await ctx.repositories.orders.save(order);
  if (request.sku === "none") return { type: "OutOfStock", sku: request.sku };
  return { type: "OrderId", value: order.id };
}
