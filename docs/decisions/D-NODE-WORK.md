# D-NODE-WORK — on node, a store is opened with one `work` value

**Status:** PINNED (node).

**Decision.** One value, `work`, holds what an entry works with: the database
handle, the caller and the events raised so far. A store, a repository among
them, is opened with it and with nothing else, and the gated functions take it
as their first argument ([D-GATED-WRITES](D-GATED-WRITES.md)).

- `work.transaction(async (work) => …)` hands its body a new `work` over the
  transaction. Durable events are written inside it; the others go out after the
  outermost commit, and never after a rollback.
- `work.as(caller)` is the same work for another caller. Only entry modules and
  the auth module make callers.
- `work.on(name)` is the same work on another database. A transaction never
  spans two databases.
- `work.apart(systemCaller)` writes outside the open transaction, for a platform
  row that must stay when the request is rolled back.
- A `work` ends with the function it was handed to. A store used after that, or
  a call that was not awaited, fails when it runs. This is the one guarantee
  that is not a type.
- A repository is opened where it is used and is not kept in a variable. A
  nested `work` hides the outer one by name.

There is no ambient caller on node: `requireCurrentUser()` does not exist, and
the request context carries ids, locale and the logger
([D-CTX-SHAPE](D-CTX-SHAPE.md)).

```ddd
commandHandler ShipIt(id: Order id, carrier: string) {
  let order = Order.get(id)
  order.ship(carrier)
}
```

```ts
// generated (node)
await work.transaction(async (work) => {
  const order = await openOrders(work).getById(id);
  await openOrders(work).save(await shipOrder(work, order, carrier));
});
```

**Why.** The handle, the caller and the events change together: a transaction or
a `with` block changes them for its body. Passed as one value, the wrong pair
cannot be written, and a read and the write after it run for the same caller.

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

**Enforced by:** `test/kit/node-work.test.ts`
