# D-GATED-WRITES — on node, a row changes only through a generated function that checks the gate

**Reference:** [ch 17 § `requires`](../language-reference/17-auth.md#requires--the-authorization-gate-http-403), [ch 11 § `observe`](../language-reference/11-capabilities-filters-stamps.md#observe--a-post-write-observer)

**Status:** PINNED (owner ruling, 2026-12-23).

**Decision.** A row a store loaded is read-only: it has no operations, and its
fields and lists cannot be assigned or pushed to. Each aggregate has one gates
module, `<context>/<aggregate>.gates.ts`, whose functions are the only way to
change a row:

| act | call | what the store takes |
|---|---|---|
| operation | `await orders.save(await shipOrder(work, order, "DHL"))` | `Changed<…>` |
| create | `await orders.insert(await newOrder(work, { code }))` | `New<…>` |
| remove | `await orders.remove(await destroyOrder(work, order))` | `Removed<…>` |

- Every operation gets a function, gated or not.
- Every act is awaited, because a gate may ask the database. `save` refuses a
  row an act is still running on.
- `insert` only inserts and `save` only updates. A `save` that finds its row gone, because
  another request removed it, answers 404 (409 for a row with a version) and brings
  nothing back.
- The gates module also records at run time what each row has passed (`kit/node/platform/gate.ts`),
  and `insert`, `save` and `remove` refuse a row without that record. An alias, an `any` or
  an array of a wider type compiles, and gets nothing stored.
- The record belongs to one entry: a request, a reaction or a run of a timer. A row an
  earlier entry loaded or made is refused by the acts and the stores of a later one.
- A body holds one copy of a row (RS-41): a second read answers the copy of the first,
  with the changes made on it. Each copy would be saved whole, so with two the later save
  would undo the earlier one. A row somebody else changed in between is a new copy. A row
  two callers of one body change (`with currentTenant`) is stored by the first save, in
  that caller's name. What an observer, an audit entry or the check on a new file key compares the row with
  is read apart (`openAside`): a plain read would answer the changed copy itself.
- A row that belongs to a tenant is changed and stored by a caller of that tenant only
  (`src/ir/plan/tenant-writes.ts`). A caller with no tenant is held to none. Where a write
  share, a `crossTenant` rung or the registry admits rows of other tenants, the row has to
  be loaded in the tenant that changes it.
- An act asks the write row rules (`allow write …`, `deny write`) itself, for its own
  caller, however the body read the row: a find, a list and an `ignoring` read answer
  rows the caller may not write. A row the rules refuse answers 404, as the generated
  route does.
- A row whose operation failed partway is not stored any more, since some of its fields may
  be assigned already: load it again. One whose operation answered an `error` is put back
  as it was before the operation (D-FAILURE-MODEL). A refusal by the gate leaves the row as it was.
- The repository class itself takes and answers these types, so nothing gets a row
  another way by naming the class. The class instance stays inside the store and the gates
  module.
- The generic update is gated by its own `requires`, judged on the merged
  values. A caller who sends a field they cannot read is refused
  ([masked fields](../auth.md#masked-fields-and-the-generated-update)).
- A gate may also run early, through its own function: `mayShipOrder(work, { carrier })`
  holds the gates that read no row, so that 403 comes before 404 or 409, and
  `mayShipOrderRow(work, order)` those that read it. Each judges the gates whose
  arguments it is given. The act checks all of them again, so a gate checked early
  allows nothing by itself.
- `onAllowed` runs between the gates and the act: the `If-Match` check of an
  entry, so 403 comes before 409. It exists only where a gate runs.
- A statement between a load and its act (`precondition x.addr != null`) stays in the
  body, where it proves the act's arguments. The `may…` functions then run next to the
  load, so 403 still comes before that statement's 422.
- A body never spells an act's gate itself: a copy could drift from the one that
  protects the row.
- A row an observer appends, and the record of an override, are created as the system
  principal, caused by the caller of the write (`systemFor`). Only the create is
  the system's: the row is inserted on the `work` of the save it follows, so its
  stamps name that save's user.
- The tenant of an `AuditEntry` is not part of its create input, so no body can name
  one. Its repository sets it (`insertAll`).
- A generated context test acts through the same functions, judged for the user it
  names with `as { … }`. A test is no way around a gate.
- "Operation invoked" is logged and counted inside the function, after the
  gates: a refused act was not invoked.
- A body holds its repository as `Handed<Aggregate>Repository`
  (`<context>/repository-ports.ts`): the reads answer read-only rows, `insert`,
  `save` and `remove` take only what the table above names, and there is no delete
  by id. A domain service is handed the reads alone.
- A list read off a row is copied where a body passes it on (`[...order.tags]`), so
  whoever takes it cannot change the row through it.
- A generated body casts no row, and imports neither an aggregate's class nor a
  caller maker.

```ddd
aggregate Order {
  code: string
  carrier: string?
  create(code: string) requires currentUser.role == agent { }
  operation ship(carrier: string) requires currentUser.role == agent && code != "hold" {
    this.carrier := carrier
  }
}
```

```ts
// generated (node) — orders/order.gates.ts
export type ReadOnlyOrder = ReadOnlyRow<Order, "ship">;
export type LoadedOrder = Loaded<ReadOnlyOrder>;

export function shipOrder<Row$ extends LoadedOrder | ChangedOrder | NewOrder>(work: HandedWork<Actor<User>>, order: Row$, carrier: string, onAllowed?: () => void | Promise<void>): Promise<Acted<Row$, NewOrder, ChangedOrder>> {
  return gatedAsync(order, "shipOrder", async () => {
    if (!(…)) throw new ForbiddenError("Forbidden: currentUser.role == \"agent\" && code != \"hold\"");
    await onAllowed?.();
    … // the log line and the counter
    writable(order).ship(carrier);
    return order as unknown as Acted<Row$, NewOrder, ChangedOrder>;
  });
}
```

**Why.** When the check stands in each caller, nothing makes a caller have it: a
hand-written handler, a workflow or a domain service that forgets it compiles
and changes the row.

**Rejected.**

- *A proof passed to the operation* (`order.ship(allowed, "DHL")`). The compiler
  accepts a proof made for another row, or used after the row changed. The
  domain class would import authorization types, and every model unit test
  would need a proof.
- *The gate inside `save`.* `save` cannot know which operations ran.

**Enforced by:** `test/generator/typescript/gates-builder.test.ts`, `test/fixtures/corpus/observe-gated.ddd`, `scripts/context-integration-e2e.sh`, `test/kit/node-row.test.ts`, `test/fixtures/corpus/row-read-twice.ddd`, `test/system/gate-undo-census.test.ts`
