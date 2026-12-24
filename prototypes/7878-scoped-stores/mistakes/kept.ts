// The option NOT taken: a type that refuses to keep a store past its request.
// A store carries the request it belongs to as a type parameter only the
// hand-written handler sees as unknown, so nothing outside can name it.
interface Orders<in out Request> {
  save(order: string): Promise<void>;
  readonly belongsTo?: (request: Request) => Request;
}
interface Ctx<Request> {
  repositories: { orders: Orders<Request> };
}

let kept: Orders<unknown> | undefined;
export async function handler<Request>(ctx: Ctx<Request>): Promise<void> {
  // Refused: the store of this request in a module variable.
  // @ts-expect-error
  kept = ctx.repositories.orders;
  await kept?.save("x");

  // Not refused: the two ways that write after the transaction.
  void ctx.repositories.orders.save("forgotten await");
  setTimeout(() => void ctx.repositories.orders.save("later"), 1000);

  // The price: a helper without the parameter does not take the store.
  // @ts-expect-error
  await plainHelper(ctx.repositories.orders);
  await genericHelper(ctx.repositories.orders);
}
async function plainHelper(orders: Orders<unknown>): Promise<void> {
  await orders.save("x");
}
async function genericHelper<Request>(orders: Orders<Request>): Promise<void> {
  await orders.save("x");
}
