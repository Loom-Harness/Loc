# Workflows

A `workflow` is a context-level orchestration: it reads aggregates, decides,
**sends commands** and (optionally) emits orchestration-level events.  It
changes aggregates only through the commands it sends: a `commandHandler`
loads or creates the one aggregate it changes and calls its operations, and
the workflow wires the handlers together.

```ddd
context Sales has handlers {

  enum OrderStatus { Draft, Confirmed, Shipped }

  aggregate Customer is optimisticallyConcurrent {
    name: string
    creditLimit: decimal
    derived display: string = name
    invariant creditLimit >= 0

    operation deductCredit(amount: decimal) {
      precondition amount > 0
      precondition creditLimit >= amount
      creditLimit := creditLimit - amount
    }

    operation addCredit(amount: decimal) {
      precondition amount > 0
      creditLimit := creditLimit + amount
    }
  }

  aggregate Order is optimisticallyConcurrent, has crud {
    customerId: Customer id
    status: OrderStatus
    placedAt: datetime
  }


  event OrderPlaced { order: Order id, at: datetime }

  // `has handlers` writes one command and handler per create and operation.
  // The block is one transaction: the order and the event's outbox row commit
  // together.
  workflow placeOrder {
    create(customerId: Customer id, placedAt: datetime) {
      let customer = Customer.get(customerId)
      let order: Order id = send CreateOrder {
        customerId: customerId, status: Draft, placedAt: placedAt
      }
      emit OrderPlaced { order: order, at: placedAt }
    }
  }

  // Transactional: one transaction held from the first read.
  workflow transferCredit transactional: default {
    create(src: Customer id, dst: Customer id, amount: decimal) {
      precondition amount > 0
      send DeductCredit { id: src, amount: amount }
      send AddCredit { id: dst, amount: amount }
    }
  }
}
```

### Changes go through commands — `loom.workflow-changes-aggregate`

A workflow body that creates, removes or changes an aggregate itself is refused:

```ddd
workflow Finish {
  create(id: Order id) {
    let o = Order.get(id)
    o.close()                          // ERROR: loom.workflow-changes-aggregate
  }
}
```

```
workflow 'Finish' create: 'o.close(…)' changes an aggregate in the workflow's own body.  A workflow
changes aggregates only through commands: move the change into a 'commandHandler' and 'send' its command.
```

Send the command whose handler makes the change — the one `has handlers` writes
for the operation, or one of your own:

```ddd
workflow Finish {
  create(id: Order id) { send CloseOrder { id: id } }
}
```

```ts
// node — <context>/<workflow>.workflow.ts
await work.join(async (work) => {
  await dispatchCloseOrder(work, { id: id });
});
```

The handler runs its own gates and preconditions for whoever sends: the
request's caller, or the system principal for a reaction.
`node scripts/codemod-workflow-commands.mjs <file.ddd>…` rewrites a model: it
sends the scaffolded command where the context has `handlers`, writes a command
and handler where it has none, and lists each body it leaves for a hand rewrite.

## Body vocabulary

| Form | Meaning |
| --- | --- |
| `precondition Expr` | Workflow-level guard.  Failure → 422 (`DomainException` / `DomainError`) — RS-15. |
| `requires Expr` | Authorization guard.  Same syntactic shape as `precondition`, but failure → 403 (`ForbiddenException` / `ForbiddenError`).  Use this for `currentUser`-based permission checks; use `precondition` for business-rule checks. |
| `send Record { field: expr, ... }` / `let x = send Record { … }` | Run the one handler that catches a `command` or `query` record, and bind its result.  The only way a body changes an aggregate ([reference](language-reference/13-workflows.md#send)). |
| `let x = Agg.get(idExpr)` | Load by id; throws `AggregateNotFound` (→ 404) if missing.  Result is non-nullable. |
| `let x = Agg.find(<Criterion>)` / `Agg.find(id)` / `Agg.findBy(<col>: v)` | An **optional** read: `x` is `T?` — the first match, or none.  Read it through a null test (`precondition x != null`, `x ?? y`) or narrow it with `if let`; a member read or an op-call on it before that is `loom.nullable-receiver`. |
| `let xs = Agg.all(<Retrieval>(args), page?)` / `let xs = Agg.all(<Criterion>, page?)` | Bind an aggregate **array**; consumable only by a `for` loop. |
| `for x in xs { ... }` | Iterate an aggregate array, binding each element to `x`; the body sends once per row it changes. |
| `if let x = Agg.find(<Criterion>) { ... } else { ... }` / `if let x = Agg.findBy(<col>: v, ...) { ... }` / `if let x = Agg.find(id) { ... }` / `if let x = y { ... }` | Look up a **single** aggregate by criterion (the shared `findAllBy<Criterion>` retrieval, capped at one row), by a declared `unique (…)` key (`findBy`), by id (`findById`) — or narrow an optional binding `y` already in scope (no second read).  `x` is bound (non-null) only in the then-branch; `else` runs on no match.  `else` is optional. |
| `if cond { ... } else if cond { ... } else { ... }` | Branch on a boolean.  Each branch is its own scope.  `else` is optional. |
| `notFound` / `notFound "detail"` | End the body with the standard ProblemDetails 404 — the same response a `get` miss produces.  Workflow / handler bodies only (`loom.not-found-placement`), last in its block (`loom.not-found-unreachable`).  The canonical home is the `else` of an `if let`; see below. |
| `fail <Error> { … }` / `fail v` | Answer a declared error of the `create`'s `T or E` result (or the handler's) and roll the whole body back; it ends the body wherever it stands ([reference](language-reference/06-behavior-and-statements.md#fail--the-declared-error)). |
| `let x = expr` | Plain expression binding. |
| `emit EventName { field: expr, ... }` | Workflow-level event.  Event must be declared in the same context.  A durable one writes its outbox rows in the workflow's commit; the rest drain through `IDomainEventDispatcher` after it. |

Every `Agg.…` form above reads an aggregate of the workflow's **own
context** — see below.

### A `when`-gated operation in a `for` loop is gated per row

An operation's `when` state gate runs inside the generated domain method on
every backend (D-WHEN-GATE-DOMAIN), so a workflow — or a timer's reaction —
sending its command for a loop element is refused exactly as an HTTP caller
would be.  There is no per-element isolation: the refusal throws out of the
loop, the elements after it are never visited, and the run fails and rolls back
the iterations before it.  So the retrieval being iterated
must select only rows the gate admits — make its criterion imply the `when`
predicate:
<!-- tracked: #6018 — a corpus workflow looping over a `when`-gated operation fails the run at the first refused row and leaves later rows unvisited, on every backend -->

```ddd
aggregate Ticket {
  status: Status
  dueAt: datetime
  operation flagBreached() when status == Open { status := Breached }
}
// Overdue, AND still Open — so every row satisfies flagBreached's gate.
criterion DueOpen(asOf: datetime) of Ticket = dueAt < asOf and status == Open
retrieval Due(asOf: datetime) of Ticket { where DueOpen(asOf) }

// in the workflow / timer body
let due = Ticket.all(Due(now()))
for t in due { send FlagBreachedTicket { id: t.id } }
```

A criterion that selects only `dueAt < asOf` would also pick up tickets
already `Breached`, and the first of them would abort the sweep.

### Repositories are context-local — `loom.workflow-cross-context-repository`

A workflow orchestrates the aggregates of ONE bounded context.  Reading an
aggregate declared in another context is an error
(`loom.workflow-cross-context-repository`), even when both contexts ride the
same deployable and share one transaction:

A fragment, deliberately REJECTED — `Technician` is declared in `context
Directory`, while the workflow is in `context Dispatch`:

```ddd
workflow scheduleWorkOrder transactional: default {
  create(workOrderId: WorkOrder id, assignTo: Technician id) {
    let tech = Technician.get(assignTo)   // ERROR — `Technician` is Directory's
    let wo   = WorkOrder.get(workOrderId) // fine — Dispatch's own
    send AssignWorkOrder { id: wo.id }
  }
}
```

Lowering resolves a `let` read against the enclosing context's aggregates
alone, so a foreign name never becomes a load at all;
`loom.workflow-cross-context-repository` refuses it before a backend renders a receiver it never defines.

Reach the other context at its **public surface** instead — the same two
sanctioned crossings [`domain-services.md`](domain-services.md#cross-context-data-in-ddd-terms-a-decision-not-a-todo)
names: call `Directory`'s api through a `resource { kind: api }` binding, or
consume `Directory`'s published events.  To use event-fed data **inside a
workflow**, fold the events into a local **replica aggregate** and read that
by its own name — a workflow loads only its own context's aggregates:

```ddd
aggregate TechReplica has crud { immutable tech: Technician id  unique (tech)  skills: string[] }
criterion ForTech(t: Technician id) of TechReplica = tech == t

workflow replicateTechs {
  tech: Technician id                       // the correlation field
  create(e: TechnicianRegistered) by e.tech {
    send CreateTechReplica { tech: e.tech, skills: e.skills }
  }
}
workflow assign {
  create(workOrderId: WorkOrder id, assignTo: Technician id) {
    if let t = TechReplica.find(ForTech(assignTo)) { … } else { precondition unknownTechnician: false }
  }
}
```

A `projection` folded over the same events is **not** readable from a
workflow — it is a read model with no repository, served through its GET
endpoint and pages.  `let s = Seen.byKey(k)` in a workflow body is refused with
`loom.workflow-unknown-name`.  If the two aggregates genuinely change together in
one transaction, they belong in the same context.

### `if let` — single-result criterion lookup

`Agg.find(<Criterion>)` is the single-result sibling of `Agg.all`: it
returns an optional aggregate.  A workflow body has no standalone way to bind
or branch on a nullable, so the lookup and the branch are one construct —
`if let`:

```ddd
workflow ReserveSeat {
  create(c: ReserveSeat) {
    if let seat = Seat.find(AvailableSeat) {
      send ReserveSeat { id: seat.id, holder: c.holder }   // `seat` is non-null here
    } else {
      emit NoSeatAvailable { event: c.event }
    }
  }
}
```

Both `find` and `all` over one criterion share a single internal
`findAllBy<Criterion>` retrieval (no public endpoint is exposed).  The else-branch may send the command that creates a
fallback.  In a command handler the branches change the row themselves, and it
is saved at the end of its branch.

The source may also be a **natural-key read** — `if let o =
Order.findBy(code: c.code) { … }` over an aggregate declaring `unique (code)`
([chapter 10](language-reference/10-repositories-and-queries.md#natural-key-reads--getby--findby)).
The generated code calls the repository's `findByCode` method (derived from the
call; no retrieval is synthesised) and branches on presence, exactly as above;
the same form works in a `commandHandler` / `queryHandler` body, and a trailing
`ignoring …` widens the read.  `if let o = Order.find(c.oid) { … }` reads
by id.  Any other source (`get`, `getBy`, a binding that is not optional)
is `loom.iflet-bad-source`.  A row the body must have reads with
`let o = Order.getBy(code: c.code)` — a miss answers the standard 404.

A criterion read has no uniqueness guarantee, so there is no must-exist
`get(<Criterion>)`.  A body that needs the row spells the miss: `notFound`
ends the body with the standard 404 — the error the backend's by-id read
raises, so the response (status, `title`, `type`, `instance`) is byte-for-byte
the one a `get` miss produces.  `notFound "detail"` sets the `detail`; a
bare `notFound` in an `if let` else names the lookup's aggregate
(`Ticket not found`).

```ddd
command EscalateOpen { customer: string }
commandHandler EscalateOpen(cmd: EscalateOpen) {
  if let t = Ticket.find(OpenFor(cmd.customer)) { t.escalate() } else { notFound "no open ticket" }
}
```

```ts
// node (Hono)
const t = (await tickets.findOpenFor(customer, { limit: 1 }))[0] ?? null;
if (t !== null) {
  t.escalate();
  await tickets.save(t);
} else {
  throw new AggregateNotFoundError("no open ticket");
}
```

```elixir
# elixir (Phoenix) — the branch evaluates to the tagged miss; the hit runs
# `escalate` on the struct and saves it once at the branch's end
if t != nil do
  with {:ok, t} <- Support.apply_escalate_ticket(t, %{}),
       {:ok, _} <- Support.save_ticket(t) do
    {:ok, t}
  else
    err -> err
  end
else
  {:error, {:not_found, "no open ticket"}}
end
```

.NET and Java throw `AggregateNotFoundException("no open ticket")`, Python
raises `AggregateNotFoundError("no open ticket")`.  `notFound` is refused
outside a workflow / handler body: an operation is called *by* a handler, and
refuses with `precondition` / `requires` or a declared `error` variant.

```ddd
command BumpByCode { code: string  n: int }
commandHandler BumpByCode(cmd: BumpByCode) {
  if let hit = Order.findBy(code: cmd.code) { hit.bump(cmd.n) }
}
```

```ts
// node (Hono) — the handler body
const hit = await orders.findByCode(code);
if (hit !== null) {
  hit.bump(n);
  await orders.save(hit);
}
```

```python
# python (FastAPI) — the handler body
hit = await orders.find_by_code(code)
if hit is not None:
    hit.bump(n)
    await orders.save(hit)
```

Own-state assignment (`field := value`) — writing one of the workflow's own
declared state fields — is allowed inside a `create` / `on` body; it
mutates the persisted saga-instance row (`attempts := 1`).  The compound forms
`+=` / `-=` are accepted on a *scalar* own-state field and mean exactly
`field := field + (rhs)` / `field := field - (rhs)` — the right side is one
operand, so `attempts -= 3 - 1` subtracts 2.  On a collection own-state field
(`X id[]`) they are rejected, and so is any cross-aggregate write
(`order.status := …`): those belong to aggregate operation bodies.  An *event-sourced*
workflow can't use `:=` at all — its state is derived only by folding emitted
events through `apply` clauses (`loom.workflow-eventsourced-assign`).  A command
handler can't call a `private` operation
(`loom.workflow-private-operation`) and can call an `extern` one
([`extern.md`](extern.md)).  Both kinds of body read a must-exist row with
`get(id)` (`find(id)` answers `T?`).

## `function` — private pure helper

A workflow is a state-bearing entity like an aggregate, so it carries the same
private-helper member: a `function`.  It factors a shared, side-effect-free
expression out of the `create` / `on` bodies that use it:

```ddd
workflow FulfillOrder {
  orderId: Order id

  // Private pure helper — never a route, callable from any body below.
  function slaDays(priority: int): int = priority > 5 ? 1 : 5

  create(orderId: Order id, priority: int) {
    send ScheduleShipment { id: orderId, days: slaDays(priority) }   // ← call
  }
}
```

A workflow body is not a class, so — unlike an aggregate `function` (a `private`
method on the entity class) — each backend emits a workflow function as a
**module/file-scoped helper, namespaced by its workflow** (all of a context's
workflows share one generated file), and a call to it renders as that scoped,
per-backend-cased name.  The Hono/TS backend:

```ts
// generated api/http/workflows.ts
function fulfillOrderSlaDays(priority: number): number { return priority > 5 ? 1 : 5; }
// … inside the create handler:
await dispatchScheduleShipment(work, { id: orderId, days: fulfillOrderSlaDays(priority) });
```

and the Python/FastAPI backend:

```py
# generated api/app/host/workflow_routes.py
def fulfill_order_sla_days(priority: int) -> int:
    return 1 if priority > 5 else 5
# … inside the create handler:
await handle_schedule_shipment(session, ScheduleShipment(id=order_id, days=fulfill_order_sla_days(priority)))
```

Both body forms an aggregate `function` supports are allowed, identically — the
expression form (`= <expr>`) and the **pure block form** (`{ let … precondition …
return … }`, domain-services.md rev. 4):

```ddd
function slaDays(priority: int): int {
  let expedited = priority > 5
  precondition priority >= 0
  return expedited ? 1 : 5
}
```

Two constraints keep the helper a well-formed module/static function:

- **Pure** — like any `function`, a workflow function may not mutate, `emit`, or
  call an operation / repository / domain service / extern (a block body is
  gated by `loom.function-block-impure`).  It may call a sibling workflow
  `function`.
- **Pure over its parameters** — it may not read the workflow's own state
  (`this` / a state field): the helper is emitted at module/static scope, where
  there is no `this`.  A body that does is rejected —
  `loom.workflow-function-uses-state`.  Pass the value in as a parameter.

## Returning a result — `create(…): T`

A workflow `POST` answers **204** by default.  A command-triggered `create`
can instead answer its caller — the `commandHandler … : T` shape: declare a
result type after the parameter list and end the body in `return <expr>`.
The route then answers **200** with that value as its JSON body, and the
published OpenAPI response carries its schema.

```ddd
workflow openAccount {
  create(owner: Customer id, number: string): Account id {
    let account: Account id = send CreateAccount { owner: owner, number: number, balance: 0 }
    return account
  }
}

workflow transfer transactional: default {
  create(fromAccount: Account id, toAccount: Account id, amount: int): int {
    send WithdrawAccount { id: fromAccount, amount: amount }
    send DepositAccount { id: toAccount, amount: amount }
    let source = Account.get(fromAccount)
    return source.balance          // read inside the tx, answered after commit
  }
}
```

```
POST /api/workflows/open_account  {"owner": "…", "number": "A-1"}   → 200 "0192f1c4-…"
POST /api/workflows/transfer      {"fromAccount": "…", "toAccount": "…", "amount": 30} → 200 70
```

Generated (node):

```ts
// host/workflows.ts — the route parses, calls and answers
responses: { 200: { description: "OK", content: { "application/json": { schema: z.number().int().openapi({ format: "int32" }) } } }, … },
async (c) => {
  …
  const result = await startTransfer(requestWork(c), { fromAccount: …, toAccount: …, amount: body.amount });
  return answer(c, result, 200);
}

// <context>/transfer.workflow.ts — the body
export async function startTransfer(work: Work<StoreCaller>, record: { … }) {
  …
  let workflowResult!: number;
  await work.join(async (work) => {
    const accounts = new AccountRepository(work);
    await dispatchWithdrawAccount(work, { id: fromAccount, amount: amount });
    await dispatchDepositAccount(work, { id: toAccount, amount: amount });
    const source = await accounts.getById(fromAccount);
    workflowResult = source.balance;
  });
  return workflowResult;
}
```

The other four: .NET's command becomes `ICommand<T>` and the controller
answers `Ok(result.Value)` for an id (`[ProducesResponseType(typeof(Guid), 200)]`);
java's service method returns the wire value (`account.value()`) and the
controller method returns it (`public UUID openAccount(…)`); python's route
is `status_code=200` with a `-> str` / `-> Int32` annotation; elixir closes
the `with` chain on `{:ok, account}` and the controller answers it through
`respond_result/2`.  An id always crosses as its raw value — the same JSON
token the aggregate's own `id` field carries — so it feeds straight into
`GET /api/accounts/{id}`.  Full per-backend output:
[`language-reference/13-workflows.md`](language-reference/13-workflows.md#returning-a-result).

Rules (all compile-time errors):

| Rule | Code |
| --- | --- |
| Result type is an `X id`, `string`, `int`, `long` or `bool`, the workflow itself (`return this`), or an expected failure `T or E` | `loom.workflow-return-type-unsupported` |
| `return this` needs a correlated workflow (an id-shaped state field) | `loom.workflow-return-this-uncorrelated` |
| The returned value is assignable to `T` | `loom.workflow-return-type-mismatch` |
| `: T` needs a terminal `return`; a `return` needs `: T` | `loom.workflow-return-missing` / `loom.workflow-return-untyped` |
| `return` is the last top-level statement — or the last statement of every branch of a final `if let … else` or `match` | `loom.workflow-return-not-last` |
| Only a command-triggered create, not `create(e: E) by …` | `loom.workflow-return-no-caller` |
| Not on an `persistedAs: eventLog` workflow (its create may only `emit`) | `loom.workflow-return-event-sourced` |

### `return this` — the instance state

A correlated workflow's create may answer the workflow itself: the 200 body
is the instance state in the `<Wf>InstanceResponse` shape
`GET /api/workflows/<wf>/instances/{id}` serves, read after the body's saves.
Where the context declares its own `response <Wf>Instance` record, that shape is
the state the record names
([record forms](language-reference/09-payloads-and-unions.md#record-forms--the-five-intents)).

```ddd
workflow Hold {
  holdOf: Account id
  amount: int
  create(account: Account id, amt: int): Hold {
    holdOf := account
    amount := amt
    return this
  }
}
```

```ts
// node — the 200 is the saga row in the instance shape
workflowResult = state;
return holdInstanceWire({ ...workflowResult, holdOf: Ids.AccountId(workflowResult.holdOf) });
```

### Expected failures — `create(…): T or E`

The result may be a union with an `error` variant: the success arms answer
200 tagged (payloads, aggregates as `<Agg>Response`, the workflow itself,
ids, scalars), an error arm answers its `httpStatus` as problem+json, and an
error answer rolls the WHOLE command back — every save, the saga row, the
error arm's own writes, every event.  The body answers from a tail `return`
or from the `return` / `fail` ending each arm of its terminal `match`; a
`fail` anywhere else stops the body there:

```ddd
workflow Pay transactional: default {
  create(account: Account id, amt: int): Receipt or PaymentDeclined {
    let r = send WithdrawAccount { id: account, amt: amt }
    match r {
      int left => { return Receipt { left: left } }
      Insufficient e => { fail PaymentDeclined { available: amt - e.needed } }
    }
  }
}
```

```ts
// node — one transaction; the error leaves it by throwing the rollback marker
if (workflowResult.type === "PaymentDeclined") throw rollback;
…
if (workflowResult.type === "PaymentDeclined") {
  return c.json({ ...workflowResult, type: "/errors/payment-declined", title: "Payment Declined", status: 409, … }, 409, { "content-type": "application/problem+json" });
}
for (const ev of workflowEvents) await events.dispatch(ev);
return c.json(workflowResult as unknown as z.infer<typeof ReceiptOrPaymentDeclinedSuccess>, 200);
```

`commandHandler` / `queryHandler` take the same `T or E` result.  Per-backend
output (the .NET `IUnitOfWork` rollback, Java's `setRollbackOnly`, Python's
4xx session rollback; Elixir refuses it, `loom.elixir-entry-result-unsupported`):
[`language-reference/13-workflows.md`](language-reference/13-workflows.md#expected-failures).
A value-object / money / datetime result is not answered yet — return it
inside a payload.

## Save + event drain semantics

The rules on saving are about a **command handler's** body, the one place that
changes an aggregate; a workflow gets them through the handlers it sends to.

- **Fresh aggregates** (`Agg.create`) are saved at the end of the body — except
  one a later loop or branch writes rows against, which is saved just before
  that loop, `if`, `if let` or `match` (`D-PARENT-FIRST`), so a child row
  carrying its id finds the parent already stored; it is not written again at
  the end unless an operation changes it afterwards.
- **Loaded aggregates** (`Order.get` etc.) are saved only if at
  least one operation was invoked on them inside the body.
- **A row read twice is one copy.** On node, `Order.get(id)`, a `find`, a list
  and an `if let` that answer the same row in one body answer the same copy, in a
  `with currentTenant` block too: what each variable changes adds up, and is stored
  by one save. A query still asks the database, so a
  filter does not see a change that is not saved yet. A row somebody else changed
  between two reads is a new copy; saving the first then answers 409
  ([Concurrent saves](language-reference/03-domain-modeling.md#concurrent-saves)).

  ```ddd
  commandHandler Twice(cmd: Twice) {
    let first = Order.get(cmd.order)
    let second = Order.get(cmd.order)
    first.addPoint()
    second.addPoint()    // two points
  }
  ```

  ```ts
  const first = await orders.getById(cmd.order);
  const second = await orders.getById(cmd.order);   // the same object
  const changedFirst = await addPointOrder(work, first);
  const changedSecond = await addPointOrder(work, second);
  await orders.save(changedFirst);
  await orders.save(changedSecond);                 // nothing left to save
  ```
- **A row the body changed and then removes** is saved just before the removal
  (or before the `if`, `match` or loop that holds it): the change raises its
  events and leaves its history, and then the row goes. This holds on the live
  backend; a frozen one saves such a row at the end of the body.
- **There is no save statement.**  An explicit `Order.save(x)` (or
  `insert` / `update` / `add` / `commit`) in a workflow or handler body
  is an error, `loom.workflow-explicit-save`: the exit save above is the
  one way a body persists.  `Order.remove(x)` is the
  one repository write a body states, and the removed aggregate is not
  saved again on the way out.
- **State needs a key.**  A command `create` that assigns workflow state
  on a workflow with no id-shaped state field is an error,
  `loom.workflow-uncorrelated-state-write`: without a correlation key no
  instance row is kept, so no later step could read the write.  Reading
  that state (`precondition total == 0`) is an error for the same reason,
  `loom.workflow-uncorrelated-state-read`: there is no instance to read.
- **A mutation needs a save.**  Every aggregate a body mutates must be one
  the exit save (or a loop's / branch's save) writes.  A mutating call
  written as a statement or bound with `let` to the call itself —
  `let r = a.withdraw(x)` — is saved; one nested inside a larger
  expression is not, and is an error, `loom.workflow-mutation-unsaved`.
  The same code refuses a mutation of a local that is neither created nor
  loaded from a repository.
- **A result that can be an error is matched before anything is saved.**
  When the bound call's result has an `error` variant, the change is
  tentative (an operation that answers its error leaves no trace,
  D-FAILURE-MODEL): the body must `match` the result, the mutated
  aggregate is saved — and its events published — at the end of each arm
  that is not an error, and an error arm drops the change.  On .NET and
  Java the error arm detaches the loaded entity through the repository's
  `Discard` / `discard`, since EF Core and JPA would otherwise flush it;
  node and python write only on a save.  Refused as
  `loom.workflow-mutation-result-unmatched`: a result no `match` reads, an
  `else` arm covering both a success and an error variant, and any other
  change to the same aggregate in that body.  See
  [the language reference](language-reference/13-workflows.md#matching-a-mutating-calls-result)
  for the generated shapes.

  ```ddd
  commandHandler Pay(cmd: Pay) {
    let a = Account.get(cmd.id)
    let r = a.withdraw(cmd.amt)      // int or Insufficient
    match r {
      int left => { }
      Insufficient e => { notFound }
    }
  }
  ```

  ```csharp
  // .NET — Application/Accounts/Commands/PayHandler.cs
  var r = a.Withdraw(command.Amt);
  switch (r)
  {
      case intOrInsufficient_int __leftCarrier:
      {
          var left = __leftCarrier.Value;
          await _accounts.SaveAsync(a, cancellationToken);
          break;
      }
      case intOrInsufficient_Insufficient e:
      {
          _accounts.Discard(a);
          throw new AggregateNotFoundException("Resource not found");
      }
  }
  ```
- **Two spellings, one create.**  `Agg.create(a, b)` (positional) and
  `Agg.create(x: a, y: b)` (named) are the same factory call, created and
  saved alike; the record form `Agg.create({ x: a })` is retired
  (`loom.create-record-form`, D-CREATE-CALL-STYLE).  Positions
  bind to an author-declared `create(…)` signature only, in its
  parameter order; trailing parameters may be left out when they are
  optional or defaulted.  With no declared signature (none, the one
  `has crud` synthesizes, an event-sourced create) name each
  argument.  Positions with no signature, more positions than
  parameters, positional and named arguments mixed, a name that is not
  an input, or a name given twice is `loom.create-args`.
- **Aggregate-level events** (raised inside an operation via `emit`)
  drain through the aggregate's repository save.  The save writes into
  the open transaction, so its events are held back (node: by the
  transaction's `work`, which every repository is opened on; .NET: by
  an ambient `DomainEventDeferral` scope the handler opens before
  `BeginTransactionAsync`) and go out only *after* commit.  On rollback
  the buffer is discarded, so a consumer never sees an event for a
  write that was undone.  Durable capture is unaffected: a durable
  event's outbox row is still recorded *inside* the transaction and
  commits or rolls back with it.
- **Workflow-level events** (raised via `emit` directly inside the
  workflow body) accumulate in a local list.  A durable one (a
  `retention: log | work` channel carries it) writes its outbox rows
  inside the workflow's transaction; the rest dispatch *after* commit
  (after the buffered aggregate events).  On rollback / mid-workflow
  exception, workflow events are discarded.

> **Backend status (banking-eval B-04).** The post-commit guarantee
> above holds on **node** and **.NET**.  **python** and **elixir**
> still dispatch aggregate events *inside* the open transaction:
> their in-process reactors run on the same session / process and so
> join that transaction (their database writes roll back with it),
> but a non-database effect a reactor or broadcast performs —
> Phoenix PubSub / LiveView, realtime push, mail — escapes before
> commit.  **java** does not publish workflow-raised events at all
> (neither aggregate-level nor workflow-level).

## Transactional vs non-transactional

Every workflow block is one transaction, and no keyword asks for it.  Its state
row, the commands it sends into its own
database and the outbox rows of its durable `emit`s commit together or not at
all.  A failure anywhere in
the body keeps nothing of the body's own, and a client may simply retry.

<!-- gate: `test/fixtures/corpus/workflow-end-commit.ddd`, `test/fixtures/corpus/workflow-end-commit-state-row.ddd` -->

A body's `send`s into the workflow's own database join that transaction, so a
failure anywhere in the block keeps none of them.  A `send` into another
`kind: state` database of the same deployable is not part of it: it runs now,
commits there on its own, and returns its result.  It carries a generated
effect key and the handler's result is stored under it in the target database,
so a re-run of the block returns the stored result instead of running the
command twice; the `loom.effect-in-transaction` hint marks the line.  The write
stays committed when the block later fails for good, and a client retry
without `Idempotency-Key` is a new request.  The key belongs to the caller and
the workflow: another caller's request, or another workflow that reacts to the
same event, sends on its own.  A stored result is kept as long as what it
answers: 24 hours for a request, `OUTBOX_RETENTION_DAYS` (default 7, never less
than 24 hours) for an event.  A dead letter retried after that window sends
again.  A `transactional` workflow refuses
a send that cannot join its transaction (`loom.workflow-step-cross-storage`).
Queued work is an `emit` plus a reaction.  Undoing a committed send is an
explicit reaction (see Sequences and compensation).

The forms differ in when the transaction opens:

| Form | Transaction | Reads see |
| --- | --- | --- |
| plain `workflow W { … }` with state | one, held from loading the instance, at the connection's default level; every send joins it | what the sent handlers wrote |
| plain `workflow W { … }` without state that sends a command | none while the body reads; it opens at the first statement that sends one, and the rest of the body runs in it | what the sent handlers wrote |
| plain `workflow W { … }` without state that sends none | none while the body runs; at its end one short transaction writes the outbox rows, and commits | committed rows |
| `workflow W transactional: <level> { … }` | one, held from the first read, at the declared level; every send joins it | what the sent handlers wrote |

On node the row that holds no transaction while it reads joins the request's one
([One transaction per request](#one-transaction-per-request)), unless the body calls
another service: then the table holds as it stands.

Either way the operations' events are buffered while the transaction is open
and dispatched once it has committed, and the workflow's own non-durable `emit`s
go last; a rollback discards them.

```ddd
workflow Settle {
  create(target: Account id, n: int): int or Refused {
    if n == 0 { fail Refused { reason: "nothing to settle" } }   // nothing is open yet
    let after: int = send Credit { acct: target, n: n }          // the transaction opens here
    if after > 100 { fail Refused { reason: "over the limit" } } // the credit is undone
    return after
  }
}
```

```ts
// node — <context>/<workflow>.workflow.ts.  The error is caught here, so the block gets a
// savepoint in the request's transaction (`work.transaction`) instead of joining it (`work.join`).
if (n === 0) {
  workflowResult = { type: "Refused", ...(({ reason: "nothing to settle" }) as Record<string, unknown>) };
  throw rollback;
}
await work.transaction(async (work) => {
  const after = await dispatchCredit(work, { acct: target, n: n });
  if (after > 100) {
    workflowResult = { type: "Refused", ...(({ reason: "over the limit" }) as Record<string, unknown>) };
    throw rollback;
  }
  workflowResult = { type: "int", value: after };
});
```

<!-- gate: `test/fixtures/corpus/workflow-block-transaction.ddd` -->

A workflow with state loads its instance, computes from it and writes it back, so
the blocks of one instance take turns: the second of two requests, or a request
and a reaction, waits until the first has committed and then sees its result.
The turn is taken on the instance's name (workflow, tenant and key), so it
holds for a start, which has no row or event yet, and for an event-sourced
workflow too.  Other instances are not affected.

An outside call in such a block (a port, an `api` resource, a mailer) is made while
its transaction is open, and costs what the call takes:

- the block holds one pooled database connection until the call has answered.  On
  node a pool has 10 connections, so ten such blocks waiting at once leave none, and
  every other request that reads the database waits for one of them.  A port call
  is cut off after 10 seconds;
- the next block of the same instance waits the call out, on a connection of its
  own, before it starts.

Measured on node and Postgres with a call that takes 9.5 seconds: the second of two
requests for one instance answers after 19.0 seconds; with ten instances in flight
all ten connections are held, and a plain read waited 8.5 seconds for one.  Without
the turn both requests answered after 9.5 seconds, and one of their two payments was
lost: each had computed its new state from the row it read before the call.

`loom.effect-in-transaction` marks the call; it is a hint, and the model is legal.
Where the call can be slow, make it in a workflow without state, which holds no
transaction while it runs, and let the workflow with state continue from the
result.  A command handler is no way out: it is one transaction itself.

```ddd
event Charged { order: Order id, amount: int }
workflow TakePayment {
  create(orderId: Order id, amount: int) {
    PaymentGateway.charge(token: "t", amount: amount)   // no transaction is open here
    emit Charged { order: orderId, amount: amount }
  }
}
workflow Pay {
  orderId: Order id
  paid: int
  create(e: Charged) by e.order { paid := paid + e.amount }
}
```

The request then answers before `Pay` has run, and a crash between the call and the
`emit` loses the result.  A client that sent an `Idempotency-Key` and retries with
it makes the call under the same effect key, so a provider that honours the key
answers the first charge again.

A plain body without state holds no transaction while it reads.  `transactional` holds it from
the first read, for a body whose reads must hold until its writes commit
(check-then-act across rows), and takes the isolation level that needs:
`transactional: serializable`.  Each `on(...)` handler is always its own
transaction, so a `transactional` workflow may have `on` handlers; they run at
its level too.

A command handler is one transaction as well, and states its level with
`isolationLevel: <level>`; without it the data source's `isolationLevel:` applies:

```ddd
commandHandler Reserve(cmd: Reserve): int isolationLevel: serializable { … }
```

```ts
// node — ledger/dispatch.ts
const result = await work.join(async (work) => { … }, "serializable");
```

A transaction Postgres refuses, because it could not be serialized or because of a
deadlock, answers 409 `problem.concurrent-write` on node, and is not repeated
([Two requests that change the same rows](language-reference/13-workflows.md#two-requests-that-change-the-same-rows)).

A sent handler runs in the block's open transaction, whose level is already
fixed.  A handler that names another one is refused there
(`loom.workflow-send-isolation`): declare the workflow
`transactional: serializable`.  One that has its level from the data source runs at
the block's, and the compiler warns: that level holds where the handler commits alone.

A binding is a copy: it does not follow a later send.  Read the row again to see
what a sent command did to it; the read runs in the same transaction:

```ddd
workflow TouchThenCheck {
  create(o: Order id) {
    send TouchOrder { id: o }          // qty + 1
    let touched = Order.get(o)
    precondition touched.qty < 10                // the touched row; a refusal undoes the touch
  }
}
```

```ts
// node — <context>/<workflow>.workflow.ts
await work.join(async (work) => {
  const orders = new OrderRepository(work);
  await dispatchTouchOrder(work, { id: o });
  const touched = await orders.getById(o);
  if (!(touched.qty < 10)) throw new DomainError(…);
});
```

A row a sent command removed reads as absent in the same way.

<!-- gate: `test/fixtures/corpus/workflow-reads-own-writes.ddd`, `test/fixtures/corpus/workflow-reads-after-delete.ddd` -->

### One transaction per request

On node each HTTP request is one database transaction (`D-REQUEST-TX`):

```ddd
query OpenOrders { }
queryHandler OpenOrders(q: OpenOrders): int { … }          // one snapshot for all its reads
commandHandler CloseOrder(cmd: CloseOrder) { … }           // joins the request's transaction
```

```ts
// node — host/app.ts
app.use("*", oneTransaction(requestWork, holdWork));

// ordering/dispatch.ts
await work.join(async (work) => { … });                    // no savepoint of its own
```

- It opens with the first store call and commits before the answer goes out.  A request
  that reaches no store opens none, and a commit that fails is the answer.
- A `GET` runs at `REPEATABLE READ, READ ONLY`: a list and its total come from one snapshot,
  and the database refuses a write.  A read that is recorded (`is readAudited`,
  `observe onRead`) stores its record in a second transaction, before the answer.
- Any other request runs at the level its route's body names, else at the connection's
  default.
- A query handler, and a workflow start that holds no transaction, that calls another
  service (a port, an `api` resource, a mailer, a stored file) has none around it.  Each of
  its store calls is a transaction of its own, so no connection waits for the service, and
  two of its reads may see different states.
- A body whose failure is caught gets a savepoint.  Hand-written code may catch what a
  generated function throws, so each body it calls (a save, an operation, a sent command)
  has one too.  A read of one statement has none: when the database refuses it, nothing of the
  request is stored, and it may refuse but not answer that it is done, also when the code
  catches the error.
- The count of `rateLimited`, the sign-in and the tenant gate have ended before it opens.
- An app that keeps state in several databases has one transaction per body instead: none
  spans two databases.

<!-- gate: `test/kit/node-request-transaction.test.ts`, `test/system/node-transaction-census.test.ts` -->

An `UPDATE` or a `DELETE` of an aggregate's root names the tenant its row was loaded in
beside its id and [the version it expects](language-reference/03-domain-modeling.md#concurrent-saves).
For `aggregate Job is tenantOwned { code: string  closed: bool = false }`:

```ts
// node — desk/job.repository.ts
const expected = loadedVersion(job);
const updated = await tx.update(schema.jobs).set(stampUpdateJob({ ...jobToRow(job), rowVersion: expected + 1 }, stampedBy(this.#work.caller)))
  .where(and(eq(schema.jobs.id, job.id), eq(schema.jobs.tenant, loadedTenant(job)), eq(schema.jobs.rowVersion, expected)))
  .returning({ id: schema.jobs.id });
// … no row matched
throw new LostRow("Job", job.id as string);
```

Where another request has saved the row, deleted it or moved it to another tenant since,
nothing is stored and the answer is 409: `problem.version-conflict` where the aggregate
`is optimisticallyConcurrent`, `problem.concurrent-write` on any other.  A row of such an
aggregate that belongs to no tenant and is gone can only have been deleted: its save
answers 404, and its delete has nothing left to do.

<!-- gate: `test/kit/node-refused-commit.test.ts`, `test/kit/node-row.test.ts` -->

### Sequences and compensation

A workflow is state plus entry blocks, and every block is one transaction:
`create(cmd: X) { … }` answers the start from the request, and
`on(e: E) by key { … }` / `on(cmd: C) by key { … }` run as durable listeners,
one transaction each, serialized per instance.  A block may update state,
`send` and `emit`.  There are no steps, no `undo` and no runs: the start
answers `create`'s result (200, or 201 where the api says so), with no `202`
and no `Location`, and a client follows progress by reading the instance's
state fields.

A process of several stages is a chain of reactions.  Each block emits the
event the next block reacts to; work in another deployable is an `emit` the
other side reacts to; an outside API call sits inside a reaction, which is
retried with backoff and then dead-lettered; and waiting for a webhook or an
approval is an `on(e) by key` reaction that updates state.  Undoing earlier
work after a later failure is an explicit reaction to the failure event, so
nothing is undone automatically:

```ddd
workflow Pay {
  acct: Account id
  other: Account id
  create(cmd: StartPay) {
    acct := cmd.acct
    other := cmd.other
    send Credit { acct: cmd.acct, n: 1 }
    emit PayCredited { acct: cmd.acct }
  }
  on(e: PayCredited) by e.acct { send Credit { acct: other, n: 100 } }
  on(e: PayFailed) by e.acct { send Debit { acct: acct, n: 1 } }
}
```

Steps belong to a later language version; the grammar refuses `step`,
`undo` and `final` and points at this pattern.

### Command handlers

A `commandHandler` runs in **one transaction** on every backend, whatever its
body holds: a failure part-way through — a loop that saved a row and then
refused a later one, a row outside the write scope, an `error` answer — leaves
none of its writes, and the events its saves raised go out only after the
commit (`D-HANDLER-TX`).  A query handler writes nothing and needs none.
<!-- gate: `test/fixtures/corpus/handler-loop-boundary.ddd`, `test/system/workflow-plan-census.test.ts` -->

### Resource calls inside a transaction

A resource call is legal wherever a transaction is open — a command handler, a
`transactional` workflow's `create`, a reaction (`on` handler or
event-triggered `create`) — and runs inside it, in statement order.  A read
(`get`, `list`, an api `get`, a `GET` on another service) is safe there: the
body needs its answer.  An effect (an email, an enqueue, a stored object, a
`post` or any non-`GET` call to another service) does not roll back with the
database, so the compiler names it with the advisory
**`loom.effect-in-transaction`** (under `Suggestions:`; it never fails a
build).  It names the effect of a workflow that opens its transaction only where it
writes as well: the call runs before the commit all the same.  An effect that must happen exactly when a command's change commits
belongs in a reactor on an event the command emits; a reaction's own effect
repeats if its event is redelivered, so make it safe to repeat.  A query
handler that makes an effect call is refused with the error
**`loom.effect-in-query`**: a query is a read, and every read would repeat the
effect
([`resources.md`](resources.md#resource-calls-inside-a-transaction)).

### Isolation levels

`transactional:` takes a SQL-92 isolation level, or `default`:

```ddd
workflow TransferCredit transactional: serializable { … }
```

| DSL token | Postgres meaning | When to reach for it |
| --- | --- | --- |
| `default` | the state resource's `isolationLevel:`, else the connection default (Postgres = `read committed`) | Default; fine for most use cases. |
| `readCommitted` | Postgres's own default, but explicit. | Document the choice in source. |
| `repeatableRead` | Snapshot taken at first read; subsequent reads see the same snapshot. | Avoid non-repeatable reads when the workflow loads the same row twice. |
| `serializable` | True serializable; commits may fail with `40001` and need retry. | Multi-aggregate balance / invariant updates where read-write skew would corrupt state. |
| `readUncommitted` | Postgres treats as `read committed` (no dirty reads); SQL Server allows dirty reads. | Rare; usually a foot-gun. |

The level is the level of **every** transaction the workflow opens: its
command `create`s, its reactions (`on(e: …)` reactors and event-started
`create`s).  Without a level of its own, a
`transactional` workflow takes its state dataSource's `isolationLevel:`; a
workflow without `transactional` pins none, and its reactions run at the
connection default.  The plan's `bodyIsolation` states the level of each body, so no backend
decides it.

Generators emit explicit settings only when the keyword is
supplied:

- **.NET**: `await _db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable, ct)` (etc.).
- **Hono**: `await work.join(async (work) => { ... }, "serializable")` (etc.), whichever ORM the deployable uses.
- **Python**: `await session.connection(execution_options={"isolation_level": "SERIALIZABLE"})` (etc.).
- **Java**: `@Transactional(isolation = Isolation.SERIALIZABLE)` (etc.).

## Stateless reactions

A workflow that declares no state field keeps no instance, so its `on(e: Event)` handlers run directly: one body run per event, each in its own transaction, with no `by`, no starter, no state table, no instance routes and no command route. `by`, a header `requires`, `persistedAs: eventLog` and `apply` on such a workflow are refused, each naming the state field that would make it stateful. Events carry no key here, so two events run concurrently; make the body safe to repeat. Full description and generated output: [`language-reference/13-workflows.md`](language-reference/13-workflows.md#stateless-reactions).

```ddd
workflow ShipOnPlacement {
  on(e: OrderPlaced) { send CreateShipment { orderRef: e.ref, status: "Pending" } }
}
```

## Reactor failures

An event-triggered `create(e: Event) by …` starter or `on(e: Event)` reactor
runs **after the command whose event it reacts to has committed**. Its failure
never changes that command's answer. The command keeps its 2xx and its write,
the failed reaction leaves **no effects** of its own, and the backend logs one
`reactor_failed` line (`handler`, `event_type`, `event_id`, `error`):

```ddd
aggregate Ticket is optimisticallyConcurrent, has crud {
  email: string
  status: string
  operation resolve() {
    precondition status == "Open"
    status := "Resolved"
    emit TicketResolved { ticket: id, email: email }
  }
}
workflow AskForRating {
  ticket: Ticket id
  create(e: TicketResolved) by e.ticket {
    precondition e.email != "boom@example.test"
    send CreateSurvey { ticket: e.ticket, email: e.email }
  }
}
```

```text
POST /api/tickets/{id}/resolve      → 204   (status = Resolved, committed)
{"level":"error","event":"reactor_failed","handler":"askForRatingStartTicketResolved",
 "event_type":"TicketResolved","event_id":"d68c…","error":"Business rule violated"}
GET  /api/workflows/ask_for_rating/instances/{id} → 404   (no saga row, no Survey)
```

Every reaction runs in **one transaction** on every backend, however its event
arrived: a loop that saved rows before a later row failed rolls them back with
the rest of the reaction, and the events its saves raised are dispatched only
once it has committed.  A durably delivered event is claimed in the consumer
inbox inside that same transaction.  The plan's `reactionBoundary` states it
once (`D-REACTION-TX`).
<!-- gate: `test/fixtures/corpus/reactor-loop-rollback.ddd`, `test/system/workflow-plan-census.test.ts` -->

How each backend gets there:

| backend | when the reaction runs | isolation |
|---|---|---|
| node | after the repository's transaction commits | `createInProcessDispatcher(db, { isolateReactorFailures: true })` on the request path; each handler is caught on its own and runs in its own transaction |
| .NET | after `SaveChangesAsync` | `InProcessDomainEventDispatcher` catches by default and detaches the EF changes the failed reaction staged; each handler runs through `IUnitOfWork.RunInTransactionAsync` (the scope's open transaction, else its own) |
| elixir | after the op's `Repo.update` | the request path calls `<Ctx>.Dispatcher.AfterCommit` (rescue + catch); each handler runs in `Repo.transaction`, so its saga row rolls back with it |
| java | `@TransactionalEventListener(AFTER_COMMIT)` | `<Ctx>EventListener.AfterCommitListener` runs each handler in its own `REQUIRES_NEW` transaction |
| python | after the request transaction commits (`PostCommitDispatcher` queues it on the request's post-commit list) | the deferred work runs in a fresh transaction on the same session; each reaction runs in a SAVEPOINT (`session.begin_nested()`) |

**No inline retry.** A reaction's side effects, such as an email already sent,
are not idempotent, so the request path does not re-run it. On node every
in-process reaction is delivered through the outbox, whether or not a channel
carries its event. On the other backends, when a reaction must happen
eventually, carry its event on a **durable** channel
(`retention: work | log`, [channels.md](channels.md)). The event is then
recorded in `__outbox` in the command's own transaction, and the relay
delivers it at-least-once: it retries a failing reactor (on node [for
about half an hour](channels.md#retries-on-node), and one its own rule refuses not
at all), then logs `event_dead_lettered` and keeps the row. On node the stored and
logged error of a failed query names the constraint or the kind of failure and no value of the row
<!-- gate: `test/fixtures/corpus/dead-letter-error.ddd` -->. The relay, broker
consumers, and the node timer scheduler deliberately use the **raising**
dispatcher, because their retry and redelivery depend on the throw. On .NET
the timer resolves the request-path dispatcher, so a failing tick reaction is
logged rather than retried.


## Generated code

### .NET (ASP.NET Core + Mediator)

```
Application/Workflows/
  PlaceOrderRequest.cs        — wire-shape DTO (X id → Guid, datetime → string)
  PlaceOrderCommand.cs        — domain-typed Mediator command
  PlaceOrderHandler.cs        — handler that orchestrates the body
Api/
  SalesWorkflowsController.cs — POST /workflows/place_order
```

The handler injects each `IXRepository` it reads through, the mediator its
commands are sent on, plus `IDomainEventDispatcher` (when the workflow uses
`emit`) and `IUnitOfWork` (the block's transaction).  All DI is
handled by the existing `AddScoped` registrations + Mediator's
source generator.

### Hono (TypeScript + Drizzle)

```
<context>/<workflow>.workflow.ts — the workflow's bodies: its start, its reactors, its functions
host/workflows.ts             — POST /workflows/<snake_workflow> per workflow, the event dispatcher
host/app.ts                   — mounts the workflows router under /workflows
```

A plain workflow's start reads on the request's `work` and opens
`work.join(async (work) => {...})` at the first command it sends; each send
is a call of the target context's `dispatch<Record>(work, {...})`, and the state
row and the durable outbox rows are written in the same transaction.  The other
events go out after the commit.  A `transactional` workflow holds one transaction
around the whole body.

### Phoenix LiveView (Elixir / Ecto)

```
lib/<app>/<ctx>/
  workflows/place_order.ex      — context module: run/2 wrapping Repo.transaction
lib/<app>_web/<api>/
  workflows_controller.ex       — POST /api/workflows/place_order per command workflow of the api's contexts
```

`run/2` threads `current_user` as its second arg, weaves the body into
a `with`-chain over the context's reads and its command bus, wraps it in `Repo.transaction/1` when
`transactional`, and broadcasts workflow-level events via
`Phoenix.PubSub`.  An **event-triggered-only** workflow emits no `run/2`
or controller — see *Status* below.

### Python (FastAPI + SQLAlchemy)

The workflow handler constructs each repository from the request session,
runs the body, sends its commands on that session, and drains
workflow-level events.  `transactional` wraps the body in the session transaction, with
the `isolation_level` execution option set when a level is pinned.

### Java (Spring Boot + JPA)

The workflow handler injects each repository, service and command bus it
needs, runs the body, and drains workflow-level events.  A
`transactional` workflow is annotated `@Transactional` (with
`isolation = Isolation.<Level>` when a level is pinned).

## When to reach for a workflow

Reach for a workflow when:
- a use-case naturally touches more than one aggregate ("place an
  order" checks Customer, then creates Order and charges Account),
- you want HTTP-callable orchestration that's bigger than an
  operation but smaller than a saga,
- ACID across a few aggregates is genuinely the right semantic
  (`transactional`).

Stay with an aggregate `operation` when the work fits inside one
aggregate's invariants — that's simpler, faster, and doesn't need
a workflow file.

## Triggers and command parameters

A workflow's entry points are declared by its members (the workflow body
is members-only — `workflow X { create(...) { ... } }`):

| Member | Trigger |
| --- | --- |
| `create [name](params) [by <expr>] { ... }` | A starter.  The parameter shape discriminates the trigger (resolved at lowering): positional domain params synthesise an implicit command; a single payload param (`create(c: PlaceOrder)`) is an explicit command; a single event param with a `by` clause (`create(e: OrderPlaced) by e.order`) is event-triggered. |
| `on(e: Event) [by <expr>] { ... }` | An external-event reactor. |

A named command entry that is not a starter is a context-level
`commandHandler`, not a workflow member — see [below](#there-is-no-handle).

A `create` parameter may be typed by an **event** or a
**payload** (`command` / `query` / `response` / `error`) named directly:

```ddd
command SettleOrder { order: Order id, note: string }
event   PaymentReceived { order: Order id, amount: int }

workflow Fulfillment {
  invoiceId: Invoice id                          // correlation field

  create(c: SettleOrder)               { ... }   // explicit command-triggered
  create(paid: PaymentReceived) by paid.order { ... }   // event-triggered
}
```

The bound parameter is a flat transport record: `paid.amount` resolves
to the field's declared type and is type-checked like any other
expression (`paid.amount == "x"` is a type error).  These transport
types are in scope **only** in `create` parameter positions (and a
`commandHandler` / `queryHandler` contract) —
elsewhere a bare event/payload name stays unresolved.  See the
[language reference](language-reference/04-type-system.md#named-types).

### There is no `handle`

A workflow has no `handle name(params) { … }` member
([D-HANDLE-REMOVAL](decisions/D-HANDLE-REMOVAL.md)): such a member would carry
no correlation surface — nothing says *which* saga instance a call continues.
A named command entry
is a context-level `commandHandler`, which every backend routes:
<!-- gate: `test/fixtures/corpus/handler-aggregate-ops.ddd` -->

```ddd
workflow Settle {
  create(orderId: Order id) { … }
}
command Close { orderId: Order id }
commandHandler close(cmd: Close) {
  let o = Order.get(cmd.orderId)
  o.close()
}
```

A continuation
that a `commandHandler` cannot express — one that reads the workflow's own
state or helpers, belongs to an `persistedAs: eventLog` workflow, or needs a `requires`
gate (a `commandHandler` takes none; gate the aggregate operation it calls) —
is modelled as an aggregate `operation` (the aggregate owns the
state transition, and the operation gets a route on every backend), or as a
second workflow started by the event the first one emits.
<!-- gate: `test/fixtures/corpus/state-gate.ddd` -->

> **Principal.** A reactor / event starter has no request, so it runs as the
> **system principal** ([D-REACTOR-SYSTEM-PRINCIPAL](decisions/D-REACTOR-SYSTEM-PRINCIPAL.md)): `currentUser.isSystem` is true, every claim is
> empty, and the tenant is the triggering event's.  Gates on the handlers it
> sends to admit it only through `currentUser.isSystem` — `requires
> currentUser.isSystem || …`; a gate that no data lets it pass is warned
> (`loom.reactor-gate-unsatisfiable`).  See [`language-reference/17-auth.md` § Reactors](language-reference/17-auth.md#reactors--the-system-principal-currentuserissystem).

> **Status.** The parameter surface above parses, resolves, and
> type-checks today.  **In-process dispatch ships on the Hono, .NET,
> Phoenix, Python, and Java backends** (channels.md): when a `channel` in the deployable
> `carries:` the event, an emitted event is delivered to every
> `on(e: Event)` reactor and event-triggered `create(e: Event) by` starter
> that subscribes to it, and a handler's own `emit` re-enters the dispatcher
> so choreography chains run.  No `channelSource` ⇒ this in-process
> dispatcher is the default; a channel-less project keeps the no-op
> (byte-identical).
>
> - **Hono** routes each `emit` through the generated
>   `createInProcessDispatcher(db)`.  Correlation is **persisted**: a
>   `create` starter loads-or-allocates its workflow-state row (keyed by
>   the correlation field), and an `on` reactor routes to the existing row
>   or drops + logs `event_unrouted` when none exists.
> - **.NET** publishes each emitted domain event as a Mediator notification
>   (`IDomainEvent : INotification`), so every reactor / starter
>   `INotificationHandler<TEvent>` runs; Program.cs registers the
>   `InProcessDomainEventDispatcher` (Scoped) instead of the no-op.
>   Correlation is **persisted** the same way: each correlation-bearing
>   workflow gets an EF-mapped saga-state row (a `<Workflow>State` POCO +
>   `IEntityTypeConfiguration` keyed by the correlation field, table shared
>   with the canonical migration); a `create` starter loads-or-allocates the
>   row (seeding the key + typed defaults via the injected `AppDbContext`),
>   an `on` reactor routes to the existing row or drops + logs
>   `event_unrouted`, and `this.<stateField>` reads the loaded row.
> - **Phoenix** emits a per-context `<Ctx>.Dispatcher` that pattern-matches
>   each event struct to its handler module(s); each subscription becomes a
>   `<Wf>.Start<Event>` / `<Wf>.On<Event>` module with a `handle(event)`,
>   and a handler's own `emit` re-enters `<Ctx>.Dispatcher.dispatch/1`.
>   Correlation is **persisted** through a saga-state `Ecto.Schema` keyed by
>   the correlation field (over the table the canonical migration derives),
>   read/written through the app `Repo`: a `create` starter loads-or-allocates
>   the row, an `on` reactor routes to it or drops + logs `event_unrouted`.
>   An event-triggered-only workflow emits no `run/2` / HTTP command surface.
> - **Python** emits an in-process dispatcher (`dispatch-builder.ts`) that
>   routes each emitted event to its reactor / starter handlers; a handler's
>   own `emit` re-enters the dispatcher.  Correlation is **persisted** through
>   a saga-state row keyed by the correlation field: a `create` starter
>   loads-or-allocates the row, an `on` reactor routes to it or drops + logs
>   `event_unrouted`.
> - **Java** emits an in-process dispatcher (`dispatch.ts`) that routes each
>   emitted event to its reactor / starter handlers; a handler's own `emit`
>   re-enters the dispatcher.  Correlation is **persisted** through a
>   JPA-mapped saga-state row keyed by the correlation field: a `create`
>   starter loads-or-allocates the row, an `on` reactor routes to it or drops
>   + logs `event_unrouted`.
>
> Still deferred: external brokers (redis / kafka / nats via
> `channelSource`).  See
> [`channels.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/channels.md) and
> [`workflow-and-applier.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/workflow-and-applier.md).

Not sure whether a use-case is a `workflow`, a `commandHandler`, an aggregate `operation` or a `domainService`? See [Choosing a callable kind](language-reference/06-behavior-and-statements.md#choosing-a-callable-kind) — one table, with what each may mutate, call and emit.
