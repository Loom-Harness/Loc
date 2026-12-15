// Hand-written body of Catalog.CheckOrderStockHandler — a port of
// OrderStatusChangedToAwaitingValidationIntegrationEventHandler.Handle.
import type * as Ids from "./ids";
import { ConfirmedOrderStockItem, OrderStockItem } from "./value-objects";
import type { CatalogBrandRepository } from "./catalogBrand.repository";
import type { CatalogItemRepository } from "./catalogItem.repository";
import type { CatalogTypeRepository } from "./catalogType.repository";
import type { DeadLetterRepository } from "./deadLetter.repository";
import type * as Events from "./events";

export interface CheckOrderStockHandlerCtx {
  repositories: { catalogItems: CatalogItemRepository; catalogBrands: CatalogBrandRepository; catalogTypes: CatalogTypeRepository; deadLetters: DeadLetterRepository };
  emit(event: Events.DomainEvent): void;
}

export async function checkOrderStockHandlerImpl(request: { orderId: Ids.OrderId; items: OrderStockItem[] }, ctx: CheckOrderStockHandlerCtx): Promise<void> {
  const confirmed: ConfirmedOrderStockItem[] = [];
  for (const line of request.items) {
    const item = await ctx.repositories.catalogItems.findById(line.productId);
    if (item !== null) confirmed.push(new ConfirmedOrderStockItem(item.id, item.availableStock >= line.units));
  }
  if (confirmed.some((c) => !c.hasStock)) {
    ctx.emit({ type: "OrderStockRejected", orderId: request.orderId, items: confirmed });
  } else {
    ctx.emit({ type: "OrderStockConfirmed", orderId: request.orderId });
  }
}
