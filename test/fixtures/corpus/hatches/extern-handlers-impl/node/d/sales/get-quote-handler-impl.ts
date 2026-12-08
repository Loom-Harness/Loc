// Hand-written body the corpus ships for the node behavioural leg.
import type { OrderRepository } from "./order.repository";
import type * as Events from "./events";

export interface GetQuoteCtx {
  repositories: { orders: OrderRepository };
  emit(event: Events.DomainEvent): void;
}

export async function getQuoteImpl(request: { sku: string }, _ctx: GetQuoteCtx): Promise<string> {
  return `quote:${request.sku}`;
}
