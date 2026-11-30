import type * as Ids from "../domain/ids";
import type { OrderRepository } from "../db/repositories/order-repository";
import type * as Events from "../domain/events";
import { Order } from "../domain/order";
export interface PlaceOrderHandlerCtx {
  repositories: { orders: OrderRepository };
  emit(event: Events.DomainEvent): void;
}
export async function placeOrderHandlerImpl(request: { code: string }, ctx: PlaceOrderHandlerCtx): Promise<Ids.OrderId> {
  const o = Order.create({ code: request.code });
  await ctx.repositories.orders.save(o);
  ctx.emit({ type: "OrderPlaced", order: o.id } as any);
  if (request.code === "BAD") throw new Error("upstream said no");
  return o.id;
}
