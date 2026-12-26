// Hand-written body the corpus ships for the node legs.  It declares its own
// types, narrower than the model's (no `step`, no `ctx.emit`), as a body
// written against an earlier model does.
import type { HandedOrderRepository } from "./repository-ports";

export interface RecountCtx {
  repositories: { orders: HandedOrderRepository };
}

export async function recountImpl(request: { sku: string }, _ctx: RecountCtx): Promise<string> {
  return `recounted:${request.sku}`;
}
