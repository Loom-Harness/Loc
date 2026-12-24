// The hand-written body of `Sales.ImportOrder`.  The same file runs in today's
// app and in the converted one.  Its request picks a well-behaved import or one
// of three mistakes a person makes.
import type { ImportOrderCtx, ImportOrderRequest, ImportOrderResult } from "./import-order-handler-contract";
import { Order } from "./order";

let kept: { save(order: Order): Promise<void> } | undefined;

export async function importOrderImpl(request: ImportOrderRequest, ctx: ImportOrderCtx): Promise<ImportOrderResult> {
  const { orders } = ctx.repositories;
  const order = Order.create({ code: request.code, owner: "import", closed: false });
  if (request.code.startsWith("forgot")) {
    // Mistake: the `await` is missing.
    void orders.save(order).catch(() => {});
  } else if (request.code.startsWith("kept")) {
    // Mistake: a repository of an earlier request, kept in a module variable.
    kept ??= orders;
    await kept.save(order);
  } else {
    await orders.save(order);
    ctx.emit({ type: "OrderPlaced", code: request.code });
  }
  if (request.reject) throw new Error("the import failed after its write");
  return order.id;
}
