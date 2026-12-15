// Hand-written body of Catalog.RemoveOrderStockHandler — a port of
// OrderStatusChangedToPaidIntegrationEventHandler.Handle.
import { OrderStockItem } from "./value-objects";
import type { CatalogBrandRepository } from "./catalogBrand.repository";
import type { CatalogItemRepository } from "./catalogItem.repository";
import type { CatalogTypeRepository } from "./catalogType.repository";
import type { DeadLetterRepository } from "./deadLetter.repository";
import type * as Events from "./events";

export interface RemoveOrderStockHandlerCtx {
  repositories: { catalogItems: CatalogItemRepository; catalogBrands: CatalogBrandRepository; catalogTypes: CatalogTypeRepository; deadLetters: DeadLetterRepository };
  emit(event: Events.DomainEvent): void;
}

export async function removeOrderStockHandlerImpl(request: { items: OrderStockItem[] }, ctx: RemoveOrderStockHandlerCtx): Promise<void> {
  for (const line of request.items) {
    const item = await ctx.repositories.catalogItems.findById(line.productId);
    if (item === null) continue;
    item.removeStock(line.units);
    await ctx.repositories.catalogItems.save(item);
  }
}
