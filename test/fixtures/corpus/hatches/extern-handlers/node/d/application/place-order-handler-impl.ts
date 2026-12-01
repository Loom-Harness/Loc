// Hand-written implementation the corpus ships for the node behavioural leg:
// the wrapper commits the body's writes, and a throw after a write keeps nothing.
import type * as Ids from "../domain/ids";
import type { OrderRepository } from "../db/repositories/order-repository";
import type * as Events from "../domain/events";
import { Order } from "../domain/order";

export interface PlaceOrderCtx {
  repositories: { orders: OrderRepository };
  emit(event: Events.DomainEvent): void;
}

export async function placeOrderImpl(request: { customerId: string }, ctx: PlaceOrderCtx): Promise<Ids.OrderId> {
  const order = Order.create({ customerId: request.customerId, status: "placed" });
  await ctx.repositories.orders.save(order);
  if (request.customerId === "boom") throw new Error("external service failed after the write");
  return order.id;
}
