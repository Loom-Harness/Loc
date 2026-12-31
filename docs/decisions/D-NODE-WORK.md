# D-NODE-WORK — on node, a store is opened with one `work` value

**Reference:** none — how the generated node code passes its database handle and caller; a model says nothing different

**Status:** PINNED (node).

**Decision.** One value, `work` (`platform/work.ts`), holds what an entry works
with: the database, the caller and the events raised so far. A repository or
other store of a caller's rows is opened with it and with nothing else, and the
gated functions take it as their first argument
([D-GATED-WRITES](D-GATED-WRITES.md)).

- Only an entry makes a `work` (`withWork`): the request, a delivery, a timer.
  Everything below it is handed one.
- `work.join` and `work.transaction` hand their body a new `work` over the open
  transaction ([D-REQUEST-TX](D-REQUEST-TX.md)). Durable events are written
  inside it; the others go out after the outermost commit, and never after a
  rollback.
- `work.as(caller)` is the same work for another caller. Only the entry modules
  and the auth module make callers.
- `work.on(name)` is the same work on another database. A transaction never
  spans two databases.
- `work.apart(systemCaller, body)` writes a platform row that must stay when the
  request is rolled back. Inside a transaction it runs once the outermost one has
  settled; a process that dies in between loses the row.
- A read scope that compares with the user requires `by: work.caller`, so a
  query that names nobody does not compile.
- A `work` ends with the function it was handed to. A store used after that fails
  with `a store was used after the work it was opened for ended`, and a call left
  running with `a store call was not awaited, so its transaction was rolled back`.
  This is the one guarantee that is not a type.

There is no ambient caller on node: the request context carries ids, locale and
the logger ([D-CTX-SHAPE](D-CTX-SHAPE.md)). The one read ahead of a request's
`work` is whether its tenant is closed, which decides whether there is a caller.

```ddd
command ShipIt { order: Order id, carrier: string }
commandHandler ShipIt(cmd: ShipIt) {
  let order = Order.get(cmd.order)
  order.ship(cmd.carrier)
}
```

```ts
// generated (node)
await work.join(async (work) => {
  const orders: HandedOrderRepository = new OrderRepository(work);
  const order = await orders.getById(cmd.order);
  const changedOrder = await shipOrder(work, order, { carrier: cmd.carrier });
  await orders.save(changedOrder);
});
```

**Why.** The handle, the caller and the events change together: a transaction or
a `with` block changes them for its body. Passed as one value, the wrong pair
cannot be written, and a read and the write after it run for the same caller. A
nested `work` hides the outer one by name.

**Rejected.**

- *Separate arguments* (`openOrders(tx, caller, events)`). `tx` with the outer
  event dispatcher, or `db` inside a transaction, compiles.
- *A scope argument on every store method.* More places to pass it, and nothing
  ties one call to the next.
- *An ambient caller.* A timer has none, and nothing checks that the reader and
  the writer are the same caller.
- *A type that forbids keeping a store.* It misses a forgotten `await` and a
  callback that runs later, and every hand-written helper that takes a
  repository would need a type parameter.

**Enforced by:** `test/kit/node-work.test.ts`, `test/generator/typescript/restricted-imports.test.ts`
