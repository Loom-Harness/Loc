// The hand scanner sends one "product id;count" line per product.  A sku would
// be friendlier, but the catalogue is another context and a hand-written body
// cannot ask it.
import type { ImportCountCtx, ImportCountRequest, ImportCountResult } from "./import-count-handler-contract";
import { AggregateNotFoundError } from "../kernel/errors";
import { ProductId } from "./ids";
import { countToStockItem, type LoadedStockItem } from "./stockItem.gates";

export async function importCountImpl(request: ImportCountRequest, ctx: ImportCountCtx): Promise<ImportCountResult> {
  const { stockItems } = ctx.repositories;
  const unknown: string[] = [];
  let changed = 0;
  for (const line of request.lines.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const [product, count] = line.split(";").map((p) => p.trim());
    const qty = Number(count);
    let item: LoadedStockItem;
    try {
      if (!product || !Number.isInteger(qty)) throw new AggregateNotFoundError(line);
      item = await stockItems.getByWarehouseAndProduct(request.warehouse, ProductId(product));
    } catch (e) {
      if (!(e instanceof AggregateNotFoundError)) throw e;
      unknown.push(line);
      continue;
    }
    await stockItems.save(await countToStockItem(ctx.work, item, qty));
    changed++;
  }
  return { changed, unknown };
}
