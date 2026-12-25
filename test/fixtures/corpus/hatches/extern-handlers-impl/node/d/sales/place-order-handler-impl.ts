// Hand-written body the corpus ships for the node behavioural leg: it saves an
// order through the wrapper's unit of work, and for `customerId: "boom"` throws
// after the write, so the fixture observes that the write rolled back.  "hasty" and
// "late" are the same mistake twice: the save is not awaited, and the body throws, or
// answers as if it were stored.
import type * as Ids from "./ids";
import type { OrderRepository } from "./order.repository";
import type * as Events from "./events";
import { Order } from "./order";

export interface PlaceOrderCtx {
  repositories: { orders: OrderRepository };
  emit(event: Events.DomainEvent): void;
}

export async function placeOrderImpl(request: { customerId: string }, ctx: PlaceOrderCtx): Promise<Ids.OrderId> {
  const order = Order.create({ customerId: request.customerId, status: "placed" });
  if (request.customerId === "hasty" || request.customerId === "late") {
    void ctx.repositories.orders.save(order).catch(() => {});
    if (request.customerId === "hasty") throw new Error("the external service failed");
    return order.id;
  }
  await ctx.repositories.orders.save(order);
  if (request.customerId === "boom") throw new Error("the external service failed after the write");
  return order.id;
}
