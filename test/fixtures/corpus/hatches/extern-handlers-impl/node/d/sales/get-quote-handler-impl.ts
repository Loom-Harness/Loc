// Hand-written body the corpus ships for the node behavioural leg.
import type { OrderRepository } from "./order.repository";

export interface GetQuoteCtx {
  repositories: { orders: OrderRepository };
}

export async function getQuoteImpl(request: { sku: string }, _ctx: GetQuoteCtx): Promise<string> {
  return `quote:${request.sku}`;
}
