// Hand-written (extern) handler, spelling (a).
import type { SignedIn } from "../platform/gate";
import type * as Events from "./events";
import type * as Ids from "./ids";
import { mayShipOrder } from "./order.gates";
import type { OrderRepository } from "./order.repository";

export interface ShipByHandCtx {
  repositories: { orders: OrderRepository };
  emit(event: Events.DomainEvent): void;
  caller: SignedIn;
}

export async function shipByHandImpl(
  request: { order: Ids.OrderId; carrier: string },
  { repositories: { orders }, caller }: ShipByHandCtx,
): Promise<Ids.OrderId> {
  const order = await orders.getById(request.order);
  const allowed = mayShipOrder(caller, order);
  order.ship(allowed, request.carrier);
  await orders.save(order);
  return order.id;
}
