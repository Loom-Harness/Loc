// Hand-written (extern) handler on the app as generated today: it compiles, and
// nothing asks who the caller is.
import type { User } from "../platform/auth/user-types";
import type * as Events from "./events";
import type * as Ids from "./ids";
import type { OrderRepository } from "./order.repository";

export interface ShipByHandCtx {
  repositories: { orders: OrderRepository };
  emit(event: Events.DomainEvent): void;
  currentUser?: User;
}

export async function shipByHandImpl(
  request: { order: Ids.OrderId; carrier: string },
  { repositories: { orders } }: ShipByHandCtx,
): Promise<Ids.OrderId> {
  const order = await orders.getById(request.order);
  order.ship(request.carrier);
  await orders.save(order);
  return order.id;
}
