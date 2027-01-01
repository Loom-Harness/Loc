# 13. Workflows

Context-level orchestration: a `workflow` loads or creates several aggregates, calls their operations, raises orchestration-level events, and (optionally) wraps the lot in one DB transaction. The aggregate stays the single mutation + invariant gate — a workflow only wires those gates together. The body is **members-only**: state fields (`Property`), `create` starters, `on(e: Event)` event reactors, `function` pure helpers, and (for `persistedAs: eventLog` workflows) `apply` folds. A `timerSource` fires an event on a wall-clock cadence into that same `on` / `create … by` surface. Reach for it when a use-case touches more than one aggregate, when you want a saga driven by inbound events, or when ACID across a few aggregates is genuinely the right semantic.

> **Grammar:** `Workflow`, `WorkflowCreateDecl`, `OnDecl`, `Apply`, `FunctionDecl`, `IsolationLevel`, `TimerSource` · **Validators:** `loom.workflow-*`, `loom.transactional-no-effect`, `loom.effect-in-transaction` (advisory), `loom.effect-in-query` (error), `loom.resource-op-outside-workflow`, `loom.workflow-correlation-required`, `loom.correlation-*`, `loom.workflow-gate-not-current-user`, `loom.timer-*` (`src/ir/validate/checks/workflow-checks.ts` + `timer-checks.ts`, `src/language/validators/timer.ts`) · **Docs:** [`../workflow.md`](../workflow.md), [`../resources.md`](../resources.md)

A workflow shares its context's namespace (a workflow named like an aggregate, value object, enum or event of the context is a `loom.workflow-name-collision`).  Its state table shares the context's schema too: the table name is derived from the declared name (`workflow slaSweep` → `sla_sweeps`), so a workflow whose derived table matches any other persisted table of the context — `aggregate SlaSweep`, an entity part, a materialized projection, a join or value-collection table — is refused as `loom.persisted-table-collision` (the migration would otherwise create the table twice). Bodies reuse the operation [statement vocabulary](06-behavior-and-statements.md) but the validator narrows it to the orchestration subset: factory-`let`, repo-`let`, op-call, `precondition` / `requires`, `emit`, plus `if` / `else` and the workflow-only `for` / `if let`. Mutation forms (`:=` / `+=` / `-=`) are rejected in a workflow body (they belong in an aggregate op) — except inside an `persistedAs: eventLog` workflow's `apply` fold.

> **Output sourcing.** Every tab below is excerpted from one generated tree: `generate system` over a `Sales` context with one deployable per backend (`node` / `dotnet` / `python` / `java` / `elixir`). Tabs are elided, never invented — where a block shows fewer than five backends the others emit the same shape and are left out for length, and a genuine gap is called out in prose.

## `workflow` & state

`workflow Name [persistedAs: eventLog] [transactional: <level> | default] [requires <gate>] { members }`; the two settings come in either order. State fields are plain `Property` members — they carry the workflow instance's own data. A single id-shaped state field is the **correlation field**: it keys saga instances and routes inbound events (see [`on`](#one-event--the-event-reactor)).

```ddd
workflow fulfillment {
  orderId: Order id              // correlation field — keys the saga instance

  create(placed: OrderPlaced) by placed.order { … }
  on(paid: PaymentReceived) by paid.order { … }
}
```

A workflow with no id-shaped state field keeps no instance row, so a command `create` that assigns its state (`workflow Tally { total: int  create(n: int) { total := n } }`) is `loom.workflow-uncorrelated-state-write`, and one that reads it (`precondition total == 0`) is `loom.workflow-uncorrelated-state-read` — declare a correlation field and pass it to the create, or drop the state. A workflow with event consumers but no id-shaped state field is `loom.workflow-correlation-required`; two id-shaped fields is `loom.correlation-field-ambiguous`. An `persistedAs: eventLog` workflow needs exactly one even with no event consumers (only a command `create`), because the correlation field is its event stream's key — both codes apply to it the same way. The correlation field surfaces a read model — each backend emits `GET /api/workflows/<wf>/instances` + `/{id}` returning the instance state (`FulfillmentInstanceResponse { orderId, attempts }`), which clients read to inspect in-flight instances.

Under a tenancy an instance is keyed by (tenant, correlation key), so the same key in two tenants is two instances. An instance carries the operating tenant of the request that started it, or the tenant of the starting event; an event with no tenant starts an instance with none.

### A state field must have a first value

A new instance has no input to take its state from, so the model says each field's first value, as it does for [a server-owned field](03-domain-modeling.md#a-server-owned-field-must-have-a-value) of an aggregate:

| Write | A new instance holds |
|---|---|
| a default: `attempts: int = 0` | the default |
| the body of the `create`: `phase := Packing` | the assigned value |
| an optional type: `closedAt: datetime?` | `null` |

A list starts empty, and the correlation field takes the key. Every `create` that starts the workflow must assign the field on every path; a branch that ends in `notFound` or `fail` starts nothing. A field without a first value, or one read before it has one (`count := count + 1`), is `loom.state-field-no-start`.

```ddd
workflow Fulfillment {
  order: Order id
  attempts: int = 3
  size: int
  create(e: OrderPlaced) by e.order { if e.big { size := 10 } else { size := 1 } }
}
```

```ts
// <context>/fulfillment.workflow.ts — node; `size` holds 0 only until the body assigns it
const state: FulfillmentState = { order: __key, attempts: 3, size: 0 };
```

A `persistedAs: eventLog` workflow stores the events that its `create` emits, not the event that started it. So there the `apply` of an emitted event gives the value:

```ddd
workflow Fulfillment persistedAs: eventLog {
  order: Order id
  attempts: int = 3
  size: int
  create(e: OrderPlaced) by e.order { emit Sized { order: e.order, size: 10 } }
  apply(s: Sized) { size := s.size }          // OrderPlaced itself is not in the stream
}
```

```ts
// host/workflows.store.ts — node
const state: FulfillmentState = { order: key as Ids.OrderId, attempts: 3, size: 0 };
for (const ev of events) applyFulfillment(state, ev);
```

A default is a value that stands alone: one that reads another field or calls a function of the workflow is `loom.field-default-not-constant`. One that reads the caller is no first value, and in an event log neither is one that reads the clock (`now()`, `now() + days(3)`) or calls a domain service, on an optional field either. A frozen backend starts a field at its type's zero whatever the default says, so it refuses any other default that a `create` leaves standing (`loom.target-frozen-unsupported`).

### `requires` on the header — the instance-read gate

The instance list and the by-id read are handlers that `has handlers` writes and `routes(of:)` serves at `GET /workflows/<workflow>/instances` and `…/instances/{id}`; an api that lists no route for them serves neither.

`workflow Name … requires <expr> { … }` guards **those two reads only**, not the commands. It runs before any instance is loaded, so it may reference `currentUser` and constants and nothing else — an instance field or repository call is `loom.workflow-gate-not-current-user`. To gate a *command*, put a `requires` in the `create` body (or on the entry header), where the instance is bound. A ternary, `match`, lambda or `Name { … }` in it goes in parentheses, since the `{` after a gate opens the body.

```ddd
workflow fulfillment requires currentUser.role == supervisor {
  orderId: Order id
  attempts: int = 0
  …
}
```

::: tabs backend
== node
```ts
// <api>/routes.ts — route GET "/workflows/fulfillment/instances", listed by routes(of:)
const work = requestWork(c);
const currentUser = work.caller.user;
if (!((!currentUser.isSystem) && (currentUser.role === "supervisor"))) throw new ForbiddenError("Forbidden: workflow fulfillment instances");
const result = await readFulfillmentInstancePage(work, query.page, query.pageSize);
return answer(c, …, 200);
```
== dotnet
```csharp
// <Api>/Controllers/SalesWorkflowInstancesController.cs
[HttpGet("fulfillment/instances")]
public async Task<IActionResult> AllFulfillmentInstances()
{
    var currentUser = _currentUser.User;
    if (!(currentUser.Role == "supervisor")) throw new ForbiddenException("Forbidden: workflow fulfillment instances");
    var rows = await _db.Fulfillments.AsNoTracking().ToListAsync();
    return Ok(rows.Select(x => new FulfillmentInstanceResponse(x.OrderId.Value, x.Attempts)));
}
```
== java
```java
// api/SalesWorkflowInstancesController.java
@GetMapping("/fulfillment/instances")
public List<FulfillmentInstanceResponse> allFulfillmentInstances() {
    var currentUser = currentUserAccessor.user();
    if (!(Objects.equals(currentUser.role(), "supervisor"))) throw new ForbiddenException("Forbidden: workflow fulfillment instances");
    return fulfillmentStateRepository.findAll().stream()
        .map(x -> new FulfillmentInstanceResponse(x.orderId().value(), x.attempts()))
        .toList();
}
```
== elixir
```elixir
# lib/api_elixir_web/<api>/workflow_instances_controller.ex
def fulfillment_instances(conn, _params) do
  current_user = Map.get(conn.assigns, :current_user)
  if not (current_user.role == "supervisor") do
    ProblemDetails.problem_response(conn, 403, "Forbidden", "Forbidden: workflow fulfillment instances", "problem.forbidden")
    # the response detail is "Forbidden"; the gate text is only logged
  else
    data = Enum.map(ApiElixir.Repo.all(ApiElixir.Sales.Workflows.FulfillmentState), fn row -> %{orderId: row.order_id, attempts: row.attempts} end)
    json(conn, data)
  end
end
```
::: end

Under a tenancy the instance reads answer the caller's own tenant's instances first and then apply the header `requires`. An instance with no tenant is readable only when that gate reads token permissions alone. A workflow has no `policy` levels of its own.

## `create` — starters

`create [name](params) [by <expr>] { body }` is an entry point; the **parameter shape** discriminates the trigger (resolved at lowering, not parse time):

| Form | Trigger | Route |
|---|---|---|
| `create(p1: T1, p2: T2, …)` | implicit command (positional domain params) | `POST /api/workflows/<snake>` |
| `create(c: SomeCommand)` | explicit command (single payload param) | `POST /api/workflows/<snake>` |
| `create(e: SomeEvent) by e.field` | event-triggered starter (single event param + `by`) | in-process dispatch only |
| `create(e: SomeEvent)` without `by` | refused: it would be a public route taking a forged event (`loom.workflow-event-create-without-by`) | — |

An event is a subscription, never a request body: an event-typed parameter is legal only as the sole parameter of a `by` create, and every other shape is an error (`loom.workflow-create-event-param`).

A workflow may declare at most one **unnamed** `create` (`loom.canonical-create-duplicate-workflow`); extra entry points must be named, and no two share a name (`loom.create-name-conflict-workflow`).

There is no workflow `handle name(params) { body }` member: a named command entry is a context-level `commandHandler`, which an `api` `route` addresses as `<Context>.<Name>` ([APIs](14-apis-storage-resources-channels.md#route--the-explicit-transport-binding)). A leftover `handle` is a parse error naming the replacement (see [`workflow.md`](../workflow.md#there-is-no-handle)).

**Every command `create` has a route.** The unnamed one (else the first) serves `POST /api/workflows/<snake>` (`/<snake>/<name>` when it is named); each further named one serves `POST /api/workflows/<snake>/<name>` with its own request record `<Name><Workflow>Request`, on node; a frozen backend refuses it (`loom.target-frozen-unsupported`). A `test e2e` block calls a workflow by its name, which reaches the first of these only. A named *event*-triggered `create` is dispatcher-routed.

```ddd
workflow placeOrder {
  create(customerId: Customer id, placedAt: datetime) {
    let customer = Customer.get(customerId)        // load (must exist → 404)
    let order: Order id = send CreateOrder {    // the handler creates and saves it
      customerId: customerId, status: Draft, placedAt: placedAt
    }
    emit OrderPlaced { order: order, at: placedAt }    // workflow-level event
  }
}
```

The handler logs `workflow_started`, runs the body — reads, then its sends in one transaction — drains workflow-level events after the commit, and logs `workflow_completed` ([Observability](20-observability-provenance.md)).

**The parameter list is the request contract, so an unread parameter is a lie.** Every param becomes a REQUIRED field of the emitted request schema and is destructured into a local; if the body never reads it, the caller is obliged to send data the system discards. `loom.workflow-param-unused` (a warning) names it. Two parameters are exempt because something other than the body consumes them: the event binding of `create(e: Event) by e.field`, which the header routes on, and the command create's correlation parameter (`create(orderId: Order id)` where `orderId` is a workflow state field), which the runtime uses to look up and allocate the saga row before the first statement runs. A wholly EMPTY body is not flagged either — that is "not wired yet", not "wired wrong".

::: tabs backend
== node
```ts
// host/workflows.ts — POST /api/workflows/place_order: parse, call, answer
async (c) => {
  const body = c.req.valid("json");
  await startPlaceOrder(requestWork(c), { customerId: Ids.CustomerId(body.customerId), placedAt: body.placedAt });
  return answerEmpty(c, 204);
}

// <context>/place-order.workflow.ts — the body, on the caller's `work`
export async function startPlaceOrder(work: Work<StoreCaller>, record: { customerId: Ids.CustomerId; placedAt: Date }) {
  const customerId = record.customerId;
  const placedAt = record.placedAt;
  const workflowEvents: Events.DomainEvent[] = [];
  const customers = new CustomerRepository(work);
  const customer = await customers.getById(customerId);
  await work.join(async (work) => {
    const order = await dispatchCreateOrder(work, { customerId: customerId, status: OrderStatus.Draft, placedAt: placedAt });
    workflowEvents.push({ type: "OrderPlaced", order: order, at: placedAt });
    await work.raise(raisedBy(work.caller, workflowEvents)); // sent once this commits
  });
}
```
== dotnet
```csharp
// <Context>/Application/Workflows/PlaceOrderHandler.cs — Mediator command handler
public async ValueTask<Unit> Handle(PlaceOrderCommand command, CancellationToken cancellationToken)
{
    var newEvents = new List<IDomainEvent>();
    using var __deferral = DomainEventDeferral.Begin();
    await using var tx = await _unitOfWork.BeginTransactionAsync(cancellationToken);
    try
    {
        var customer = await _customers.GetByIdAsync(command.CustomerId, cancellationToken);
        var order = await _sender.Send(new CreateOrderCommand(command.CustomerId, OrderStatus.Draft, command.PlacedAt), cancellationToken);
        newEvents.Add(new OrderPlaced(Order: order, At: command.PlacedAt));
        await tx.CommitAsync(cancellationToken);
    }
    catch { await tx.RollbackAsync(cancellationToken); throw; }
    await __deferral.FlushAsync(cancellationToken);
    foreach (var ev in newEvents)
        await _events.DispatchAsync(ev, cancellationToken);
    return Unit.Value;
}
```
== python
```python
# app/host/workflow_routes.py — POST /api/workflows/place_order
async def place_order_workflow(body: PlaceOrderRequest, session: SessionDep) -> Response:
    customer_id = CustomerId(body.customerId)
    placed_at = body.placedAt
    customers = CustomerRepository(session, make_dispatcher(session))
    workflow_events: list[DomainEvent] = []
    await customers.get_by_id(customer_id)
    order = await send_sales(session, CreateOrder(customer_id=customer_id, status=OrderStatus.Draft, placed_at=placed_at))
    workflow_events.append(OrderPlaced(order=order, at=placed_at))
    dispatcher = make_dispatcher(session)
    for event in workflow_events:
        await dispatcher.dispatch(event)
    return Response(status_code=204)
```
== java
```java
// <context>/application/SalesWorkflows.java — @Service, class-level @Transactional
public void placeOrder(PlaceOrderRequest request) {
    try (var frame = RequestContext.openChild()) {
        StructuredLog.event("workflow_started", "info", "workflow", "placeOrder");
        var customerId = new CustomerId(request.customerId());
        var placedAt = Instant.parse(request.placedAt());
        var customer = customerRepository.getById(customerId);
        OrderId order = salesBus.send(new CreateOrder(customerId, OrderStatus.Draft, placedAt));
        eventPublisher.publishEvent(new OrderPlaced(order, placedAt));
        StructuredLog.event("workflow_completed", "info", "workflow", "placeOrder");
    }
}
```
== elixir
```elixir
# lib/api_elixir/sales/workflows/place_order.ex — a `with` chain over the reads and the command bus
def run(params, current_user) when is_map(params) do
  ApiElixir.Platform.RequestContext.with_child_frame(fn ->
  Logger.info("workflow_started", event: "workflow_started", workflow: "placeOrder")
  %{"customerId" => customer_id, "placedAt" => placed_at} = params
  with {:ok, _customer} <- Sales.get_customer(customer_id),
       {:ok, order} <- ApiElixir.WorkflowSends.join(fn -> Sales.Bus.join({:create_order, %{"customerId" => customer_id, "status" => :Draft, "placedAt" => placed_at}}, current_user) end) do
    Sales.Dispatcher.AfterCommit.dispatch(%Sales.Events.OrderPlaced{order: order, at: placed_at})
    Logger.info("workflow_completed", event: "workflow_completed", workflow: "placeOrder")
    {:ok, order}
  end
  end)
end
```
::: end

### Returning a result

A command-triggered `create` may answer its caller: declare a result type after the parameter list — the `commandHandler … : T` shape — and end the body in `return <expr>`. The `POST` then answers **200** with that value as its JSON body instead of 204, and the published OpenAPI response says so. Without the annotation nothing changes (the route stays 204, byte-identical).

```ddd
workflow openAccount {
  create(owner: Customer id, number: string): Account id {
    let account: Account id = send CreateAccount { owner: owner, number: number, balance: 0 }
    return account
  }
}
```

`POST /api/workflows/open_account` → `200 "0192f1c4-…"`. An id crosses as its raw value — the same JSON token the account's own `id` field carries — so the caller can `GET /api/accounts/{id}` with it directly. In a `transactional` workflow the value is computed inside the transaction and answered after it commits; a failing step answers its error and returns nothing.

| Rule | Diagnostic |
|---|---|
| The result type is an `X id`, `string`, `int`, `long` or `bool`, the workflow itself (`return this`, its instance state — a correlated workflow only, `loom.workflow-return-this-uncorrelated`), or an expected failure `T or E` (below).  A value object / decimal / money / datetime result needs a wire projection the route doesn't have yet — return it inside a payload | `loom.workflow-return-type-unsupported` |
| The returned value is assignable to the declared type | `loom.workflow-return-type-mismatch` |
| A `: T` needs a terminal `return`, and a `return` needs a `: T` | `loom.workflow-return-missing` / `loom.workflow-return-untyped` |
| `return` is the last top-level statement (not nested in `if` / `for`, not mid-body) — or the last statement of every branch of a final `if let … else` or `match` | `loom.workflow-return-not-last` |
| Only a command-triggered create may declare one, not an event-triggered `create(e: E) by …` | `loom.workflow-return-no-caller` |
| An `persistedAs: eventLog` workflow's create may only `emit`, so it declares no result | `loom.workflow-return-event-sourced` |

::: tabs backend
== node
```ts
// host/workflows.ts — the 200 is typed from the declared result
responses: { 200: { description: "OK", content: { "application/json": { schema: z.string() } } }, … },
async (c) => {
  …
  const result = await startOpenAccount(requestWork(c), { owner: …, number: body.number });
  return answer(c, result, 200);
}

// <context>/open-account.workflow.ts
export async function startOpenAccount(work: Work<StoreCaller>, record: { owner: Ids.CustomerId; number: string }) {
  …
  let workflowResult!: string;
  await work.join(async (work) => {
    const account = await dispatchCreateAccount(work, { owner: owner, number: number, balance: 0 });
    workflowResult = account;
  });
  return workflowResult;
}
```
== dotnet
```csharp
// <Context>/Application/Workflows/OpenAccountCommand.cs + the handler returns the value
public sealed record OpenAccountCommand(CustomerId Owner, string Number) : ICommand<AccountId>;
public async ValueTask<AccountId> Handle(OpenAccountCommand command, CancellationToken cancellationToken)
{
    AccountId workflowResult = default!;
    …
    var account = await _sender.Send(new CreateAccountCommand(command.Owner, command.Number, 0), cancellationToken);
    workflowResult = account;
    …
    return workflowResult;
}
// <Api>/Controllers/BankingWorkflowsController.cs
[ProducesResponseType(typeof(Guid), 200)]
…
var result = await _mediator.Send(cmd);
return Ok(result.Value);
```
== python
```python
# app/host/workflow_routes.py
@router.post("/open_account", status_code=200, operation_id="startOpenAccount", …)
async def open_account_workflow(body: OpenAccountRequest, session: SessionDep) -> str:
    …
    account = await send_banking(session, CreateAccount(owner=owner, number=number, balance=0))
    workflow_result = account
    return workflow_result
```
== java
```java
// <context>/application/BankingWorkflows.java — the service returns the wire value
public UUID openAccount(OpenAccountRequest request) {
    …
    AccountId account = bankingBus.send(new CreateAccount(owner, number, 0));
    var workflowResult = account.value();
    return workflowResult;
}
// api/BankingWorkflowsController.java
@PostMapping("/open_account")
public UUID openAccount(@Valid @RequestBody OpenAccountRequest request) {
    return workflows.openAccount(request);
}
```
== elixir
```elixir
# lib/d/banking/workflows/open_account.ex — the declared result closes the `with` chain
with {:ok, account} <- D.WorkflowSends.join(fn -> Banking.Bus.join({:create_account, %{"owner" => owner, "number" => number, "balance" => 0}}, current_user) end) do
  {:ok, account}
end
# lib/d_web/<api>/workflows_controller.ex
def open_account(conn, params), do: respond_result(conn, D.Banking.Workflows.OpenAccount.run(params))
def respond_result(conn, {:ok, result}), do: conn |> put_status(200) |> json(result)
def respond_result(conn, other), do: respond(conn, other)
```
::: end

A binding does not follow a later send, so a result that depends on what a command did reads the row again after it: `send WithdrawAccount { id: src, amount: n }  let source = Account.get(src)  return source.balance`. The generated workflow form pages on all six frontends accept a 2xx with or without a body, so a result changes nothing on the UI side.

### Expected failures

A routed command entry point — the workflow `create` the `POST` serves, a `commandHandler`, a `queryHandler` — may declare a result that is an **expected failure**: a union with at least one `error` variant, `T or E`.  Its success variants may be an `X id`, a scalar, a payload record, an aggregate (answered as its `<Agg>Response`) or — on a create — the workflow itself (`return this`, the instance state `GET /workflows/<name>/instances/{id}` serves).  The body answers either from a tail `return` of one success, or from the arms of its **terminal `match`**: every arm (and the `else`) ends in `return <expr>`, `fail <error>` or `notFound`.  A [`fail`](06-behavior-and-statements.md#fail--the-declared-error) may also stand earlier, in any block, where it stops the body.

```ddd
error PaymentDeclined { available: int }
payload Receipt { left: int }

workflow Pay transactional: default {
  create(account: Account id, amt: int): Receipt or PaymentDeclined {
    emit Attempted { account: account, amt: amt }
    let r = send WithdrawAccount { id: account, amt: amt }   // int or Insufficient
    match r {
      int left => { return Receipt { left: left } }
      Insufficient e => {
        send CreateNote { text: "declined" }
        fail PaymentDeclined { available: amt - e.needed }
      }
    }
  }
}
api BankApi has routes(of: Banking) { httpStatus PaymentDeclined -> 409 }
```

The answer is the operation's `or E` translation: a success variant answers **200** with its tagged body (`{"type": "Receipt", "left": 70}`), an error variant answers its `httpStatus` (else the stdlib default) as `application/problem+json` with its fields beside the RFC 7807 members.  The OpenAPI document splits the union exactly as an operation's: 200 → `ReceiptOrPaymentDeclinedSuccess`, 409 → ProblemDetails or `PaymentDeclinedProblem`.

**An error answer rolls the whole command back** (D-FAILURE-MODEL).  The block is ONE transaction, with or without `transactional`: the rows its commands saved, the saga row, outbox / audit / provenance rows and the error arm's own sends (the `Note` above) are discarded, and no event is dispatched — neither the workflow's `emit`s nor the aggregates' events.  A success commits, then dispatches.

The body answers once, after the `match`: lowering keeps each arm's statements in the statement `match` and answers a value `match` over the same subject.  An arm's `return` reads the arm's binding and its own lets, and may itself answer a `match`.  A create whose union has no `error` variant is refused (`loom.union-position`).  A `commandHandler` or `queryHandler` may have one, but only to pass on a result that already is the union (`let r = t.resolve(kind)  return r`); a variant it builds itself would carry no tag and is refused with the same code.  An `on(…)` reactor, an event-triggered create, and an `persistedAs: eventLog` workflow keep refusing a result.

A plain result answers from its branches too, and so does a final `if let … else`; a branch may end in `notFound` or `fail` instead.  That makes a create idempotent with nothing but `unique`:

```ddd
aggregate Order is optimisticallyConcurrent {
  key: string
  customer: string
  unique (key)
  create(key: string, customer: string) { }
}
commandHandler Place(cmd: PlaceOrder): Order id {
  if let existing = Order.findBy(key: cmd.key) {
    return existing.id
  } else {
    let placed = Order.create(key: cmd.key, customer: cmd.customer)
    return placed.id
  }
}
```

```ts
// sales/dispatch.ts (node)
let __from_placed!: Order;
const existing = await orders.findByKey(cmd.key);
if (existing === null) {
  const placed = Order.create({ key: cmd.key, customer: cmd.customer });
  await orders.save(placed);
  __from_placed = placed;
}
const placed = __from_placed;
return existing !== null ? existing.id : placed.id;
```

Two requests that race on one key leave one row: the later insert breaks the `unique` rule and answers 409 (`problem.unique-conflict`), and its retry answers the stored record.  A frozen platform refuses a body that answers this way (`loom.target-frozen-unsupported`).

::: tabs backend
== node
```ts
// <context>/pay.workflow.ts — the body
let workflowResult!: { type: string } & Record<string, unknown>;
const rollback = new Error("expected failure");
try {
await work.transaction(async (work) => {
  const accounts = new AccountRepository(work);
  const notes = new NoteRepository(work);
  workflowEvents.push({ type: "Attempted", account: account, amt: amt });
  const a = await accounts.getById(account);
  const r = a.withdraw(amt);
  switch (r.type) { /* the statement match: the success arm saves `a`, the error arm the Note */ }
  switch (r.type) {
    case "int": { const left = r.value; workflowResult = { type: "Receipt", ...(({ left: left })) }; break; }
    case "Insufficient": { const e = r; workflowResult = { type: "PaymentDeclined", ...(({ available: amt - e.needed })) }; break; }
  }
  if (workflowResult.type === "PaymentDeclined") throw rollback;
  await work.raise(raisedBy(work.caller, workflowEvents));
});
} catch (err) {
  if (err !== rollback) throw err;
}
return workflowResult;

// host/workflows.ts — POST /api/workflows/pay answers the declared error as its problem
const result = await startPay(requestWork(c), { account: Ids.AccountId(body.account), amt: body.amt });
if (result.type === "PaymentDeclined") {
  return answerProblem(c, 409, { type: "/errors/payment-declined", title: "Payment Declined", …, fields: { available: result.available } });
}
return answer(c, result, 200);
```
== dotnet
```csharp
// <Context>/Application/Workflows/PayHandler.cs — answers the Application.EntryResults union
using var __deferral = DomainEventDeferral.Begin();
await using var tx = await _unitOfWork.BeginTransactionAsync(cancellationToken);
try
{
    …
    switch (r)
    {
        case intOrInsufficient_int __leftCarrier: { var left = __leftCarrier.Value; workflowResult = new global::D.Application.EntryResults.ReceiptOrPaymentDeclined_Receipt(left); break; }
        case intOrInsufficient_Insufficient e: { workflowResult = new global::D.Application.EntryResults.ReceiptOrPaymentDeclined_PaymentDeclined(command.Amt - e.Needed); break; }
    }
    if (workflowResult is global::D.Application.EntryResults.ReceiptOrPaymentDeclined_PaymentDeclined) await tx.RollbackAsync(cancellationToken);
    else await tx.CommitAsync(cancellationToken);
}
catch { await tx.RollbackAsync(cancellationToken); throw; }
if (workflowResult is global::D.Application.EntryResults.ReceiptOrPaymentDeclined_PaymentDeclined) return workflowResult;
await __deferral.FlushAsync(cancellationToken);
// <Api>/Controllers/LedgerWorkflowsController.cs
case global::D.Application.EntryResults.ReceiptOrPaymentDeclined_PaymentDeclined __e:
{
    var problem = new Microsoft.AspNetCore.Mvc.ProblemDetails { Status = 409, Title = "Payment Declined", Type = "/errors/payment-declined", Detail = "Payment Declined", Instance = HttpContext.Request.Path };
    problem.Extensions["available"] = __e.Available;
    return new ObjectResult(problem) { StatusCode = 409, ContentTypes = { "application/problem+json" } };
}
default:
    return new ObjectResult(result) { StatusCode = 200, DeclaredType = typeof(global::D.Application.EntryResults.ReceiptOrPaymentDeclined) };
```
== python
```python
# app/host/workflow_routes.py — the 4xx answer rolls the request's session back
workflow_result: dict[str, object] = {}
if r["type"] == "int":
    left = cast(int, r["value"])
    workflow_result = {"type": "Receipt", "left": left}
elif r["type"] == "Insufficient":
    e = r
    workflow_result = {"type": "PaymentDeclined", "available": amt - cast(int, e["needed"])}
if workflow_result["type"] == "PaymentDeclined":
    return JSONResponse(
        {**workflow_result, "type": "/errors/payment-declined", "title": "Payment Declined", "status": 409, "detail": "Payment Declined", "instance": request.url.path},
        status_code=409,
        media_type="application/problem+json",
    )
dispatcher = make_dispatcher(session)
for event in workflow_events:
    await dispatcher.dispatch(event)
return workflow_result
```
== java
```java
// <context>/application/LedgerWorkflows.java — the class is @Transactional
ReceiptOrPaymentDeclinedResponse workflowResult = null;
switch (r) {
    case intOrInsufficient_int leftCarrier -> { var left = leftCarrier.value(); workflowResult = new ReceiptOrPaymentDeclinedResponse_Receipt(left); }
    case intOrInsufficient_Insufficient e -> { workflowResult = new ReceiptOrPaymentDeclinedResponse_PaymentDeclined(amt - e.needed()); }
    default -> { }
}
if (workflowResult instanceof ReceiptOrPaymentDeclinedResponse_PaymentDeclined) {
    TransactionAspectSupport.currentTransactionStatus().setRollbackOnly();
    return workflowResult;           // the AFTER_COMMIT reactors never see its events
}
// api/LedgerWorkflowsController.java
if (result instanceof ReceiptOrPaymentDeclinedResponse_PaymentDeclined e) {
    var problem = ProblemDetail.forStatus(409);
    …
    problem.setProperty("available", e.available());
    return ResponseEntity.status(409).contentType(MediaType.APPLICATION_PROBLEM_JSON).body(problem);
}
return ResponseEntity.ok(result);
```
== elixir
```elixir
# Workflows.Pay — inside PostCommit.transaction(fn -> Repo.transaction(…) end)
with {:ok, a} <- …,
     r <- Accounts.withdraw_account(a, %{"amt" => amt}),
     {:ok, _} <- (case Function.identity(r) do … end) do
  (case Function.identity(r) do
     {:ok, %{value: left}} -> {:ok, {"Receipt", %{left: left}}}
     {:error, "Insufficient", e} -> {:error, {:variant, "PaymentDeclined", %{available: amt - e.needed}}}
   end)
end
# unwrap_or_rollback({:error, reason}) rolls the transaction back.

# WorkflowsController
def respond_entry(conn, {:ok, {"Receipt", v}}), do: json(conn, Map.put(v, :type, "Receipt"))
def respond_entry(conn, {:error, {:variant, "PaymentDeclined", data}}),
  do: problem_variant(conn, 409, "/errors/payment-declined", "PaymentDeclined", "Ledger.PaymentDeclined.message", data)
```
::: end

A `commandHandler` / `queryHandler` answers the same way (`command Charge { account: Account id  amt: int }  commandHandler Charge(cmd: Charge): Account or PaymentDeclined { … match r { int left => { return a } Insufficient e => { fail PaymentDeclined { … } } } }` answers `{"type": "Account", "id": …, "owner": …, "balance": …, "version": …}` at 200), and a correlated create may answer its own instance state: `create(account: Account id, amt: int): Hold or PaymentDeclined { holdOf := account … int left => { return this } … }` answers `{"type": "Hold", "holdOf": …, "amount": …}`.  The corpus case `workflow-expected-failure` drives all of it over the wire.

## Body vocabulary

The workflow body draws from a narrowed statement set — distinct from an aggregate op body. The validator (`validateWorkflowBody`) classifies each statement and rejects anything outside this list (`loom.workflow-unrecognised-statement`).

| Form | Meaning |
|---|---|
| `let x = Agg.create(field: expr, …)` | Factory call, named or positional. Always saved at workflow exit, in declaration order. |
| `let x = Agg.get(idExpr)` / `Agg.getBy(col: v)` | Load by id or by a declared `unique (…)` key — throws `AggregateNotFound` → 404 if missing; result is non-nullable. |
| `let x = Agg.find(<Criterion>)` / `Agg.find(id)` / `Agg.findBy(col: v)` | An optional read: `x` is `T?` (the first match, or none). It is read through a null test (`x == null`, `x ?? y`) or narrowed by `if let`; a member read or an op-call on it un-narrowed is `loom.nullable-receiver`. |
| `let xs = Agg.all(<Retrieval>(args), page?)` / `Agg.all(<Criterion>, page?)` | Bind an aggregate **array** — consumable only by a `for` loop. |
| `for x in xs { … }` | Iterate an aggregate array; per-iteration op-calls save inside the loop. |
| `if let x = Agg.find(<Criterion>) { … } else { … }` / `if let x = Agg.find(id) { … }` / `if let x = y { … }` | Single-result lookup — a criterion, `findById`, `findBy`, or an optional binding already in scope; `x` bound (non-null) only in the then-branch. |
| `if cond { … } else if cond { … } else { … }` | Branch on a boolean. Each branch is its own scope (a `let` in it does not leak out) and may hold any statement of this table, nested `for` / `if let` / `match` / `if` included. Each branch saves, at its own end, every binding it dirties — the ones it declares and the ones declared before the `if` — so a row the taken branch leaves alone is not written. A `return` in a branch is `loom.workflow-return-not-last` / `loom.handler-return-not-last`. |
| `name.op(args)` | Invoke a public operation on a let-bound aggregate (its own preconditions / invariants run inside the call). `private` ops are rejected (`loom.workflow-private-operation`). |
| `let r = name.op(args)` | The same call, its result bound to `r`. Saved exactly like the statement — except a result with an `error` variant, which must be matched (see [below](#matching-a-mutating-calls-result)). |
| `precondition Expr` / `requires Expr` | Guard → 400 (`DomainError`) / 403 (`ForbiddenError`). |
| `emit Event { … }` | Workflow-level event; a durable one writes its outbox rows in the workflow's commit, the rest drain after it. |

A `commandHandler` / `queryHandler` body draws from the same set, minus own-state assignment: a handler has no state of its own, so `x := …` there is `loom.handler-unrecognised-statement` — change an aggregate through one of its operations (`let o = Order.get(id)` then `o.close()`).

A `queryHandler` body also reads a workflow's running instances: `W.instance(k)` binds the one keyed by `k` (its correlation field), with the instance route's 404 when there is none. The handler calls the same reader the `GET /workflows/<w>/instances[/{id}]` routes call, and the workflow's instance gate (`workflow W requires …`) runs first. The read is refused in a `commandHandler` or a workflow body (`loom.instance-read-placement`) and on a workflow that keeps no instance rows (`loom.instance-read-unobservable`).

```ddd
query FulfillmentAttempts { orderId: Order id }
queryHandler FulfillmentAttempts(q: FulfillmentAttempts): int {
  let one = OrderFulfillment.instance(q.orderId)
  return one.attempts * 10
}
```

::: tabs backend
== node
```ts
// <api>/routes.ts — readers exported from host/workflows.ts
const one = await readOrderFulfillmentInstance(work, orderId);
if (!one) throw new AggregateNotFoundError(`OrderFulfillment ${orderId} not found`);
```
== dotnet
```csharp
// <Context>/Application/Handlers/FulfillmentAttemptsHandler.cs
var one = await global::D.Infrastructure.Persistence.FulfillmentWorkflowInstanceReads.GetOrderFulfillmentInstanceAsync(_instanceDb, command.OrderId.Value);
if (one is null) throw new AggregateNotFoundException($"OrderFulfillment {command.OrderId.Value} not found");
```
== java
```java
// <context>/application/FulfillmentAttemptsHandler.java — injects FulfillmentWorkflowInstanceReads
var one = workflowInstanceReads.findOrderFulfillmentInstance(orderId.value())
    .orElseThrow(() -> new AggregateNotFoundException("OrderFulfillment " + orderId.value() + " not found"));
```
== python
```python
# app/<context>/service.py — readers from app/host/workflow_routes.py
one = await read_order_fulfillment_instance(session, str(order_id))
if one is None:
    raise AggregateNotFoundError(f"OrderFulfillment {order_id} not found")
```
== elixir
```elixir
# lib/d/fulfillment/handlers/fulfillment_attempts.ex — readers in D.Fulfillment.WorkflowInstanceReads
with {:ok, one} <- (case Fulfillment.WorkflowInstanceReads.order_fulfillment_instance(order_id) do
       nil -> {:error, {:not_found, "OrderFulfillment #{order_id} not found"}}
       row -> {:ok, row}
     end) do
```
::: end

A handler that answers the rows themselves answers them a page at a time: it is declared `: T paged` (`<W>Instance` for the instances of `W`, a record `has handlers` declares), its body is the read and its `return`, and its route takes `?page=` (from 1) and `?pageSize=` (20 unless given). The rows come in the order of the correlation key, and `total` counts all of them.

```ddd
query Fulfillments { }
queryHandler Fulfillments(q: Fulfillments): OrderFulfillmentInstance paged {
  let r = OrderFulfillment.instances()
  return r
}
```

```ts
// node — GET /fulfillments?page=2&pageSize=20
{ "items": [{ "orderId": "…", "attempts": 1 }], "page": 2, "pageSize": 20, "total": 21, "totalPages": 2 }
```

`P.all()` and `P(args).all()` below page the same way, after the projection's `where` and `group by`. These two reads bring every row, so they stand nowhere else: a handler that returns the list (`: T[]`), or counts, filters or picks from it, is refused (`loom.instance-read-unpaged`, `loom.projection-read-unpaged`). For one row read `W.instance(k)` or `P.get(k)`; for a count or a sum declare a projection the database computes (`projection Totals { open: int  from OrderFulfillment as f  select open = count() }`) and read it with `Totals.get()`. In a context a frozen backend or a frozen ui serves, which has no page read, a handler may return the list or compute from it.

A `queryHandler` body reads a folded projection's rows too: `P.get(k)` binds the row keyed by `k`, with the read route's 404 when there is none. The handler calls the reader the `GET /projections/<p>[/{key}]` routes call, so the projection's `requires` gate runs first and a tenant-scoped fold's read scope applies. A handler may return the rows as the projection itself (`: P` or `: P paged`); they go out as the projection's wire shape, the one its read routes serve. The read is refused in a `commandHandler` or a workflow body (`loom.projection-read-placement`). A projection's required field reads as its declared type: the fold seeds every new row.

A query-time projection (computed per read, no `on(e)` folds) is read the same way on the reference backend (`platform: node`): `P.all()` answers a page of one that answers rows, `P.get()` binds the one row of a whole-table aggregation, and `P(args).all()` / `P(args).get()` a parameterised one, its arguments typed against the declared parameters (a `string`, `int`, `long`, `bool` or `X id`). The handler calls the reader the derived `GET /projections/<p>` route calls. A read that does not fit the projection (a key, the wrong arity, `all()` over a one-row aggregation) is `loom.projection-read-shape`. A frozen backend refuses the read in a hand-written handler (`loom.target-frozen-unsupported`) and omits the handlers `handlers` writes, serving the slot through its derived route.

```ddd
projection Cheap { from Item where cost < 10 }
query ListCheap { }
queryHandler ListCheap(q: ListCheap): Cheap paged { let r = Cheap.all()  return r }
```

```ts
// node — <context>/dispatch.ts
const r = await readQueryCheap(work);
```

```ddd
query BoardRow { accountId: Account id }
queryHandler BoardRow(q: BoardRow): AccountBoard {
  let one = AccountBoard.get(q.accountId)
  return one
}
```

::: tabs backend
== node
```ts
// <context>/dispatch.ts — reader and serializer exported from host/projections.ts
const one = await readAccountBoardRow(work, q.accountId);
if (!one) throw new AggregateNotFoundError(`AccountBoard ${q.accountId} not found`);
return accountBoardWire(one);
```
== dotnet
```csharp
// <Context>/Application/Handlers/BoardRowHandler.cs — the static LedgerProjectionReads the routes call
var one = await global::D.Infrastructure.Persistence.LedgerProjectionReads.GetAccountBoardRowAsync(_readDb, command.AccountId.Value);
if (one is null) throw new AggregateNotFoundException($"AccountBoard {command.AccountId.Value} not found");
return global::D.Infrastructure.Persistence.LedgerProjectionReads.AccountBoardWire(one);
```
== java
```java
// <context>/application/BoardRowHandler.java — injects LedgerProjectionReads
public AccountBoardResponse handle(AccountId accountId) {
    var one = projectionReads.findAccountBoardRow(accountId.value())
        .orElseThrow(() -> new AggregateNotFoundException("AccountBoard " + accountId.value() + " not found"));
    return projectionReads.accountBoardWire(one);
}
```
== python
```python
# app/<context>/service.py — readers from app/host/projection_routes.py
async def board_row(session: AsyncSession, account_id: AccountId) -> dict[str, object]:
    one = await read_account_board_row(session, str(account_id))
    if one is None:
        raise AggregateNotFoundError(f"AccountBoard {account_id} not found")
    return account_board_wire(one)
```
== elixir
```elixir
# lib/d/ledger/handlers/board_row.ex — readers in D.Ledger.ProjectionReads; the routes
# controller serializes the row through account_board_wire/1
with {:ok, one} <- (case Ledger.ProjectionReads.account_board_row(account_id) do
       nil -> {:error, {:not_found, "AccountBoard #{account_id} not found"}}
       row -> {:ok, row}
     end) do
  {:ok, one}
end
```
::: end

A body that computes on the row reads its values, as it reads an aggregate's: an `internal` column too, and a `mask unless` one under the mask flow (`requires`, a branch, or `exposed(…)`).

```ddd
query BoardEntries { accountId: Account id }
queryHandler BoardEntries(q: BoardEntries): int {
  let one = AccountBoard.get(q.accountId)
  return one.entries * 10
}
```

```ts
// node — <context>/dispatch.ts; accountBoardValue is in host/projections.store.ts
const oneRow = await readAccountBoardRow(work, q.accountId);
if (!oneRow) throw new AggregateNotFoundError(`AccountBoard ${q.accountId} not found`);
const one = accountBoardValue(oneRow);   // { entries: row.entries!, charged: new Decimal(row.charged!), … }
return one.entries * 10;                 // with the int range check
```

A `let` over a `T?` read, read behind its guard:

```ddd
criterion ByCode(c: string) of Order = this.code == c
workflow Labeller {
  create(c: string) {
    let o = Order.find(ByCode(c))
    let text = o != null ? o.status : "missing"
    send CreateNote { text: text }
  }
}
```
```ts
// <context>/<workflow>.workflow.ts (node)
const o = (await orders.findByCode(c, { limit: 1 }))[0] ?? null;
const text = o !== null ? o.status : "missing";
await work.join(async (work) => {
  await dispatchCreateNote(work, { text: text });
});
```

A plain `if` branches on a boolean:

```ddd
workflow Bump {
  create(x: Prov id) {
    let p = Prov.get(x)
    if p.rank > 0 { send BumpProv { id: x } }
    let after = Prov.get(x)
    if after.bumps >= 2 { send CreateNote { text: "bumped twice" } }
  }
}
```
```ts
// <context>/<workflow>.workflow.ts (node)
const p = await provs.getById(x);
await work.join(async (work) => {
  const provs = new ProvRepository(work);
  if (p.rank > 0) {
    await dispatchBumpProv(work, { id: x });
  }
  const after = await provs.getById(x);
  if (after.bumps >= 2) {
    await dispatchCreateNote(work, { text: "bumped twice" });
  }
});
```

The corpus case `workflow-if` drives `else if`, an `if` in a `for`, a `commandHandler`, an event-triggered starter and an `on` reactor over the wire on every backend.

**A workflow body changes no aggregate itself.** `Agg.create(…)`, `Agg.remove(x)` and an operation call on a loaded row are `loom.workflow-changes-aggregate` in a `create` / `on` body; they belong in a `commandHandler`, and the workflow [sends](#send) its command. The rules on saving below are about handler bodies.

A loaded aggregate is saved **only if** an operation was invoked on it inside the body; fresh `Agg.create` results always save. On node a row the body reads twice is one copy, so the changes of both variables are kept. See [`../workflow.md`](../workflow.md) §"Save + event drain semantics".

There is no save statement: `Agg.save(x)` (or `insert` / `update` / `add` / `commit`) in a workflow or handler body is `loom.workflow-explicit-save`. `Agg.remove(x)` is the one write a body states; it is the aggregate's `destroy`, so it needs one (`loom.workflow-remove-without-destroy`) and, on node, runs its `requires` gates first.

Which effects a body may have depends on where it sits, not on how a statement is spelled. A `queryHandler` may load, call and return, and nothing else (`loom.query-handler-saves`). A command `create` of a workflow with no id-shaped state field can neither assign nor read that state (`loom.workflow-uncorrelated-state-write` / `loom.workflow-uncorrelated-state-read`). In every body, an aggregate the body mutates must be one a save covers: a mutating call written as a statement, or bound with `let` to the call itself (`let r = a.withdraw(x)`), is saved; one nested inside a larger expression (`let r = a.withdraw(x) + 1`) is not, and is `loom.workflow-mutation-unsaved`. A factory call is positional or named — `Agg.create(a, b)` and `Agg.create(x: a, y: b)` create and save the same aggregate (the record form `Agg.create({ x: a })` is `loom.create-record-form`), positions binding to the declared `create(…)` parameters in order — with no declared signature, name each argument; an argument list that maps onto no record is `loom.create-args`.

```ddd
// rejected — the exit save already writes `i`
let i = Item.get(id)
i.bump()
Item.save(i)
```

```ts
// node, generated for the accepted body (the same without the last line)
const i = await items.getById(id);
i.bump();
await items.save(i);
```

Every `Agg` above is an aggregate of the workflow's **own context**. Reading another context's aggregate is `loom.workflow-cross-context-repository` — lowering resolves reads against the enclosing context alone, so the name never becomes a load and every backend renders a dangling receiver. Cross at the other context's public surface instead (a `resource { kind: api }` call, or a local projection folded over its published events); see [`../workflow.md`](../workflow.md#repositories-are-context-local--loomworkflow-cross-context-repository).

**A repository read inside an expression runs as a `let` ahead of its statement.** Every read form above is spelled `let x = Agg.…`, and that binding is what the backend instantiates the repository for. The same read written inside another expression — a `return` value, a `precondition`, an `emit` field, a `for` iterable, another read's argument — is lowered as exactly that binding, hoisted ahead of the statement, in evaluation order. This holds in workflow bodies and in `commandHandler` / `queryHandler` bodies alike:

```ddd
query CountBig { n: int }
queryHandler CountBig(q: CountBig): int { return Item.all(Big(q.n)).count }
```

```ts
// node — the read is the hoisted `let`, the answer reads off it
const readItems = await items.findBig(n);
return c.json(readItems.length as unknown, 200);
```

A read the statement evaluates only on some paths — inside a lambda, on the right of `and` / `or` / `??`, in a `?:` branch or in a `match` arm — is not hoisted, because running it ahead of the statement would run it where the source does not (a `get` throws on a miss). It is rejected with `loom.workflow-inline-repository-call`:

```ddd
// rejected — the read runs only when `job.skill` is not empty
precondition job.skill == "" or tech.skills.contains(Asset.get(job.assetId).requiredSkill)

// correct — bind the read first, then reference the binding
let asset = Asset.get(job.assetId)
precondition job.skill == "" or tech.skills.contains(asset.requiredSkill)
```

### Matching a mutating call's result

An operation that answers its `error` variant leaves no trace (D-FAILURE-MODEL), so a command handler that binds such a call's result — `let r = a.withdraw(amt)` over `withdraw(amt: int): int or Insufficient` — holds a **tentative** change to `a`. It must `match r` in the same body; each arm that is not an `error` variant saves `a` at its end (publishing what it drained, as every save does), and an `error` arm saves nothing for it, so the change and its events are dropped. A result with no `error` variant (`let n = a.deposit(1)` over `: int`) is saved at the body's exit, like the call statement.

```ddd
commandHandler Pay(cmd: Pay) {
  let a = Account.get(cmd.id)
  let r = a.withdraw(cmd.amt)
  match r {
    int left => { }
    Insufficient e => { notFound }
  }
}
```
```ts
// ledger/dispatch.ts (node)
const a = await accounts.getById(cmd.id);
const r = a.withdraw(cmd.amt);
switch (r.type) {
  case "int": {
    const left = r.value;
    await accounts.save(a);
    break;
  }
  case "Insufficient": {
    const e = r;
    throw new AggregateNotFoundError("Resource not found");
    break;
  }
}
```
```java
// PayHandler.java (java) — a JPA entity is flushed at commit whether or not
// it was saved, so the error arm detaches it first
switch (r) {
    case intOrInsufficient_int leftCarrier -> {
        var left = leftCarrier.value();
        accountRepository.save(a);
        for (var e : a.pullEvents()) eventPublisher.publishEvent(e);
    }
    case intOrInsufficient_Insufficient e -> {
        accountRepository.discard(a);
        throw new AggregateNotFoundException("Resource not found");
    }
}
```

.NET renders `_accounts.Discard(a);` in the error arm for the same reason (EF Core writes a tracked entity at the next `SaveChanges`); python writes only on a save, as node does. The `Discard` / `discard` repository method exists only for an aggregate some body drops.

`loom.workflow-mutation-result-unmatched` refuses the three shapes that cannot place the save: a result no `match` reads (returning it unmatched is `loom.return-error`); an `else` arm that covers both a success and an error variant (give one of them arms of its own); and any other change to the same aggregate in that body — another call on it, or creating it there — since that change would be saved outside the match.

## `function` — the private pure helper

`function name(params): T = expr` (or a `{ … }` block) is the aggregate-parity helper member: a private, pure calculation over its **parameters**. Reading the workflow's own state from one is `loom.workflow-function-uses-state` — pass the value in as an argument. Each backend emits it as a workflow-scoped helper (not an inlined expression), and a call to it lowers to `callKind: "workflow-fn"`.

```ddd
workflow fulfil {
  function slaDays(priority: int): int = priority > 5 ? 1 : 5
  create(orderId: Order id) {
    let order = Order.get(orderId)
    send ScheduleShipment { id: orderId, days: slaDays(order.priority) }
  }
}
```

::: tabs backend
== node
```ts
// <context>/<workflow>.workflow.ts
function fulfilSlaDays(priority: number): number { return priority > 5 ? 1 : 5; }
// …
await dispatchScheduleShipment(work, { id: orderId, days: fulfilSlaDays(order.priority) });
```
== dotnet
```csharp
// <Context>/Application/Workflows/FulfilFunctions.cs
public static int SlaDays(int priority) => priority > 5 ? 1 : 5;
// FulfilHandler.cs
await _sender.Send(new ScheduleShipmentCommand(command.OrderId, FulfilFunctions.SlaDays(order.Priority)), cancellationToken);
```
== python
```python
# app/host/workflow_routes.py
def fulfil_sla_days(priority: int) -> int:
    return (1 if priority > 5 else 5)
# …
await send_c(session, ScheduleShipment(id=order_id, days=fulfil_sla_days(order.priority)))
```
== java
```java
// <context>/application/CWorkflows.java
private int fulfilSlaDays(int priority) { return priority > 5 ? 1 : 5; }
// …
cBus.send(new ScheduleShipment(orderId, this.fulfilSlaDays(order.priority())));
```
== elixir
```elixir
# lib/d_elixir/c/workflows/fulfil.ex
defp sla_days(priority) do
  if priority > 5, do: 1, else: 5
end
```
::: end

Both body forms ship: `= expr` and `{ return … }` emit the same helper on all five backends. (The grammar comment and `LoomIR.functions` still mention a `loom.workflow-function-block-body` gate restricting it to the expression form — that code does not exist in `src/diagnostics/messages.ts` and no validator raises it.)

## `on(e: Event)` — the event reactor

`on(param: Event) [by <expr>] { body }` reacts to a fact dispatched from outside the workflow. In a stateful workflow every `on` entry names its key with `by`, even where the event has a field named like the correlation field (`loom.correlation-uninferrable`), and the expression yields the correlation field's id type (`loom.correlation-type-mismatch`). A stateless workflow's `on` entries take no `by`. A reaction never `send`s a start command: it `emit`s an event that the other workflow's `create(e: …) by …` takes (`loom.workflow-send-placement`). A `channel` is **not** required: an `on(e: E)` is itself the subscription, and an in-process handler in the same deployable as the emitter is dispatched whether or not a channel carries the event (**D-PROJECTION-IMPLICIT-SUB**). A `channel` is what makes delivery cross-deployable, and its required `retention:` decides durability: an event carried only by `retention: ephemeral` channels has at-most-once listeners, this one included, and a `work` or `log` channel keeps them durable — so a saga's bus is `work`.

```ddd
channel sagaBus { carries: [OrderPlaced, PaymentReceived, Settled]  delivery: queue  retention: work }

workflow fulfillment {
  orderId: Order id
  create(placed: OrderPlaced) by placed.order {
    let order = Order.get(placed.order)
  }
  on(paid: PaymentReceived) by paid.order {        // routed by paid.order
    send MarkSettled { id: orderId }   // orderId = the loaded instance's correlation
  }
}
```

A consumer (`on`, or an event-triggered `create`) of an event that **more than one** channel of the context carries is warned about (`loom.reactor-channel-ambiguous`): in-process dispatch records the first channel by declaration order. Carry the event on one channel. One durable channel (`retention: work` or `log`) beside `ephemeral` ones is not warned about: that pair keeps the listener durable while browsers hear the event.

A listener of an event that **only** `ephemeral` channels carry runs at most once, and is warned about (`loom.listener-at-most-once`). Remove the channel if nothing needs it, or add a `retention: work` channel that carries the event.

```ddd
channel a { carries: [OrderPlaced]  delivery: queue  retention: work }
channel b { carries: [OrderPlaced]  delivery: queue  retention: work }
// warning loom.reactor-channel-ambiguous on a workflow that consumes OrderPlaced
```

The starter lowers to a handler that **allocates** the persisted saga-instance row for its correlation key, then runs the body; a missing instance on an `on` reactor drops + logs `event_unrouted`. The per-context in-process dispatcher fans each emitted event to every matching reactor / starter.

A workflow that declares both `create(e: X)` and `on(e: X)` is **start-or-continue**: `create` runs when the event's key has no instance, `on` when it has one, never both.

**An instance is started once per key**, a finished one included, for a state-based and an event-sourced workflow alike:

- a start event for a key that has an instance is skipped and logged `workflow_start_skipped`, unless an `on` for the same event continues it;
- a command start for such a key, from its route or a `send StartX`, is refused with **409** `problem.workflow-already-started` (its own code, apart from the state gate's), naming the workflow, and the key on the start's own route (a refused `send` names none: the caller may never have sent it). The refusal comes after the create's gates, those inside a block that only reads and refuses included; a gate that shares a block with a `send` or `emit`, and the gates of a sent command, run after it. The stored instance does not change and nothing the body sends or emits happens. A repeat under the same `Idempotency-Key` gets the stored answer;
- of two simultaneous first starts, one wins.

`on` takes events only, so a command cannot start or continue. To act on an instance that exists, write a second command and a command handler, or raise an event the workflow hears with `on(e: …) by …`.

The frozen backends differ (a declared difference): they run `create` again for a key that has an instance (a declared difference).

```ddd
workflow Fulfil {
  order: Order id
  create(order: Order id, label: string) { send CreateNote { label: label } }
}
```

```ts
// http/workflows.ts — the start, inside the transaction that holds the instance
if (await __run.load(order)) throw new DisallowedError(`workflow Fulfil already has an instance for ${order}`);
```

```ddd
workflow Restock {
  itemId: Item id
  restocks: int
  create(e: Stocked) by e.item { restocks := 1 }
  on(e: Stocked) by e.item { restocks := restocks + 1 }
}
```

```ts
// <context>/<workflow>.workflow.ts (node) — one listener, one transaction
const __found = await run.load(__key);
if (__found) {
  await restockOnStockedApply(work, e);
  return;
}
const state: RestockState = { itemId: key, restocks: 0 };
state.restocks = 1;
await run.save(state);
```

::: tabs backend
== node
```ts
// <context>/<workflow>.workflow.ts — the on() reactor: load instance by correlation, run, save
export async function fulfillmentOnPaymentReceived(work: Work<StoreCaller>, paid: Events.PaymentReceived): Promise<void> {
  await work.join(async (work) => {
    await fulfillmentOnPaymentReceivedApply(work, paid);
  });
}

async function fulfillmentOnPaymentReceivedApply(work: Work<StoreCaller>, paid: Events.PaymentReceived): Promise<void> {
  const key = paid.order;
  const run = openFulfillmentRun(work);
  const state = await run.load(key);
  if (!state) {
    requestLog().warn({ event: "event_unrouted", workflow: "fulfillment", event_type: "PaymentReceived", key: key });
    return;
  }
  await dispatchMarkSettled(work, { id: state.orderId });
  await run.save(state);
}

// the per-context dispatcher fans each event to its reactors / starters, each on a
// `work` of its own: for the system, in the tenant the event was raised in
export function createInProcessDispatcher(db: NodePgDatabase<typeof schema>): DomainEventDispatcher {
  const dispatcher: DomainEventDispatcher = {
    async dispatch(event: Events.DomainEvent, origin: unknown): Promise<void> {
      switch (event.type) {
        case "PaymentReceived": {
          await reacting(db, dispatcher, "PaymentReceived continues fulfillment", origin, (work) => fulfillmentOnPaymentReceived(work, event));
          await reacting(db, dispatcher, "PaymentReceived continues settlement", origin, (work) => settlementOnPaymentReceived(work, event));
          break;
        }
        case "OrderPlaced": {
          await reacting(db, dispatcher, "OrderPlaced starts fulfillment", origin, (work) => fulfillmentStartOrderPlaced(work, event));
          await reacting(db, dispatcher, "OrderPlaced starts settlement", origin, (work) => settlementStartOrderPlaced(work, event));
          break;
        }
        default: break;
      }
    },
  };
  return dispatcher;
}
```
::: end

The other four backends emit a load-or-allocate shape over a backend-mapped saga-state row (a Mediator notification handler on .NET, a dispatcher-routed coroutine on Python, a dispatch method on Java, a `Workflows.<Wf>.On<Event>` module on Phoenix); only the Node handler is excerpted here for length. Per-backend shapes: [`../workflow.md`](../workflow.md) §"Generated code".

A reaction reads the event's declared fields and nothing else about the delivery: there is no `EventMeta`.

### Delivery, retries and dead letters

On a durable channel (`retention: work` / `log`) the event is written to the outbox with the change that raised it, and the HTTP reply does not wait for its listeners (a projection fold, a workflow `on`, an event-started `create`). A failing delivery is retried with backoff under one retry policy, which the model does not write, and then its row parks as a dead letter; one the listener's own rule refuses (a `precondition`, an `invariant`) parks at once ([numbers](../channels.md#retries-on-node)). Delivery is ordered per projection or workflow and per `by` key, across all the events it listens to, and a parked row holds back the later rows of that key: an `on` waits while the `create` of its instance is tried again. Keyless listeners, and different listeners, have no order between them.

A parked delivery is a row of the built-in [`DeadLetter`](10-repositories-and-queries.md#the-built-in-deadletter) aggregate, gated by `policy { read DeadLetter … }` / `write DeadLetter …`. `d.retry()` gives it a fresh attempt budget and the relay delivers it as its original origin; `d.discard()` drops it, and the rows it held back are delivered. A tenant sees only its own dead letters; the delivery of an event with no tenant belongs to none. A delivery with no tenant that a closed tenant refuses can park as that tenant's ([tenancy](../tenancy.md#a-tenant-that-cannot-be-entered)).

## Stateless reactions

A workflow that declares **no state field** keeps no instance: nothing to correlate, nothing to persist, nothing to read back. Its `on(e: Event)` handlers are *stateless reactions* — each event runs the body once, in its own transaction, with no `by`, no `create` starter, no state table, no instance reads and no command route. Statelessness is derived from the absent fields; there is no keyword.

```ddd
workflow ShipOnPlacement {
  on(e: OrderPlaced) { send CreateShipment { orderRef: e.ref, status: "Pending" } }
}
```

::: tabs backend
== node
```ts
// <context>/<workflow>.workflow.ts — no load, no state save, no unrouted outcome
export async function shipOnPlacementOnOrderPlaced(work: Work<StoreCaller>, e: Events.OrderPlaced): Promise<void> {
  await work.join(async (work) => {
    await shipOnPlacementOnOrderPlacedApply(work, e);
  });
}
async function shipOnPlacementOnOrderPlacedApply(work: Work<StoreCaller>, e: Events.OrderPlaced): Promise<void> {
  await dispatchCreateShipment(work, { orderRef: e.ref, status: "Pending" });
}
```
== java
```java
public void onShipOnPlacementOnOrderPlaced(OrderPlaced e) {
    try (var _ = RequestContext.openChild()) {
        ordersBus.send(new CreateShipment(e.ref(), "Pending"));
    }
}
```
::: end

What follows from having no instance:

- `by` on an `on` is refused (`loom.workflow-correlation-required`): there is nothing to correlate.
- A header `requires` (`loom.workflow-gate-not-current-user`), `persistedAs: eventLog` (`loom.workflow-correlation-required`) and `apply(…)` (`loom.workflow-applier-on-non-event-sourced`) are each refused with a message naming what would make the workflow stateful: declare a state field.
- `loom.reactor-without-starter` fires only for a workflow that declares state; an event-triggered `create(e) by …` still needs a correlation field.
- Adding a state field later makes the workflow stateful, and the correlation and starter rules then apply.
- Delivery is the outbox's at-least-once plus the consumer inbox claim for durably delivered events. There is no key, so two events run concurrently with no ordering between them; make the body safe to repeat.
- Like every reactor, a failure after the command committed is logged `reactor_failed` and never changes the command's answer.

## `timerSource` — time as an event source

```
TimerSource: 'timerSource' name=LooseName '{'
    ('for' ':' event=[EventDecl:ContextQualifiedName] ','?)
    ('cron' ':' cron=STRING ','?)? ('every' ':' every=DURATION ','?)?
'}'
```

A `timerSource` is system-scope — the clock twin of `channelSource`: it fires a plain domain `event` on a wall-clock cadence, and workflows react through the **existing** `create(e) by …` / `on(e)` triggers. There is no `schedule` trigger and no new workflow grammar; the cadence lives on the binding, so it is swappable per environment. There is no `docs/scheduling.md` — this section is the reference.

```ddd
context Orders {
  event SweepTick { at: datetime }                    // the tick: the fire time and nothing else
  workflow sweepRun {
    on(t: SweepTick) { … }                            // keyless reaction
  }
}

timerSource sweep { for: SweepTick, cron: "*/5 * * * *" }
```

Gates (`src/language/validators/timer.ts` for the cadence, `src/ir/validate/checks/timer-checks.ts` for the rest):

| Code | Raised when |
|---|---|
| `loom.timer-cadence` | both `cron:` and `every:`, neither, a malformed cron, a cron that never fires (`0 0 30 2 *`), an `every:` under the 1000 ms floor, or an `every:` that is cleanly cron-expressible (`every: 5m` → *write `cron: "*/5 * * * *"`*). `every:` is for what cron can't say: sub-minute, or non-dividing (`7m`, `90m`). |
| `loom.timer-event-shape` | the `for:` event is also emitted by domain logic (**error** — a tick must be infrastructure-emitted only), declares a field other than `at: datetime` (**error** — a tick is listened to without a key), or has no `at: datetime` field (**warning** — the reactor can't read the fire time). |
| `loom.ambiguous-name` | several contexts declare an event of the bare name `for:` writes: name the context, `for: Jobs.SweepTick`. |
| `loom.timer-needs-state` | the owning deployable's platform binds no relational state, or no database-backed deployable owns the event's context. Single-fire across replicas needs a Postgres-backed ledger. |
| `loom.timer-source-unbound` | no workflow reacts to the event (**warning**) — the timer fires into the void. |
| `loom.removed-timer-clause` | an `in:` or `overlap:` clause is written: a timer has neither, and a `cron:` is read in UTC |

Every timer fires once per period across the replicas of its owning deployable and across deployables that share its storage ([D-TIMER-SINGLE-FIRE](../decisions/D-TIMER-SINGLE-FIRE.md)).

A `cron:` timer on node fires one tick per scheduled time across replicas, read in UTC. A poll claims the latest scheduled time by moving the timer's "last fired" mark in `__timer_runs` forward, in the transaction that writes the tick's delivery rows; only the replica that moved the mark raises the tick. After downtime there is one catch-up tick, for the most recent missed time; a timer's first boot records a mark and replays nothing. A tick is then an ordinary event: a listener on a durable channel is retried and parked by the delivery rule, and the timer itself has no retry count. An `at: datetime` field carries the scheduled time.

The timer asks once a second. While a tick is still running (a listener on an `ephemeral` channel runs inside it) later polls return at once, so a slow listener queues nothing: the next poll claims the latest scheduled time only. The first tick does not hold up the start of the app. A changed `cron:` expression is compared with the existing mark, so it can raise one tick for a time before the deployment. A mark ahead of a replica's clock is logged as `timer_emit_failed`: no replica raises anything until that time comes.

On the frozen backends a `cron:` timer runs on the backend's job runner, and these differ from the node promise: the runner retries a failed body by its own count, the tick is not written in one transaction with a mark, and the time zone and missed-run behaviour are the runner's.

An `every:` timer runs in-process. It polls at half the period, and each poll claims the current period in the `__timer` table with one upsert that advances the row only when it is behind. Only the poll that advances it dispatches the tick. On node the period comes from the process clock (the one a test's `advance` moves), and on the other backends from the database clock; the claim only moves forward, so clock skew between replicas cannot fire a period twice. On node the event's time is the clock reading its period was claimed with, so it lies in that period also when the claim answers late. A period is fired at most once: a replica that dies between the claim and the dispatch loses that period's fire. Periods during which no replica ran are skipped, not replayed.

```ts
// scheduler.ts — the every: claim (same statement on every backend)
const claimed = (await db.execute(sql.raw(claimSql))).rows.length > 0;
if (!claimed) return; // another poll — on any replica — already fired this period
await events.dispatch(build());
```

The `cron:` timer, per backend:

::: tabs backend
== node
```ts
// host/scheduler.ts — one claim per scheduled time (platform/scheduler/cron-tick.ts)
const tick = createCronTick(
  "sweep",
  "0 2 * * *",
  (at) => {
    const event: Events.DomainEvent = { type: "SweepTick", at: at };
    return rows.tick("timer_sweep", at, async (tx) =>
      events.recordDurable ? events.recordDurable([event], tx) : [event],
    );
  },
  (event) => events.dispatch(event),
);
await tick();
const handle = setInterval(() => void tick(), 1000);
```
== dotnet
```csharp
// Infrastructure/Scheduling/TimerScheduler.cs — Hangfire recurring job
public async Task ExecuteAsync()
{
    try {
        await _events.DispatchAsync(new SweepTick(DateTime.UtcNow), CancellationToken.None);
        _log.LogInformation("{Event} timer={Timer}", "timer_fired", "sweep");
    } catch (Exception ex) {
        _log.LogError(ex, "{Event} timer={Timer} error={Error}", "timer_emit_failed", "sweep", ex.Message);
        throw; // let Hangfire's automatic retry engage
    }
}
```
== python
```python
# app/host/scheduling.py — procrastinate periodic task
@timer_app.periodic(cron="*/5 * * * *", periodic_id="sweep")
@timer_app.task(queueing_lock="timer:sweep", retry=RetryStrategy(max_attempts=3, exponential_wait=2))
async def _timer_sweep(timestamp: int) -> None:
    async with session_factory() as session, session.begin():
        await make_dispatcher(session).dispatch(SweepTick(at=datetime.now(UTC)))
    log("info", "timer_fired", timer="sweep", boundary=timestamp)
```
== java
```java
// SweepTimerJob.java — JobRunr recurring job
public void execute() {
    try {
        events.publishEvent(new SweepTick(Instant.now()));
        StructuredLog.event("timer_fired", "info", "timer", "sweep");
    } catch (RuntimeException err) {
        StructuredLog.event("timer_emit_failed", "error", "timer", "sweep", "error", String.valueOf(err.getMessage()));
        throw err; // let JobRunr's automatic retry engage
    }
}
```
== elixir
```elixir
# lib/d/scheduler/sweep_worker.ex — Oban worker, `unique` on the boundary = the single-fire ledger
use Oban.Worker, queue: :timers, max_attempts: 3,
  unique: [keys: [:boundary], period: :infinity, states: [:scheduled, :available, :executing, :retryable, :completed, :cancelled, :discarded, :suspended]]

@impl Oban.Worker
def perform(%Oban.Job{args: %{"boundary" => _boundary}}) do
  event = %D.Orders.Events.SweepTick{at: DateTime.utc_now()}
  D.Orders.Dispatcher.dispatch(event)
  Logger.info("timer_fired", event: "timer_fired", timer: @timer_name)
  :ok
end
```
::: end

The tick rides the ordinary in-process dispatcher, so a reactor sees no difference between a timer tick and a domain event. A tick dispatched outside a request has no principal — a realtime relay degrades such an event to a refetch ticket ([Channels](14-apis-storage-resources-channels.md#channel--channelsource)).

### One transaction per row

A reaction is one transaction, whatever it loops over. So a tick's listener that works through many rows has two forms:

```ddd
// One transaction for all rows: one row that fails undoes the others, and the tick is parked.
workflow expiry {
  on(n: NightFell) { for o in Order.all(Open) { send ExpireOrder { id: o.id } } }
}
```

```ddd
// One transaction per row: the listener raises an event for each row, and that event's listener does the work.
event OrderDue { order: Order id }
channel DueOrders { carries: OrderDue  delivery: queue  retention: work }

workflow expiry {
  on(n: NightFell) { for o in Order.all(Open) { emit OrderDue { order: o.id } } }
}
workflow expireOne {
  on(d: OrderDue) { send ExpireOrder { id: d.order } }
}
```

On node the second form records every event in the tick's own transaction and delivers each on its own:

```ts
// sales/expiry.workflow.ts
workflowEvents.push({ type: "OrderDue", order: o.id });
// sales/expire-one.workflow.ts — one delivery, one transaction
export async function expireOneOnOrderDue(work: Work<StoreCaller>, d: Events.OrderDue): Promise<void> {
```

- **Write the first** when the rows belong together: all of them change, or none.
- **Write the second** when each row stands alone. A row that fails (a rule refuses it, or another writer got there first) is retried by itself and then parked. The others are stored. With many rows it also keeps each transaction short.
- The channel makes a parked row a dead letter of the context, which the api lists and retries (`retrySalesDeadLetter`). The retry runs that row alone.
- A row may have changed by the time its event is delivered, so the operation checks it again (`precondition` or `when`).

For one transaction per tenant, see [A job for every tenant](../tenancy.md#a-job-for-every-tenant).

## `apply` — the `persistedAs: eventLog` fold

Mark a workflow `persistedAs: eventLog` and its truth becomes its own event stream (a `<wf>_events` table) instead of a `<Wf>State` row. There, `create` / `on` bodies may only `emit`; each emitted event must be folded by an `apply(param: Event) { body }` block — a pure fold (`:=` / `+=` / `-=`, `let` and `if`), under exactly the rules of an aggregate [applier](06-behavior-and-statements.md#applye-event--the-event-sourcing-fold) (`loom.applier-emits` / `loom.applier-guard` / `loom.applier-impure-call` / `loom.applier-stmt-invalid`). An emitted event with no applier is `loom.workflow-emitted-event-no-applier`; an `apply` on a non-`persistedAs: eventLog` workflow is `loom.workflow-applier-on-non-event-sourced`, a duplicate one `loom.workflow-duplicate-applier`, and any non-`:=` mutation in an `eventSourced` body is `loom.workflow-event-sourced-mutation`.

```ddd
workflow settlement persistedAs: eventLog {
  orderId: Order id
  paid: int = 0

  create(placed: OrderPlaced) by placed.order {
    emit PaymentReceived { order: placed.order, amount: 0 }
  }
  on(pr: PaymentReceived) by pr.order {
    emit Settled { order: pr.order }
  }
  apply(pr: PaymentReceived) { paid := paid + pr.amount }
  apply(s: Settled)         { paid := paid }
}
```

The fold rehydrates instance state from the stream; the `on` reactor folds the existing stream, runs, and appends the new events (filtered to the folded set) before re-dispatching them. A command `create` does the same to the stream its key parameter names; one that emits a folded event with no parameter named like the id field is refused (`loom.workflow-create-correlation-unsupplied`).

::: tabs backend
== node
```ts
// <context>/<workflow>.workflow.ts — fold + the eventSourced on() reactor
type SettlementState = { orderId: Ids.OrderId; paid: number };
function applySettlement(state: SettlementState, ev: Events.DomainEvent): void {
  switch (ev.type) {
    case "PaymentReceived": {
      const pr = ev as Events.PaymentReceived;
      state.paid = state.paid + pr.amount;
      break;
    }
    case "Settled": {
      const s = ev as Events.Settled;
      state.paid = state.paid;
      break;
    }
  }
}
function foldSettlement(key: string, events: Events.DomainEvent[]): SettlementState {
  const state: SettlementState = { orderId: key as Ids.OrderId, paid: 0 };
  for (const ev of events) applySettlement(state, ev);
  return state;
}

export async function settlementOnPaymentReceived(work: Work<StoreCaller>, pr): Promise<void> {
  const workflowEvents: Events.DomainEvent[] = [];
  const key = pr.order;
  const history = await loadSettlementEvents(db, key as string);
  if (history.length === 0) { requestLog().warn({ event: "event_unrouted", workflow: "settlement", … }); return; }
  const state = foldSettlement(key as string, history);
  workflowEvents.push({ type: "Settled", order: pr.order });
  await appendSettlementEvents(db, key as string, workflowEvents.filter((e) => Settlement_FOLDED_EVENTS.has(e.type)));
  for (const ev of workflowEvents) await events.dispatch(ev);
}
```
::: end

A full multi-backend `persistedAs: eventLog` workflow lives in [`test/fixtures/corpus/eventsourced-workflow.ddd`](../../test/fixtures/corpus/eventsourced-workflow.ddd); the appliers compile on every backend's build gate. See [`../workflow.md`](../workflow.md) and [`proposals/workflow-and-applier.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/workflow-and-applier.md).

## `send`

The records `has handlers` writes are named after the operation ([Handler names](../scaffold-macros.md#handler-names)).

A workflow changes aggregates **only** by sending a `command` record to the one handler that catches it (`loom.workflow-changes-aggregate`), and reads through a `query` record the same way. `send Reserve { qty: n }` names a record of the workflow's own context; `send Billing.Charge { amount: n }` names one of another context. `let r = send Reserve { … }` binds the handler's declared result; a result that can be an error (`T or E`) is matched (`loom.workflow-send-result-unmatched`).

Every block of a workflow (`create`, `on(e) by key`) is one transaction: the sends into the workflow's own database, its state write and the outbox rows of its `emit`s commit together, and a failure keeps none of them. There are no steps in `version 1`: `step`, `undo` and `final` belong to a later language version and are refused, and a sequence of stages is written as reactions to events, with compensation as an explicit reaction to the failure event ([`../workflow.md`](../workflow.md#sequences-and-compensation)).

```ddd
workflow PlaceOrder {
  order: Order id
  create(order: Order id, qty: int) {
    let r = send Inventory.Reserve { order: order, qty: qty }
    send Billing.Charge { order: order }
  }
}
```

The rules the compiler checks (`D-WORKFLOW-STEPS`):

- A workflow sends commands and queries; a `commandHandler` or `queryHandler` sends queries only. A command send from a handler, and any send from an operation or another body, is `loom.workflow-send-placement`. Inside a workflow body a send may sit anywhere a statement may: in an `if`, a loop or a match arm too.
- The record is a `command` or `query` of the named context, and the send sets its fields (`loom.workflow-send-record`). Exactly one declaration catches it, and `let r = send` needs that handler to declare a result (`loom.workflow-send-handler`). A query whose handler answers a `paged` envelope is never sent (`loom.workflow-send-handler`). A record whose one catcher is a workflow `create` starts that workflow: the create runs inside the sending block's transaction, and `let w = send StartX { … }` binds the create's declared result, else the started instance's id (its correlation field), else nothing (`loom.workflow-send-handler`).

  ```ddd
  workflow Hold { acct: Account id  create(acct: Account id, n: int) { send Credit { acct: acct, n: n } } }
  workflow Holder {
    create(acct: Account id) {
      let h = send StartHold { acct: acct, n: 3 }   // the started instance's id
      send Credit { acct: h, n: 1 }
    }
  }
  ```
- A sent query runs under the caller's principal (the system principal for event-started work): the producer's `requires`, row rules and `mask unless` apply to it as to its route. `let p = send` types from the producer's declared result, so an aggregate response keeps its mask. The binding is that response record, not the aggregate: calling one of the aggregate's functions on it, reading a field the response leaves out, or passing it to a domain service or function that takes the aggregate is `loom.query-answer-misuse`. Do that in the query's handler and answer the result; a hand-built payload carries what the producer's handler puts in it. Query sends between contexts, and between a context's handlers, form no cycle (`loom.query-send-cycle`). A handler `send` renders on the node backend; a frozen backend refuses it (`loom.target-frozen-unsupported`).

  ```ddd
  context Sales {
    queryHandler QuoteForHandler(q: QuoteFor): Quote {
      let p = send Catalog.ProductInfo { product: q.product }
      return Quote { name: p.name, price: p.price }
    }
  }
  ```

  ```ts
  // node: http/sales-dispatch.ts
  const p = await dispatchProductInfo(work, { product: q.product });
  return ({ name: p.name, price: p.price }) as unknown;
  ```

- A send runs now when the deployable hosts the record's context on the sending context's storage. A send never crosses deployables: another deployable is asked through its api (a `resource … kind: api` call inside a reaction, a durable listener) or told through an event it listens to. A send to another deployable is refused (`loom.workflow-send-outbox-unsupported`); a send to another database of the same deployable is not part of the block's transaction: it runs as one transaction in the target's database and commits there by itself, under a generated effect key whose stored result a re-run of the block returns instead of sending again. A `transactional` workflow cannot hold such a send (`loom.workflow-step-cross-storage`), and the `loom.effect-in-transaction` hint marks it.
- A sent command's `requires` is checked against the workflow's caller, or the system principal in a reaction.

## Rate limits

`rateLimited(n, per: <duration>, by: <key>)` in the header of a `commandHandler`, `queryHandler` or workflow command `create` admits `n` calls per window for one value of `by:`, and answers 429 with `Retry-After` past it. It comes after the `requires` gates. A hand-written (`extern`) handler takes it too: the generated wrapper counts.

The order of an entry is: the gates that read only the request, then the count in its own statement, then the body's transaction. So on `platform: node`:

- a repeat of an `Idempotency-Key` answers the stored result and is not counted again;
- a request that such a gate refuses is not counted;
- a request that fails after its count (a 5xx, a rolled-back body) keeps the count.

```ddd
commandHandler ImportOrders(cmd: Import)
    requires currentUser.role == manager
    rateLimited(5, per: hours(1), by: currentUser.id) {
  …
}
```

```ts
// node
if (!(currentUser.role === "manager")) throw new ForbiddenError(…);
if (__entry) await countCall(db, "Sales.ImportOrders", String(currentUser.id), 5, 3600000);
const __response = await work.join(async (work) => { … });
```

- **What is counted.** Each request, once, where it enters: after every `requires` of the header, so a caller they refuse uses no quota, and ahead of the body's transaction, so a call whose body fails still counts. A handler a workflow reaches with `send` is not counted, because the workflow's own `create` is the entry. That is what `__entry` says: only the route sets it.
- **The window** is `days(n)`, `hours(n)` or `minutes(n)`. Windows are fixed and aligned to the epoch, not sliding, so a caller can use one window's quota at its end and the next one's right after.
- **The key** is one value that is never absent. An optional `by:` is refused, because every caller without it would share one quota. A declaration takes one clause (`loom.rate-limit-invalid`).
- **Where it is kept.** The counters are the `__rate_limit` table of the deployable's own database, so a limit holds across its replicas.
- **Where it may stand.** Anywhere else, and on a `create` an event starts, it is `loom.rate-limit-placement`: an event has no caller to refuse. Node renders it; a frozen backend refuses it (`loom.target-frozen-unsupported`).
- **A clause nothing reaches.** A limit is counted only where a request enters, so a handler reached only by `send` never counts, and neither does an operation no routed handler calls. The clause then does nothing, and `loom.rate-limit-never-counted` warns.

### On an operation or an aggregate

A limit follows its operation, as a `requires` gate does. Every handler a route reaches counts each limited operation its body calls, whether `has handlers` wrote the handler or you did. It counts once per request, even when the body calls the operation in a loop. On an aggregate header the clause is one bucket shared by the public operations, crud's `update` among them; `create` and `destroy` are not operations and are not counted; to limit one, put the clause on its handler. An operation with its own clause uses that one instead.

```ddd
aggregate Report rateLimited(20, per: minutes(1), by: currentUser.id) has crud {
  title: string
  operation export() requires currentUser.role == agent rateLimited(5, per: hours(1), by: currentUser.id) { … }
  operation rename(to: string) { title := to }   // counted in the aggregate's bucket
}
```

```ts
// node, dispatchExportReport
if (!(currentUser.role === "agent")) throw new ForbiddenError(…);
if (__entry) await countCall(db, "Ops.Report.export", String(currentUser.id), 5, 3600000);
const __response = await work.join(async (work) => { … o.export(); … });
```

- **The key** reads only `currentUser`, because the call is counted before the row is loaded. To count by a field of the request, put the clause on the handler.
- **The gates.** A gate that reads the request alone runs before the count. A gate that reads the row, and `when`, run in the body's transaction, after it, so a caller they refuse has used one call.
- **Hand-written handlers.** The compiler cannot see what an `extern` body calls: put the clause on the `extern` handler itself.
<!-- gate: `test/fixtures/corpus/rate-limited.ddd`, `test/ir/rate-limit.test.ts` -->

## `transactional` & isolation

Every workflow block is one transaction, and no keyword asks for it: its state row, the commands it sends into its own database and its durable emits' outbox rows commit together or not at all. A block of a workflow with state holds its transaction from loading the instance, so two requests for one instance, or a request and a reaction, take turns. A block without state and without `transactional:` holds no transaction while it reads: it opens one at the first command it sends, or a short one at its end when it sends none. `transactional` holds the transaction from the body's first read instead, for a check-then-act across rows. It wraps the whole body in one DB transaction (one EF `BeginTransactionAsync` / one Drizzle `db.transaction` / a `@Transactional` method / a session transaction). Its value is a SQL-92 isolation level — `readUncommitted` · `readCommitted` · `repeatableRead` · `serializable` — or `default`, which takes the `isolationLevel:` of the context's state resource, else the connection's own. A `transactional` workflow that sends nothing, emits nothing and writes no state is `loom.transactional-no-effect` (warning).

A command handler is one transaction too, and pins its level with `commandHandler Reserve(cmd: Reserve) isolationLevel: serializable { … }`; without it the state data source's `isolationLevel:` applies. A handler sent from a workflow runs in the block's transaction, so naming a level that transaction does not have is refused (`loom.workflow-send-isolation`). The frozen backends refuse `isolationLevel: …` (`clause:isolation@commandHandler`).

```ddd
workflow transferCredit transactional: serializable {
  create(payer: Customer id, payee: Customer id, amount: int) {
    precondition amount > 0
    send DeductCredit { id: payer, amount: amount }
    send AddCredit { id: payee, amount: amount }
  }
}
```

On node the transaction is the request's own, which the block joins ([One transaction per request](../workflow.md#one-transaction-per-request)).

The isolation level is threaded into each backend's native transaction API, for every transaction the workflow opens — its command `create`s and its reactions alike.

::: tabs backend
== node
```ts
// <context>/<workflow>.workflow.ts — POST /api/workflows/transfer_credit
await work.join(async (work) => {
  if (!(amount > 0)) throw new DomainError("Business rule violated", "precondition");
  await dispatchDeductCredit(work, { id: payer, amount: amount });
  await dispatchAddCredit(work, { id: payee, amount: amount });
}, { isolationLevel: "serializable" });
```
== dotnet
```csharp
// <Context>/Application/Workflows/TransferCreditHandler.cs
await using var tx = await _unitOfWork.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
try
{
    if (!(command.Amount > 0)) throw new DomainException("Invalid value");
    await _sender.Send(new DeductCreditCommand(command.Payer, command.Amount), cancellationToken);
    await _sender.Send(new AddCreditCommand(command.Payee, command.Amount), cancellationToken);
    await tx.CommitAsync(cancellationToken);
}
catch { await tx.RollbackAsync(cancellationToken); throw; }
```
== python
```python
# app/host/workflow_routes.py — POST /api/workflows/transfer_credit
async def transfer_credit_workflow(body: TransferCreditRequest, session: SessionDep) -> Response:
    await session.connection(execution_options={"isolation_level": "SERIALIZABLE"})
    payer = CustomerId(body.payer)
    payee = CustomerId(body.payee)
    amount = body.amount
    if not (amount > 0):
        raise DomainError("Invalid value")
    await send_sales(session, DeductCredit(id=payer, amount=amount))
    await send_sales(session, AddCredit(id=payee, amount=amount))
    return Response(status_code=204)
```
== java
```java
// <context>/application/SalesWorkflows.java
@Transactional(isolation = Isolation.SERIALIZABLE)
public void transferCredit(TransferCreditRequest request) {
    var payer = new CustomerId(request.payer());
    var payee = new CustomerId(request.payee());
    var amount = request.amount();
    if (!(amount > 0)) throw new DomainException("Invalid value");
    salesBus.send(new DeductCredit(payer, amount));
    salesBus.send(new AddCredit(payee, amount));
}
```
::: end

### Two requests that change the same rows

On node a handler that changes two or more loaded rows writes them in the order of their ids, whatever order the body names them in. Two requests that name the same rows in opposite order then wait for each other instead of deadlocking. The rows it creates are inserted first. Their events go out first too, and those of the changed rows follow, each in the body's order.

```ddd
commandHandler Swap(cmd: Swap) {
  let x = Wallet.get(cmd.a)
  let y = Wallet.get(cmd.b)
  x.put(0 - cmd.n)
  y.put(cmd.n)
}
```

```ts
// node — ledger/dispatch.ts
await wallets.saveAll([changedX, changedY]);
```

These can still deadlock:

- a loop that saves a row in each turn;
- a save in the middle of a body;
- one transaction over several sent commands;
- rows of an aggregate with a `unique` key, which keep the body's order because one row may take the value another gives up.

On node, a write that changes a part or a list of a row, or reads one to decide what it does, answers 409 with the code `problem.concurrent-write` when somebody else saved the row since it was loaded, and can be sent again as it is. Any other write stores the plain fields it changed and leaves the rest as it is, so among plain fields the last write wins.

```ddd
aggregate Order has crud {
  title: string
  total: int = 0
  stock: int = 0
  contains lines: Line[]
  entity Line { qty: int }
  operation add(qty: int) { lines += Line { qty: qty }  total := total + qty }  // may answer 409
  operation recount() { total := lines.sum(l => l.qty) }                        // may answer 409
  destroy requires lines.count == 0 { }                                         // may answer 409
  operation rename(title: string) { title := title }                            // last write wins
  operation take() { stock := stock - 1 }                                       // two at once may take one
}
```

```ts
// node — orders/order.repository.ts: `xmin` is the version the row was loaded with
stored = await updateRoot(work, "Shop.Order", order, rowsBelow, plainFields, async (xmin, plain) => …);
```

A counter such as `stock := stock - 1` reads plain fields alone, so it is not guarded: declare `is optimisticallyConcurrent` on its aggregate. A list is a list of value objects, of scalars or of `X id`. The rule holds as well for a stored total such as `total` above, which an operation works out of the parts or counts on beside them: whatever reads or assigns it, or a field an invariant ties to it, may answer 409. And it holds for what a handler or a workflow does to a row after its body read the row's parts, or found the row by a query over a list (`Order.all(Without(c.tag))`). The canonical `update` overwrites a total as it does any plain field.

When Postgres refuses a transaction, because of a deadlock or because it could not be serialized, the request answers 409 with the code `problem.concurrent-write`. Nothing of that transaction is stored and node does not repeat it: the client may send the request again as it is. If the body may already have sent a mail, changed a stored file, queued a job, called another service, run `extern` code or sent a command that committed in another database, the `detail` names that instead of saying that the request can be sent again. An api call to another deployable that answers this 409 is not tried again: it fails the calling body.

<!-- gate: `test/behavioral/save-order.mjs`, `test/behavioral/parallel-appends.mjs`, `test/behavioral/api-call-steps.mjs`, `test/ir/plan/save-order.test.ts` -->

## Resource consumption

`objectStore` / `queue` / `api` / `mailer` resources are *used*, not persisted to. A workflow calls them through an **ambient handle** (the resource name, in scope like `currentUser`) and a closed per-kind verb vocabulary — `objectStore`: `put` / `get` / `list` / `signedUrl` / `delete`; `queue`: `enqueue` / `publish`; `api`: `get` / `post`; `mailer`: `send(to, subject, body)`. The verbs are legal in a **workflow body and a `commandHandler` / `queryHandler` body, and nowhere else** — an aggregate `operation`, an invariant, a `derived`, any `function` (a workflow's included), a handler's `return` value, a repository filter, and a `domainService` operation are all `loom.resource-op-outside-workflow` (only the application-layer render sites have the client in scope; a projection fold is `loom.projection-fold-impure`). They are capability-gated against the bound sourceType (an unknown verb is `loom.resource-verb-invalid`), the deployable hosting the body must list the resource in its `resources:` (else `loom.resource-op-unlisted`), and they are legal inside a transaction; a call whose effect cannot roll back with the DB is named by the advisory `loom.effect-in-transaction` ([`../resources.md`](../resources.md#resource-calls-inside-a-transaction)).

```ddd
resource files { for: Sales, kind: objectStore, use: bucket }

workflow archiveOrder {
  create(target: Order id) {
    let prev = files.get("orders/x")          // objectStore get → json?
    files.put("orders/x", { id: target })     // objectStore put → blob
  }
}
```

The same vendor-neutral verbs lower to idiomatic native clients per backend (`@aws-sdk/client-s3`, `AWSSDK.S3`, `boto3`, `software.amazon.awssdk:s3`), each emitted as a `files$get` / `files_get` / `filesGet` helper the call site awaits.

::: tabs backend
== node
```ts
// <context>/<workflow>.workflow.ts — POST /api/workflows/archive_order
import { files$get, files$put } from "../resources/s3";
// …
const target = Ids.OrderId(body.target);
const prev = (await files$get("orders/x"));
(await files$put("orders/x", ({ id: target })));
```
== python
```python
# app/host/workflow_routes.py
from app.resources.s3 import files_get, files_put
# …
target = OrderId(body.target)
await files_get("orders/x")
await files_put("orders/x", {"id": target})
```
== java
```java
// <context>/application/SalesWorkflows.java
public void archiveOrder(ArchiveOrderRequest request) {
    var target = new OrderId(request.target());
    var prev = S3Resources.filesGet("orders/x");
    S3Resources.filesPut("orders/x", Map.of("id", target));
}
```
::: end

The dev `docker-compose` gains a sidecar per object-store / queue / smtp-mailer storage (MinIO for `s3`, `rabbitmq`, **Mailpit** for `smtp`); deployables with no such resource are byte-identical. See [`../resources.md`](../resources.md) for the kind × verb × backend matrix and interface selection.

A `queryHandler` may read through a resource but not change one: an effect verb, or a port `effect`, there is the error `loom.effect-in-query`. The `loom.effect-in-transaction` hint fires in a `create` and an `on` block as in a command handler: for any effect that runs before the block's commit, whether or not the workflow is `transactional`. A block that writes nothing gets none. A port is called the same way as a resource verb ([Externs](21-externs.md#port-and-adapter)).

`<queue>.stats()` answers `{ depth, consumers }`, and `policy { read <resource> requires … }` gates it and the other read verbs; a gated resource is read from a handler only ([`../resources.md`](../resources.md#reading-a-queues-counters-and-a-stores-keys)).

A raw `api` verb (`get` / `post` over a `storage restApi`) sends and receives JSON, appends its path to the base URL, and fails the body on any non-2xx answer. A mail the mailer refuses or cannot deliver answers 502 `problem.upstream-failed`.

A typed call (`resource … { kind: api, use: <Api> }`) is tried again on a network error, a 5xx or a 429, up to five attempts with the same request; any other 4xx is final. In a workflow `create` or `on` block a mutating typed call also carries an `Idempotency-Key` effect key, `<base>:<resource>.<operation>:<position>`, so a repeat of the body sends the same keys in the same order. The base is made from the message's id and the handler in an event-started block; in a command `create` from the request's `Idempotency-Key`, its caller and the workflow, or a fresh id when the request has none. A `create` started by a `send` takes the sender's key for that send as its base, so a retry of the sender repeats its keys. A call that fails for good fails the body: the transaction rolls back, and a reaction's delivery is retried, then dead-letters.

## Reaching a workflow from elsewhere

- **From a page.** A page starts a workflow through a `WorkflowForm` ([UI primitives](16-ui-walker-primitives.md)) or from an action, `match await <Api>.start<Workflow>(…) { … }` ([Actions](../actions.md#match-await--awaiting-a-remote-command)), whose success arm is the declared result of its `create`, or `Ok`. A `match await` on an *aggregate instance* operation needs the page's route `:id` to identify the record — a paramless page is `loom.instance-effect-needs-route-id`.
- **From a projection.** A `projection` is the passive read-half — state fields plus pure `on(e: Event)` folds over foreign events, `key:` an explicit column, with no command side. It can fold the events a workflow emits; see [Repositories, queries & projections](10-repositories-and-queries.md#projection--the-read-model).
- **From another deployable.** Events leave the process over a `channel` (and its `channelSource` binding). Within ONE deployable no channel is needed — the `on(e: E)` subscribes in-process on its own (**D-PROJECTION-IMPLICIT-SUB**) — [APIs, storage, resources & channels](14-apis-storage-resources-channels.md#channel--channelsource).
