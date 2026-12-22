# 13. Workflows

Context-level orchestration: a `workflow` loads or creates several aggregates, calls their operations, raises orchestration-level events, and (optionally) wraps the lot in one DB transaction. The aggregate stays the single mutation + invariant gate — a workflow only wires those gates together. The body is **members-only**: state fields (`Property`), `create` starters, `on(e: Event)` event reactors, `function` pure helpers, and (for `persistedAs: eventLog` workflows) `apply` folds. A `timerSource` fires an event on a wall-clock cadence into that same `on` / `create … by` surface. Reach for it when a use-case touches more than one aggregate, when you want a saga driven by inbound events, or when ACID across a few aggregates is genuinely the right semantic.

> **Grammar:** `Workflow`, `WorkflowCreateDecl`, `OnDecl`, `Apply`, `FunctionDecl`, `IsolationLevel`, `TimerSource` · **Validators:** `loom.workflow-*`, `loom.transactional-no-effect`, `loom.isolation-requires-transactional`, `loom.effect-in-transaction` (advisory), `loom.effect-in-query` (error), `loom.resource-op-outside-workflow`, `loom.workflow-correlation-required`, `loom.correlation-*`, `loom.workflow-gate-not-current-user`, `loom.timer-*` (`src/ir/validate/checks/workflow-checks.ts` + `timer-checks.ts`, `src/language/validators/timer.ts`) · **Docs:** [`../workflow.md`](../workflow.md), [`../resources.md`](../resources.md)

A workflow shares its context's namespace (a workflow named like an aggregate, value object, enum or event of the context is a `loom.workflow-name-collision`).  Its state table shares the context's schema too: the table name is derived from the declared name (`workflow slaSweep` → `sla_sweeps`), so a workflow whose derived table matches any other persisted table of the context — `aggregate SlaSweep`, an entity part, a materialized projection, a join or value-collection table — is refused as `loom.persisted-table-collision` (the migration would otherwise create the table twice). Bodies reuse the operation [statement vocabulary](06-behavior-and-statements.md) but the validator narrows it to the orchestration subset: factory-`let`, repo-`let`, op-call, `precondition` / `requires`, `emit`, plus `if` / `else` and the workflow-only `for` / `if let`. Mutation forms (`:=` / `+=` / `-=`) are rejected in a workflow body (they belong in an aggregate op) — except inside an `persistedAs: eventLog` workflow's `apply` fold.

> **Output sourcing.** Every tab below is excerpted from one generated tree: `generate system` over a `Sales` context with one deployable per backend (`node` / `dotnet` / `python` / `java` / `elixir`). Tabs are elided, never invented — where a block shows fewer than five backends the others emit the same shape and are left out for length, and a genuine gap is called out in prose.

## `workflow` & state

`workflow Name [persistedAs: eventLog] [transactional[(level)]] { members }`. State fields are plain `Property` members — they carry the workflow instance's own data. A single id-shaped state field is the **correlation field**: it keys saga instances and routes inbound events (see [`on`](#one-event--the-event-reactor)).

```ddd
workflow fulfillment {
  orderId: Order id              // correlation field — keys the saga instance

  create(placed: OrderPlaced) by placed.order { … }
  on(paid: PaymentReceived) by paid.order { … }
}
```

A workflow with no id-shaped state field keeps no instance row, so a command `create` that assigns its state (`workflow Tally { total: int  create(n: int) { total := n } }`) is `loom.workflow-uncorrelated-state-write`, and one that reads it (`precondition total == 0`) is `loom.workflow-uncorrelated-state-read` — declare a correlation field and pass it to the create, or drop the state. A workflow with event consumers but no id-shaped state field is `loom.workflow-correlation-required`; two id-shaped fields is `loom.correlation-field-ambiguous`. An `persistedAs: eventLog` workflow needs exactly one even with no event consumers (only a command `create`), because the correlation field is its event stream's key — both codes apply to it the same way. The correlation field surfaces a read model — each backend emits `GET /api/workflows/<wf>/instances` + `/{id}` returning the instance state (`FulfillmentInstanceResponse { orderId, attempts }`), which clients read to inspect in-flight instances.

### `requires` on the header — the instance-read gate

`workflow Name … requires <expr> { … }` guards **those two reads only**, not the commands. It runs before any instance is loaded, so it may reference `currentUser` and constants and nothing else — an instance field or repository call is `loom.workflow-gate-not-current-user`. To gate a *command*, put a `requires` in the `create` body (or on the entry header), where the instance is bound.

```ddd
workflow fulfillment requires currentUser.role == supervisor {
  orderId: Order id
  attempts: int
  …
}
```

::: tabs backend
== node
```ts
// host/workflows.ts — GET /api/workflows/fulfillment/instances
const currentUser = (httpCtx as unknown as { get(k: "currentUser"): User }).get("currentUser");
if (!(currentUser.role === "supervisor")) throw new ForbiddenError("Forbidden: workflow fulfillment instances");
const rows = await db.select().from(schema.fulfillments);
return httpCtx.json(rows as unknown as z.infer<typeof FulfillmentInstanceListResponse>, 200);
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
    ProblemDetails.problem_response(conn, 403, "Forbidden", "Forbidden: workflow fulfillment instances")
  else
    data = Enum.map(ApiElixir.Repo.all(ApiElixir.Sales.Workflows.FulfillmentState), fn row -> %{orderId: row.order_id, attempts: row.attempts} end)
    json(conn, data)
  end
end
```
::: end

## `create` — starters

`create [name](params) [by <expr>] { body }` is an entry point; the **parameter shape** discriminates the trigger (resolved at lowering, not parse time):

| Form | Trigger | Route |
|---|---|---|
| `create(p1: T1, p2: T2, …)` | implicit command (positional domain params) | `POST /api/workflows/<snake>` |
| `create(c: SomeCommand)` | explicit command (single payload param) | `POST /api/workflows/<snake>` |
| `create(e: SomeEvent) by e.field` | event-triggered starter (single event param + `by`) | in-process dispatch only |

A workflow may declare at most one **unnamed** `create` (`loom.canonical-create-duplicate-workflow`); extra entry points must be named, and no two share a name (`loom.create-name-conflict-workflow`).

There is no workflow `handle name(params) { body }` member: a named command entry is a context-level `commandHandler`, which an `api` `route` addresses as `<Context>.<Name>` ([APIs](14-apis-storage-resources-channels.md#route--the-explicit-transport-binding)). A leftover `handle` is a parse error naming the replacement (see [`workflow.md`](../workflow.md#there-is-no-handle)).

> **Honest gap — only the canonical `create` gets an entry point today.** The unnamed `create` becomes the `POST /api/workflows/<snake>` route on every backend. A **named** command-triggered `create expedite(…)` lowers to IR (`WorkflowIR.creates`) and its repository needs are collected, but no backend emits a route, a command, or any other callable for it (#4094). A named *event*-triggered `create` is dispatcher-routed and does work.

```ddd
workflow placeOrder {
  create(customerId: Customer id, placedAt: datetime) {
    let customer = Customer.get(customerId)        // load (must exist → 404)
    let order = Order.create(                          // factory — saved at exit
      customerId: customerId, status: Draft, placedAt: placedAt
    )
    emit OrderPlaced { order: order.id, at: placedAt }  // workflow-level event
  }
}
```

The handler builds each repository, logs `workflow_started`, runs the body, `save`s in declaration order, drains workflow-level events, and logs `workflow_completed` ([Observability](20-observability-provenance.md)).

**The parameter list is the request contract, so an unread parameter is a lie.** Every param becomes a REQUIRED field of the emitted request schema and is destructured into a local; if the body never reads it, the caller is obliged to send data the system discards. `loom.workflow-param-unused` (a warning) names it. Two parameters are exempt because something other than the body consumes them: the event binding of `create(e: Event) by e.field`, which the header routes on, and the command create's correlation parameter (`create(orderId: Order id)` where `orderId` is a workflow state field), which the runtime uses to load-or-allocate the saga row before the first statement runs. A wholly EMPTY body is not flagged either — that is "not wired yet", not "wired wrong".

::: tabs backend
== node
```ts
// host/workflows.ts — POST /api/workflows/place_order
async (httpCtx) => {
  const body = httpCtx.req.valid("json");
  const customerId = Ids.CustomerId(body.customerId);
  const placedAt = body.placedAt;
  const workflowEvents: Events.DomainEvent[] = [];
  const customers = new CustomerRepository(db, events);
  const orders = new OrderRepository(db, events);
  const customer = await customers.getById(customerId);
  const order = Order.create({ customerId: customerId, status: OrderStatus.Draft, placedAt: placedAt });
  workflowEvents.push({ type: "OrderPlaced", order: order.id, at: placedAt });
  await orders.save(order);
  for (const ev of workflowEvents) await events.dispatch(ev);
  return httpCtx.body(null, 204);
}
```
== dotnet
```csharp
// <Context>/Application/Workflows/PlaceOrderHandler.cs — Mediator command handler
public async ValueTask<Unit> Handle(PlaceOrderCommand command, CancellationToken cancellationToken)
{
    var _workflowEvents = new List<IDomainEvent>();
    var customer = await _customers.GetByIdAsync(command.CustomerId, cancellationToken);
    var order = Order.Create(customerId: command.CustomerId, status: OrderStatus.Draft, placedAt: command.PlacedAt);
    _workflowEvents.Add(new OrderPlaced(Order: order.Id, At: command.PlacedAt));
    await _orders.SaveAsync(order, cancellationToken);
    foreach (var ev in _workflowEvents)
        await _events.DispatchAsync(ev, cancellationToken);
    return Unit.Value;
}
```
== python
```python
# app/host/workflows_routes.py — POST /api/workflows/place_order
async def place_order_workflow(body: PlaceOrderRequest, session: SessionDep) -> Response:
    customer_id = CustomerId(body.customerId)
    placed_at = body.placedAt
    customers = CustomerRepository(session, make_dispatcher(session))
    orders = OrderRepository(session, make_dispatcher(session))
    workflow_events: list[DomainEvent] = []
    customer = await customers.get_by_id(customer_id)
    order = Order.create(customer_id=customer_id, status=OrderStatus.Draft, placed_at=placed_at)
    workflow_events.append(OrderPlaced(order=order.id, at=placed_at))
    await orders.save(order)
    dispatcher = make_dispatcher(session)
    for ev in workflow_events:
        await dispatcher.dispatch(ev)
    return Response(status_code=204)
```
== java
```java
// <context>/application/SalesWorkflows.java — @Service, class-level @Transactional
public void placeOrder(PlaceOrderRequest request) {
    try (var __frame = RequestContext.openChild()) {
        CatalogLog.event("workflow_started", "info", "workflow", "placeOrder");
        var customerId = new CustomerId(request.customerId());
        var placedAt = Instant.parse(request.placedAt());
        var customer = customersRepository.getById(customerId);
        var order = Order.create(customerId, OrderStatus.Draft, placedAt, 0);
        { var __ev = new OrderPlaced(order.id(), placedAt); CatalogLog.event("event_dispatched", "info", "event_type", __ev.getClass().getSimpleName()); }
        ordersRepository.save(order);
        CatalogLog.event("workflow_completed", "info", "workflow", "placeOrder");
    }
}
```
== elixir
```elixir
# lib/api_elixir/sales/workflows/place_order.ex — a `with` chain over the context API
def run(params) when is_map(params) do
  ApiElixir.Platform.RequestContext.with_child_frame(fn ->
  Logger.info("workflow_started", event: "workflow_started", workflow: "placeOrder")
  %{"customerId" => customer_id, "placedAt" => placed_at} = params
  with {:ok, _customer} <- Context.get_customer(customer_id),
       {:ok, order} <- Context.create_order(%{customer_id: customer_id, status: :Draft, placed_at: placed_at, priority: 0}) do
    Phoenix.PubSub.broadcast(ApiElixir.PubSub, "events", %Context.Events.OrderPlaced{order: order.id, at: placed_at})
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
    let account = Account.create(owner: owner, number: number, balance: 0)
    return account.id
  }
}
```

`POST /api/workflows/open_account` → `200 "0192f1c4-…"`. An id crosses as its raw value — the same JSON token the account's own `id` field carries — so the caller can `GET /api/accounts/{id}` with it directly. In a `transactional` workflow the value is computed inside the transaction and answered after it commits; a failing step answers its error and returns nothing.

| Rule | Diagnostic |
|---|---|
| The result type is an `X id`, `string`, `int`, `long` or `bool`, the workflow itself (`return this`, its instance state — a correlated workflow only, `loom.workflow-return-this-uncorrelated`), or an expected failure `T or E` (below).  A value object / decimal / money / datetime result needs a wire projection the route doesn't have yet — return it inside a payload | `loom.workflow-return-type-unsupported` |
| The returned value is assignable to the declared type | `loom.workflow-return-type-mismatch` |
| A `: T` needs a terminal `return`, and a `return` needs a `: T` | `loom.workflow-return-missing` / `loom.workflow-return-untyped` |
| `return` is the last top-level statement (not nested in `if` / `for`, not mid-body) — or, for a `T or E` result, the last statement of every arm of a terminal `match` | `loom.workflow-return-not-last` |
| Only the create the `POST` route serves may declare one — not an event-triggered `create(e: E) by …`, not a named create beside the unnamed one | `loom.workflow-return-no-caller` |
| An `persistedAs: eventLog` workflow's create may only `emit`, so it declares no result | `loom.workflow-return-event-sourced` |

::: tabs backend
== node
```ts
// host/workflows.ts — the 200 is typed from the declared result
responses: { 200: { description: "OK", content: { "application/json": { schema: z.string() } } }, … },
async (httpCtx) => {
  …
  let workflowResult!: string;
  const accounts = new AccountRepository(db, events);
  const account = Account.create({ owner: owner, number: number, balance: 0 });
  await accounts.save(account);
  workflowResult = account.id;
  return httpCtx.json(workflowResult, 200);
}
```
== dotnet
```csharp
// <Context>/Application/Workflows/OpenAccountCommand.cs + the handler returns the value
public sealed record OpenAccountCommand(CustomerId Owner, string Number) : ICommand<AccountId>;
public async ValueTask<AccountId> Handle(OpenAccountCommand command, CancellationToken cancellationToken)
{
    AccountId workflowResult = default!;
    var account = Account.Create(owner: command.Owner, number: command.Number, balance: 0);
    await _accounts.SaveAsync(account, cancellationToken);
    workflowResult = account.Id;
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
# app/host/workflows_routes.py
@router.post("/open_account", status_code=200, operation_id="openAccountWorkflow", …)
async def open_account_workflow(body: OpenAccountRequest, session: SessionDep) -> str:
    …
    account = Account.create(owner=owner, number=number, balance=0)
    await accounts.save(account)
    workflow_result = account.id
    return workflow_result
```
== java
```java
// <context>/application/BankingWorkflows.java — the service returns the wire value
public UUID openAccount(OpenAccountRequest request) {
    …
    var account = Account.create(owner, number, 0);
    accountsRepository.save(account);
    var workflowResult = account.id().value();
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
with {:ok, account} <- Context.create_account(%{owner: owner, number: number, balance: 0}) do
  {:ok, account.id}
end
# lib/d_web/<api>/workflows_controller.ex
def open_account(conn, params), do: respond_result(conn, D.Banking.Workflows.OpenAccount.run(params))
def respond_result(conn, {:ok, result}), do: conn |> put_status(200) |> json(result)
def respond_result(conn, other), do: respond(conn, other)
```
::: end

Elixir's operations return the updated struct rather than mutating in place, so on this path an operation rebinds its receiver (`{:ok, source} <- Context.__apply_withdraw_account(source, …)`) and the save that closes the body rebinds it to the saved row (`{:ok, source} <- Context.__save_account(source)`) — `return source.balance` answers the post-operation value, as on the other four backends. The generated workflow form pages on all six frontends accept a 2xx with or without a body, so a result changes nothing on the UI side.

### Expected failures

A routed command entry point — the workflow `create` the `POST` serves, a `commandHandler`, a `queryHandler` — may declare a result that is an **expected failure**: a union with at least one `error` variant, `T or E`.  Its success variants may be an `X id`, a scalar, a payload record, an aggregate (answered as its `<Agg>Response`) or — on a create — the workflow itself (`return this`, the instance state `GET /workflows/<name>/instances/{id}` serves).  The body answers either from a tail `return` of one variant, or from the arms of its **terminal `match`**: every arm (and the `else`) ends in `return <expr>` or `notFound`.

```ddd
error PaymentDeclined { available: int }
payload Receipt { left: int }

workflow Pay transactional {
  create(account: Account id, amt: int): Receipt or PaymentDeclined {
    emit Attempted { account: account, amt: amt }
    let a = Account.get(account)
    let r = a.withdraw(amt)                       // int or Insufficient
    match r {
      int left => { return Receipt { left: left } }
      Insufficient e => {
        let n = Note.create(text: "declined")
        return PaymentDeclined { available: amt - e.needed }
      }
    }
  }
}
api BankApi has routes(of: Banking) { httpStatus PaymentDeclined -> 409 }
```

The answer is the operation's `or E` translation: a success variant answers **200** with its tagged body (`{"type": "Receipt", "left": 70}`), an error variant answers its `httpStatus` (else the stdlib default) as `application/problem+json` with its fields beside the RFC 7807 members.  The OpenAPI document splits the union exactly as an operation's: 200 → `ReceiptOrPaymentDeclinedSuccess`, 409 → ProblemDetails or `PaymentDeclinedProblem`.

**An error answer rolls the whole command back** (D-FAILURE-MODEL).  The entry point runs in ONE transaction, so the workflow must be declared `transactional`; without the keyword it is refused with `loom.workflow-implicit-transaction`: the aggregates it saved, the saga row, outbox / audit / provenance rows and the error arm's own writes (the `Note` above) are discarded, and no event is dispatched — neither the workflow's `emit`s nor the aggregates' events.  A success commits, then dispatches.

The body answers once, after the `match`: lowering keeps each arm's statements in the statement `match` and answers a value `match` over the same subject, so an arm's `return` may read the arm's binding and the lets declared before the `match`, not a `let` declared inside the arm (`loom.workflow-return-not-last#arm-local-let`; `loom.handler-return-not-last#arm-local-let` on a handler).  A union with no `error` variant stays a transport shape out of place (`loom.union-position`), and an `on(…)` reactor, an event-triggered or named create, and an `persistedAs: eventLog` workflow keep refusing a result.

::: tabs backend
== node
```ts
// host/workflows.ts — POST /api/workflows/pay
let workflowResult!: { type: string } & Record<string, unknown>;
const __rollback = new Error("expected failure");
const __deferred = deferredDispatcher(events);
try {
await db.transaction(async (tx) => {
  const accounts = new AccountRepository(tx, __deferred);
  const notes = new NoteRepository(tx, __deferred);
  workflowEvents.push({ type: "Attempted", account: account, amt: amt });
  const a = await accounts.getById(account);
  const r = a.withdraw(amt);
  switch (r.type) { /* the statement match: the success arm saves `a`, the error arm the Note */ }
  switch (r.type) {
    case "int": { const left = r.value; workflowResult = { type: "Receipt", ...(({ left: left })) }; break; }
    case "Insufficient": { const e = r; workflowResult = { type: "PaymentDeclined", ...(({ available: amt - e.needed })) }; break; }
  }
  if (workflowResult.type === "PaymentDeclined") throw __rollback;
});
} catch (err) {
  if (err !== __rollback) throw err;
}
if (!(workflowResult.type === "PaymentDeclined")) await __deferred.flush();
if (workflowResult.type === "PaymentDeclined") {
  return httpCtx.json({ ...workflowResult, type: "/errors/payment-declined", title: "Payment Declined", status: 409, detail: "Payment Declined", instance: httpCtx.req.path }, 409, { "content-type": "application/problem+json" });
}
for (const ev of workflowEvents) await events.dispatch(ev);
return httpCtx.json(workflowResult as unknown as z.infer<typeof ReceiptOrPaymentDeclinedSuccess>, 200);
```
== dotnet
```csharp
// <Context>/Application/Workflows/PayHandler.cs — answers the Application.EntryResults union
using var __deferral = DomainEventDeferral.Begin();
await using var tx = await _uow.BeginTransactionAsync(cancellationToken);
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
# app/host/workflows_routes.py — the 4xx answer rolls the request's session back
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
for ev in workflow_events:
    await dispatcher.dispatch(ev)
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
if (result instanceof ReceiptOrPaymentDeclinedResponse_PaymentDeclined __e) {
    var problem = ProblemDetail.forStatus(409);
    …
    problem.setProperty("available", __e.available());
    return ResponseEntity.status(409).contentType(MediaType.APPLICATION_PROBLEM_JSON).body(problem);
}
return ResponseEntity.ok(result);
```
== elixir
```elixir
# Workflows.Pay — inside PostCommit.transaction(fn -> Repo.transaction(…) end)
with {:ok, a} <- …,
     r <- Context.withdraw_account(a, %{"amt" => amt}),
     {:ok, _} <- (case Function.identity(r) do … end) do
  (case Function.identity(r) do
     {:ok, %{value: left}} -> {:ok, {"Receipt", %{left: left}}}
     {:error, "Insufficient", e} -> {:error, {:variant, "PaymentDeclined", %{available: amt - e.needed}}}
   end)
end
# commit_result({:error, reason}) rolls the transaction back.

# WorkflowsController
def respond_entry(conn, {:ok, {"Receipt", v}}), do: json(conn, Map.put(v, :type, "Receipt"))
def respond_entry(conn, {:error, {:variant, "PaymentDeclined", data}}),
  do: problem_variant(conn, 409, "/errors/payment-declined", "PaymentDeclined", "Ledger.PaymentDeclined.message", data)
```
::: end

A `commandHandler` / `queryHandler` answers the same way (`commandHandler Charge(account: Account id, amt: int): Account or PaymentDeclined { … match r { int left => { return a } Insufficient e => { return PaymentDeclined { … } } } }` answers `{"type": "Account", "id": …, "owner": …, "balance": …, "version": …}` at 200), and a correlated create may answer its own instance state: `create(account: Account id, amt: int): Hold or PaymentDeclined { holdOf := account … int left => { return this } … }` answers `{"type": "Hold", "holdOf": …, "amount": …}`.  The corpus case `workflow-expected-failure` drives all of it over the wire.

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
| `let r = name.op(args)` / `let r = Svc.op(args)` | The same call, its result bound to `r`. Saved exactly like the statement — except a result with an `error` variant, which must be matched (see [below](#matching-a-mutating-calls-result)). |
| `precondition Expr` / `requires Expr` | Guard → 400 (`DomainError`) / 403 (`ForbiddenError`). |
| `emit Event { … }` | Workflow-level event; a durable one writes its outbox rows in the workflow's commit, the rest drain after it. |

A `commandHandler` / `queryHandler` body draws from the same set, minus own-state assignment: a handler has no state of its own, so `x := …` there is `loom.handler-unrecognised-statement` — change an aggregate through one of its operations (`let o = Order.get(id)` then `o.close()`).

A `queryHandler` body also reads a workflow's running instances: `W.instances()` binds every instance, `W.instance(k)` the one keyed by `k` (its correlation field), with the instance route's 404 when there is none. The handler calls the same reader the `GET /workflows/<w>/instances[/{id}]` routes call, and the workflow's instance gate (`workflow W requires …`) runs first. The read is refused in a `commandHandler` or a workflow body (`loom.instance-read-placement`) and on a workflow that keeps no instance rows (`loom.instance-read-unobservable`).

```ddd
queryHandler FulfillmentAttempts(orderId: Order id): int {
  let all = OrderFulfillment.instances()
  let one = OrderFulfillment.instance(orderId)
  return one.attempts * 10 + all.count
}
```

::: tabs backend
== node
```ts
// <api>/routes.ts — readers exported from host/workflows.ts
const all = await readOrderFulfillmentInstances(db);
const one = await readOrderFulfillmentInstance(db, orderId);
if (!one) throw new AggregateNotFoundError(`OrderFulfillment ${orderId} not found`);
```
== dotnet
```csharp
// <Context>/Application/Handlers/FulfillmentAttemptsHandler.cs
var all = await global::D.Infrastructure.Persistence.FulfillmentWorkflowInstanceReads.ListOrderFulfillmentInstancesAsync(_instanceDb);
var one = await global::D.Infrastructure.Persistence.FulfillmentWorkflowInstanceReads.GetOrderFulfillmentInstanceAsync(_instanceDb, command.OrderId.Value);
if (one is null) throw new AggregateNotFoundException($"OrderFulfillment {command.OrderId.Value} not found");
```
== java
```java
// <context>/application/FulfillmentAttemptsHandler.java — injects FulfillmentWorkflowInstanceReads
var all = workflowInstanceReads.listOrderFulfillmentInstances();
var one = workflowInstanceReads.findOrderFulfillmentInstance(orderId.value())
    .orElseThrow(() -> new AggregateNotFoundException("OrderFulfillment " + orderId.value() + " not found"));
```
== python
```python
# app/<context>/service.py — readers from app/host/workflows_routes.py
all = await read_order_fulfillment_instances(session)
one = await read_order_fulfillment_instance(session, str(order_id))
if one is None:
    raise AggregateNotFoundError(f"OrderFulfillment {order_id} not found")
```
== elixir
```elixir
# lib/d/fulfillment/handlers/fulfillment_attempts.ex — readers in D.Fulfillment.WorkflowInstanceReads
with {:ok, all} <- {:ok, Context.WorkflowInstanceReads.order_fulfillment_instances()},
     {:ok, one} <- (case Context.WorkflowInstanceReads.order_fulfillment_instance(order_id) do
       nil -> {:error, {:not_found, "OrderFulfillment #{order_id} not found"}}
       row -> {:ok, row}
     end) do
```
::: end

A `queryHandler` body reads a folded projection's rows too: `P.all()` binds every row, `P.get(k)` the row keyed by `k`, with the read route's 404 when there is none. The handler calls the reader the `GET /projections/<p>[/{key}]` routes call, so the projection's `requires` gate runs first and a tenant-scoped fold's read scope applies. A handler may return the rows as the projection itself (`: P` or `: P[]`); they go out as the projection's wire shape, the one its read routes serve. The read is refused in a `commandHandler` or a workflow body (`loom.projection-read-placement`). A projection's required field reads as its declared type: the fold seeds every new row.

A query-time projection (computed per read, no `on(e)` folds) is read the same way on the reference backend (`platform: node`): `P.all()` binds the rows of one that answers rows, `P.get()` the one row of a whole-table aggregation, and `P(args).all()` / `P(args).get()` a parameterised one, its arguments typed against the declared parameters (a `string`, `int`, `long`, `bool` or `X id`). The handler calls the reader the derived `GET /projections/<p>` route calls. A read that does not fit the projection (a key, the wrong arity, `all()` over a one-row aggregation) is `loom.projection-read-shape`. A frozen backend refuses the read in a hand-written handler (`loom.target-frozen-unsupported`) and omits the handlers `handlers` writes, serving the slot through its derived route.

```ddd
projection Cheap { from Item where cost < 10 }
queryHandler ListCheap(): Cheap[] { let r = Cheap.all()  return r }
```

```ts
// node — <context>/dispatch.ts
const r = await readQueryCheap(db, events, currentUser);
```

```ddd
queryHandler BoardRow(accountId: Account id): AccountBoard {
  let one = AccountBoard.get(accountId)
  return one
}
```

::: tabs backend
== node
```ts
// <api>/routes.ts — readers and the wire step exported from host/projections.ts
const one = await readAccountBoardRow(db, accountId);
if (!one) throw new AggregateNotFoundError(`AccountBoard ${accountId} not found`);
return httpCtx.json(accountBoardWire(one) as unknown, 200);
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
# app/<context>/service.py — readers from app/host/projections_routes.py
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
with {:ok, one} <- (case Context.ProjectionReads.account_board_row(account_id) do
       nil -> {:error, {:not_found, "AccountBoard #{account_id} not found"}}
       row -> {:ok, row}
     end) do
  {:ok, one}
end
```
::: end

A `let` over a `T?` read, read behind its guard:

```ddd
criterion ByCode(c: string) of Order = this.code == c
workflow Labeller {
  create(c: string) {
    let o = Order.find(ByCode(c))
    let text = o != null ? o.status : "missing"
    let n = Note.create(text: text)
  }
}
```
```ts
// host/workflows.ts (node)
const o = (await orders.runFindAllByByCode(c, { limit: 1 }))[0] ?? null;
const text = o !== null ? o.status : "missing";
const n = Note.create({ text: text });
await notes.save(n);
```

A plain `if` branches on a boolean; each branch saves what it dirtied at its own end:

```ddd
workflow Bump {
  create(x: Prov id) {
    let p = Prov.get(x)
    if p.rank > 0 { p.bump() }
    if p.bumps >= 2 { let n = Note.create(text: "bumped twice") }
  }
}
```
```ts
// host/workflows.ts (node)
const p = await provs.getById(x);
if (p.rank > 0) {
  p.bump();
  await provs.save(p);
}
if (p.bumps >= 2) {
  const n = Note.create({ text: "bumped twice" });
  await notes.save(n);
}
```
```elixir
# lib/d/ranks/workflows/bump.ex — a branch answers the handle it rebound
with {:ok, p} <- Context.get_prov(x),
     {:ok, {p}} <- (
       if p.rank > 0 do
         with {:ok, p} <- Context.bump_prov(p, %{}) do
           {:ok, {p}}
         else
           err -> err
         end
       else
         {:ok, {p}}
       end
     ),
     {:ok, _} <- (
       if p.bumps >= 2 do
         with {:ok, _n} <- Context.create_note(%{text: "bumped twice"}) do
           {:ok, nil}
         else
           err -> err
         end
       else
         {:ok, nil}
       end
     ) do
  {:ok, p}
end
```

.NET, Java and Python render the same `if` / `else` with each branch's saves at its end (`await _provs.SaveAsync(p, cancellationToken);`, `provsRepository.save(p);`, `await provs.save(p)`).  The corpus case `workflow-if` drives `else if`, an `if` in a `for`, a `commandHandler`, an event-triggered starter and an `on` reactor over the wire on every backend.

A loaded aggregate is saved **only if** an operation was invoked on it inside the body; fresh `Agg.create` results always save. See [`../workflow.md`](../workflow.md) §"Save + event drain semantics".

There is no save statement: `Agg.save(x)` (or `insert` / `update` / `add` / `commit`) in a workflow or handler body is `loom.workflow-explicit-save`. `Agg.remove(x)` is the one write a body states; it is the aggregate's `destroy`, so it needs one (`loom.workflow-remove-without-destroy`) and, on node, runs its `requires` gates first.

Which effects a body may have depends on where it sits, not on how a statement is spelled. A `queryHandler` may load, call and return, and nothing else (`loom.query-handler-saves`). A command `create` of a workflow with no id-shaped state field can neither assign nor read that state (`loom.workflow-uncorrelated-state-write` / `loom.workflow-uncorrelated-state-read`). In every body, an aggregate the body mutates must be one a save covers: a mutating call written as a statement, or bound with `let` to the call itself (`let r = a.withdraw(x)`, `let r = Transfer.run(…)` over a `mutating` domain service), is saved; one nested inside a larger expression (`let r = a.withdraw(x) + 1`) is not, and is `loom.workflow-mutation-unsaved`. A factory call is positional or named — `Agg.create(a, b)` and `Agg.create(x: a, y: b)` create and save the same aggregate (the record form `Agg.create({ x: a })` is `loom.create-record-form`), positions binding to the declared `create(…)` parameters in order — with no declared signature, name each argument; an argument list that maps onto no record is `loom.create-args`.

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
queryHandler CountBig(n: int): int { return Item.all(Big(n)).count }
```

```ts
// node — the read is the hoisted `let`, the answer reads off it
const readItems = await items.runFindAllByBig(n);
return httpCtx.json(readItems.length as unknown, 200);
```

A read the statement evaluates only on some paths — inside a lambda, on the right of `&&` / `||` / `??`, in a `?:` branch or in a `match` arm — is not hoisted, because running it ahead of the statement would run it where the source does not (a `get` throws on a miss). It is rejected with `loom.workflow-inline-repository-call`:

```ddd
// rejected — the read runs only when `job.skill` is not empty
precondition job.skill == "" || tech.skills.contains(Asset.get(job.assetId).requiredSkill)

// correct — bind the read first, then reference the binding
let asset = Asset.get(job.assetId)
precondition job.skill == "" || tech.skills.contains(asset.requiredSkill)
```

### Matching a mutating call's result

An operation that answers its `error` variant leaves no trace (D-FAILURE-MODEL), so a body that binds such a call's result — `let r = a.withdraw(amt)` over `withdraw(amt: int): int or Insufficient` — holds a **tentative** change to `a`. It must `match r` in the same body; each arm that is not an `error` variant saves `a` at its end (publishing what it drained, as every save does), and an `error` arm saves nothing for it, so the change and its events are dropped. A `mutating` domain service bound the same way (`let r = Transfer.tryRun(src, dst, amt)`) treats the aggregates it mutates (`src`, `dst`) the same way. A result with no `error` variant (`let n = a.deposit(1)` over `: int`) is saved at the body's exit, like the call statement.

```ddd
workflow Pay {
  create(id: Account id, amt: int) {
    let a = Account.get(id)
    let r = a.withdraw(amt)
    match r {
      int left => { }
      Insufficient e => { notFound }
    }
  }
}
```
```ts
// host/workflows.ts (node)
const a = await accounts.getById(id);
const r = a.withdraw(amt);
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
// LedgerWorkflows.java (java) — a JPA entity is flushed at commit whether or not
// it was saved, so the error arm detaches it first
switch (r) {
    case intOrInsufficient_int leftCarrier -> {
        var left = leftCarrier.value();
        accountsRepository.save(a);
        for (var __e : a.pullEvents()) eventPublisher.publishEvent(__e);
    }
    case intOrInsufficient_Insufficient e -> {
        accountsRepository.discard(a);
        throw new AggregateNotFoundException("Resource not found");
    }
}
```

.NET renders `_accounts.Discard(a);` in the error arm for the same reason (EF Core writes a tracked entity at the next `SaveChanges`); python writes only on a save, as node does. The `Discard` / `discard` repository method exists only for an aggregate some body drops.

`loom.workflow-mutation-result-unmatched` refuses the three shapes that cannot place the save: a result no `match` reads (returning it from a workflow is not supported yet); an `else` arm that covers both a success and an error variant (give one of them arms of its own); and any other change to the same aggregate in that body — another call on it, or creating it there — since that change would be saved outside the match. An elixir deployable refuses the bound form only for a `mutating` domain service (`loom.elixir-bound-mutating-call-unsupported`), which it inlines clause by clause.

## `function` — the private pure helper

`function name(params): T = expr` (or a `{ … }` block) is the aggregate-parity helper member: a private, pure calculation over its **parameters**. Reading the workflow's own state from one is `loom.workflow-function-uses-state` — pass the value in as an argument. Each backend emits it as a workflow-scoped helper (not an inlined expression), and a call to it lowers to `callKind: "workflow-fn"`.

```ddd
workflow fulfil {
  function slaDays(priority: int): int = priority > 5 ? 1 : 5
  create(orderId: Order id) {
    let order = Order.get(orderId)
    order.scheduleShipment(slaDays(order.priority))
  }
}
```

::: tabs backend
== node
```ts
// host/workflows.ts
function fulfilSlaDays(priority: number): number { return priority > 5 ? 1 : 5; }
// …
order.scheduleShipment(fulfilSlaDays(order.priority));
```
== dotnet
```csharp
// <Context>/Application/Workflows/FulfilFunctions.cs
public static int SlaDays(int priority) => priority > 5 ? 1 : 5;
// FulfilHandler.cs
order.ScheduleShipment(FulfilFunctions.SlaDays(order.Priority));
```
== python
```python
# app/host/workflows_routes.py
def fulfil_sla_days(priority: int) -> int:
    return (1 if priority > 5 else 5)
# …
order.schedule_shipment(fulfil_sla_days(order.priority))
```
== java
```java
// <context>/application/CWorkflows.java
private int fulfilSlaDays(int priority) { return priority > 5 ? 1 : 5; }
// …
order.scheduleShipment(this.fulfilSlaDays(order.priority()));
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

`on(param: Event) [by <expr>] { body }` reacts to a fact dispatched from outside the workflow. Routing keys off the correlation field: the `by` expression must yield the correlation field's id type (`loom.correlation-type-mismatch`), or — if `by` is omitted — the event must carry a field named like the correlation field (`loom.correlation-uninferrable`). A `channel` is **not** required: an `on(e: E)` is itself the subscription, and an in-process handler in the same deployable as the emitter is dispatched whether or not a channel carries the event (**D-PROJECTION-IMPLICIT-SUB**). A `channel` is what makes delivery cross-deployable or durable.

```ddd
channel sagaBus { carries: [OrderPlaced, PaymentReceived, Settled] }

workflow fulfillment {
  orderId: Order id
  create(placed: OrderPlaced) by placed.order {
    let order = Order.get(placed.order)
  }
  on(paid: PaymentReceived) by paid.order {        // routed by paid.order
    let order = Order.get(orderId)            // orderId = the loaded instance's correlation
    order.markSettled()
  }
}
```

The reactor lowers to a handler that **loads or allocates** the persisted saga-instance row by correlation key, then runs the body; a missing instance on an `on` reactor drops + logs `event_unrouted`. The per-context in-process dispatcher fans each emitted event to every matching reactor / starter.

::: tabs backend
== node
```ts
// host/workflows.ts — the on() reactor: load instance by correlation, run, save
export async function fulfillmentOnPaymentReceived(
  db: NodePgDatabase<typeof schema>,
  events: DomainEventDispatcher,
  paid: Events.PaymentReceived,
): Promise<void> {
  const __key = paid.order;
  const state = await loadFulfillment(db, __key);
  if (!state) {
    requestLog().warn({ event: "event_unrouted", workflow: "fulfillment", event_type: "PaymentReceived", key: __key });
    return;
  }
  const orders = new OrderRepository(db, events);
  const order = await orders.getById(state.orderId);
  order.markSettled();
  await orders.save(order);
  await saveFulfillment(db, state);
}

// the per-context dispatcher fans each event to its reactors / starters
export function createInProcessDispatcher(db: NodePgDatabase<typeof schema>): DomainEventDispatcher {
  const dispatcher: DomainEventDispatcher = {
    async dispatch(event: Events.DomainEvent): Promise<void> {
      switch (event.type) {
        case "PaymentReceived": {
          await fulfillmentOnPaymentReceived(db, dispatcher, event);
          await settlementOnPaymentReceived(db, dispatcher, event);
          break;
        }
        case "OrderPlaced": {
          await fulfillmentStartOrderPlaced(db, dispatcher, event);
          await settlementStartOrderPlaced(db, dispatcher, event);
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

The other four backends emit the same load-or-allocate shape over a backend-mapped saga-state row (a Mediator notification handler on .NET, a dispatcher-routed coroutine on Python, a dispatch method on Java, a `Workflows.<Wf>.On<Event>` module on Phoenix); only the Node handler is excerpted here for length. Per-backend shapes: [`../workflow.md`](../workflow.md) §"Generated code".

## Stateless reactions

A workflow that declares **no state field** keeps no instance: nothing to correlate, nothing to persist, nothing to read back. Its `on(e: Event)` handlers are *stateless reactions* — each event runs the body once, in its own transaction, with no `by`, no `create` starter, no state table, no instance reads and no command route. Statelessness is derived from the absent fields; there is no keyword.

```ddd
workflow ShipOnPlacement {
  on(e: OrderPlaced) { let s = Shipment.create(orderRef: e.ref, status: "Pending") }
}
```

::: tabs backend
== node
```ts
// host/workflows.ts — no load, no state save, no unrouted outcome
export async function shipOnPlacementOnOrderPlaced(db, events, e: Events.OrderPlaced): Promise<void> {
  const __deferred = deferredDispatcher(events);
  await db.transaction(async (__tx) => {
    await shipOnPlacementOnOrderPlacedApply(__tx, __deferred, e);
  });
  await __deferred.flush();
}
async function shipOnPlacementOnOrderPlacedApply(db, events, e: Events.OrderPlaced): Promise<void> {
  const shipments = new ShipmentRepository(db, events);
  const s = Shipment.create({ orderRef: e.ref, status: "Pending" });
  await shipments.save(s);
}
```
== java
```java
public void onShipOnPlacementOnOrderPlaced(OrderPlaced e) {
    try (var _ = RequestContext.openChild()) {
        var s = Shipment.create(e.ref(), "Pending");
        shipmentsRepository.save(s);
        for (var __e : s.pullEvents()) events.publishEvent(__e);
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
    ('for' ':' event=[EventDecl:ID] ','?)
    ('cron' ':' cron=STRING ','?)? ('every' ':' every=DURATION ','?)?
    ('in' ':' timezone=STRING ','?)? ('overlap' ':' overlap?='allow' ','?)?
'}'
```

A `timerSource` is system-scope — the clock twin of `channelSource`: it fires a plain domain `event` on a wall-clock cadence, and workflows react through the **existing** `create(e) by …` / `on(e)` triggers. There is no `schedule` trigger and no new workflow grammar; the cadence lives on the binding, so it is swappable per environment. There is no `docs/scheduling.md` — this section is the reference.

```ddd
context Orders {
  event SweepTick { sweep: Sweep id, at: datetime }   // the tick: a fact carrying the fire time
  channel Ticks { carries: SweepTick }
  workflow sweepRun {
    sweep: Sweep id
    create(t: SweepTick) by t.sweep { … }             // ordinary event-triggered starter
  }
}

timerSource sweep { for: SweepTick, cron: "*/5 * * * *" }
```

Gates (`src/language/validators/timer.ts` for the cadence, `src/ir/validate/checks/timer-checks.ts` for the rest):

| Code | Raised when |
|---|---|
| `loom.timer-cadence` | both `cron:` and `every:`, neither, a malformed cron, an `every:` under the 1000 ms floor, or an `every:` that is cleanly cron-expressible (`every: 5m` → *write `cron: "*/5 * * * *"`*). `every:` is for what cron can't say: sub-minute, or non-dividing (`7m`, `90m`). |
| `loom.timer-event-shape` | the `for:` event is also emitted by domain logic (**error** — a tick must be infrastructure-emitted only), or it has no `at: datetime` field (**warning** — the reactor can't read the fire time). |
| `loom.timer-needs-state` | the owning deployable's platform binds no relational state, or no database-backed deployable owns the event's context. Single-fire across replicas needs a Postgres-backed ledger. |
| `loom.timer-source-unbound` | no workflow reacts to the event (**warning**) — the timer fires into the void. |
| `loom.reserved-not-emitted` | `in: "<tz>"` or `overlap: allow` is written (**error**). Both parse, but no emitter reads either — cron is evaluated in the container's clock, an `every:` timer skips a poll while its previous run is still going, and a `cron:` timer's overlap behaviour is its job runner's — so the model is refused rather than built with a clause it would ignore. |

Every timer fires once per period across the replicas of its owning deployable and across deployables that share its storage ([D-TIMER-SINGLE-FIRE](../decisions/D-TIMER-SINGLE-FIRE.md)).

A `cron:` timer runs on its backend's durable job runner. Single-fire across replicas, automatic retry and missed-boundary catch-up come from the runner, not from Loom.

An `every:` timer runs in-process. It polls at half the period, and each poll claims the current period in the `__timer` table with one upsert that advances the row only when it is behind. Only the poll that advances it dispatches the tick. The period comes from the database clock, so clock skew between replicas does not matter. A period is fired at most once: a replica that dies between the claim and the dispatch loses that period's fire. Periods during which no replica ran are skipped, not replayed.

```ts
// scheduler.ts — the every: claim (same statement on every backend)
const claimed = (await db.execute(sql.raw(claimSql))).rows.length > 0;
if (!claimed) return; // another poll — on any replica — already fired this period
await events.dispatch(build());
```

The `cron:` runners, per backend:

::: tabs backend
== node
```ts
// scheduler.ts — pg-boss recurring job (+ a _timer_runs catch-up ledger)
const queue = "timer_nightly";
await boss.createQueue(queue);
await boss.work(queue, async () => {
  await events.dispatch({ type: "SweepTick", order: Ids.newOrderId(), at: new Date() });
  baseLogger.info({ event: "timer_fired", timer: "nightly" });
});
await boss.schedule(queue, "0 2 * * *", {}, { retryLimit: 3, retryBackoff: true });
```
== dotnet
```csharp
// Infrastructure/Scheduling/TimerScheduler.cs — Hangfire recurring job
public async Task ExecuteAsync()
{
    try {
        await _events.DispatchAsync(new SweepTick(SweepId.New(), DateTime.UtcNow), CancellationToken.None);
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
        await make_dispatcher(session).dispatch(SweepTick(sweep=new_sweep_id(), at=datetime.now(UTC)))
    log("info", "timer_fired", timer="sweep", boundary=timestamp)
```
== java
```java
// SweepTimerJob.java — JobRunr recurring job
public void execute() {
    try {
        events.publishEvent(new SweepTick(SweepId.newId(), Instant.now()));
        CatalogLog.event("timer_fired", "info", "timer", "sweep");
    } catch (RuntimeException err) {
        CatalogLog.event("timer_emit_failed", "error", "timer", "sweep", "error", String.valueOf(err.getMessage()));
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
  event = %D.Orders.Events.SweepTick{sweep: UUIDv7.generate(), at: DateTime.utc_now()}
  D.Orders.Dispatcher.dispatch(event)
  Logger.info("timer_fired", event: "timer_fired", timer: @timer_name)
  :ok
end
```
::: end

The tick rides the ordinary in-process dispatcher, so a reactor sees no difference between a timer tick and a domain event. A tick dispatched outside a request has no principal — a realtime relay degrades such an event to a refetch ticket ([Channels](14-apis-storage-resources-channels.md#channel--channelsource)).

## `apply` — the `persistedAs: eventLog` fold

Mark a workflow `persistedAs: eventLog` and its truth becomes its own event stream (a `<wf>_events` table) instead of a `<Wf>State` row. There, `create` / `on` bodies may only `emit`; each emitted event must be folded by an `apply(param: Event) { body }` block — a pure fold (`:=` / `+=` / `-=`, `let` and `if`), under exactly the rules of an aggregate [applier](06-behavior-and-statements.md#applye-event--the-event-sourcing-fold) (`loom.applier-emits` / `loom.applier-guard` / `loom.applier-impure-call` / `loom.applier-stmt-invalid`). An emitted event with no applier is `loom.workflow-emitted-event-no-applier`; an `apply` on a non-`persistedAs: eventLog` workflow is `loom.workflow-applier-on-non-event-sourced`, a duplicate one `loom.workflow-duplicate-applier`, and any non-`:=` mutation in an `eventSourced` body is `loom.workflow-event-sourced-mutation`.

```ddd
workflow settlement persistedAs: eventLog {
  orderId: Order id
  paid: int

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

The fold rehydrates instance state from the stream; the `on` reactor folds the existing stream, runs, and appends the new events (filtered to the folded set) before re-dispatching them.

::: tabs backend
== node
```ts
// host/workflows.ts — fold + the eventSourced on() reactor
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

export async function settlementOnPaymentReceived(db, events, pr): Promise<void> {
  const workflowEvents: Events.DomainEvent[] = [];
  const __key = pr.order;
  const __stream = await loadSettlementEvents(db, __key as string);
  if (__stream.length === 0) { requestLog().warn({ event: "event_unrouted", workflow: "settlement", … }); return; }
  const state = foldSettlement(__key as string, __stream);
  workflowEvents.push({ type: "Settled", order: pr.order });
  await appendSettlementEvents(db, __key as string, workflowEvents.filter((e) => Settlement_FOLDED_EVENTS.has(e.type)));
  for (const ev of workflowEvents) await events.dispatch(ev);
}
```
::: end

A full multi-backend `persistedAs: eventLog` workflow lives in [`test/fixtures/corpus/eventsourced-workflow.ddd`](../../test/fixtures/corpus/eventsourced-workflow.ddd); the appliers compile on every backend's build gate. See [`../workflow.md`](../workflow.md) and [`proposals/workflow-and-applier.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/workflow-and-applier.md).

## Rate limits

`rateLimited(n, per: <duration>, by: <key>)` in a header gate admits `n` calls per window for one value of `by:`, and answers 429 with `Retry-After` past it. It stands in the gate of a `commandHandler`, `queryHandler` or command `create`, alone or joined by `&&` (`loom.rate-limit-placement`). The window is `days(n)`, `hours(n)` or `minutes(n)`; `by:` is required (`loom.rate-limit-invalid`).

```ddd
commandHandler ImportOrders(cmd: Import)
    requires currentUser.role == manager && rateLimited(5, per: hours(1), by: currentUser.id) {
  …
}
```

```ts
// node
if (!(currentUser.role === "manager")) throw new ForbiddenError(…);
await takeRateLimit(db, "Sales.ImportOrders", String(currentUser.id), 5, 3600000);
const __response = await db.transaction(async (tx) => { … });
```

The order is fixed: every other gate first, so a caller they refuse uses no quota, then the count, then the body in its transaction, so a body that fails still counts. Windows are fixed and aligned to the epoch. The counter is the deployable's `_rate_limit` table, so a limit holds across replicas. A handler reached by a `send` is counted too, on the sender's transaction, so a sender that rolls back refunds it. Node renders it; a frozen backend refuses it (`loom.target-frozen-unsupported`).

## `send`

A workflow changes aggregates by **sending** a `command` record to the one handler that catches it, and reads through a `query` record the same way. `send Reserve { qty: n }` names a record of the workflow's own context; `send Billing.Charge { amount: n }` names one of another context. `let r = send Reserve { … }` binds the handler's declared result; a result that can be an error (`T or E`) is matched (`loom.workflow-send-result-unmatched`).

Every block of a workflow (`create`, `on(e) by key`, `on(cmd) by key`) is one transaction: the sends into the workflow's own database, its state write and the outbox rows of its `emit`s commit together, and a failure keeps none of them. There are no steps in `version 1`: `step`, `undo` and `final` belong to a later language version and are refused, and a sequence of stages is written as reactions to events, with compensation as an explicit reaction to the failure event ([`../workflow.md`](../workflow.md#sequences-and-compensation)).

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
- A sent query runs under the caller's principal (the system principal for event-started work): the producer's `requires`, row rules and `mask unless` apply to it as to its route. `let p = send` types from the producer's declared result, so an aggregate response keeps its mask; a hand-built payload carries what the producer's handler puts in it. Query sends between contexts, and between a context's handlers, form no cycle (`loom.query-send-cycle`). A handler `send` renders on the node backend; a frozen backend refuses it (`loom.target-frozen-unsupported`).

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
  const p = (await dispatchProductInfo(db, events, { product: q.product })) as unknown as { name: string; price: number };
  return ({ name: p.name, price: p.price }) as unknown;
  ```

- A send runs now when the deployable hosts the record's context on the sending context's storage. A send never crosses deployables: another deployable is asked through its api (a `resource … kind: api` call inside a reaction, a durable listener) or told through an event it listens to. A send to another deployable is refused (`loom.workflow-send-outbox-unsupported`); a send to another database of the same deployable is not part of the block's transaction: it runs as one transaction in the target's database and commits there by itself, under a generated effect key whose stored result a re-run of the block returns instead of sending again. A `transactional` workflow cannot hold such a send (`loom.workflow-step-cross-storage`), and the `loom.effect-in-transaction` hint marks it.
- A sent command's `requires` is checked against the workflow's caller, or the system principal in a reaction.

## `transactional` & isolation

A workflow body writes once, at its end: its state row, every aggregate change and its durable emits' outbox rows commit together in one short transaction, and a failure anywhere before it keeps nothing of the body's own. `transactional` holds that transaction from the body's first read instead. A workflow whose `create` answers an expected failure (`T or E`), re-checks a held row's write scope or sends a command (a `query` send commits nothing and needs none) needs that, and without the keyword is refused with `loom.workflow-implicit-transaction`. A bare `transactional` keyword wraps the body, all saves, and the workflow-event drain in one DB transaction (one EF `BeginTransactionAsync` / one Drizzle `db.transaction` / a `@Transactional` method / a session transaction). It accepts an optional SQL-92 isolation level — `readUncommitted` · `readCommitted` · `repeatableRead` · `serializable` — emitted explicitly only when supplied; bare `transactional` keeps the connection default. A `transactional` workflow that mutates nothing is `loom.transactional-no-effect` (warning); an isolation level outside the keyword is `loom.isolation-requires-transactional`.

```ddd
workflow transferCredit transactional(serializable) {
  create(payer: Customer id, payee: Customer id, amount: int) {
    precondition amount > 0
    let srcCust = Customer.get(payer)
    let dstCust = Customer.get(payee)
    srcCust.deductCredit(amount)
    dstCust.addCredit(amount)
  }
}
```

The isolation level is threaded into each backend's native transaction API, for every transaction the workflow opens — its command `create`s and its reactions alike.

::: tabs backend
== node
```ts
// host/workflows.ts — POST /api/workflows/transfer_credit
await db.transaction(async (tx) => {
  const customers = new CustomerRepository(tx, events);
  if (!(amount > 0)) throw new DomainError("Invalid value");
  const srcCust = await customers.getById(payer);
  const dstCust = await customers.getById(payee);
  srcCust.deductCredit(amount);
  dstCust.addCredit(amount);
  await customers.save(srcCust);
  await customers.save(dstCust);
}, { isolationLevel: "serializable" });
```
== dotnet
```csharp
// <Context>/Application/Workflows/TransferCreditHandler.cs
await using var tx = await _uow.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
try
{
    if (!(command.Amount > 0)) throw new DomainException("Invalid value");
    var srcCust = await _customers.GetByIdAsync(command.Payer, cancellationToken)
        ?? throw new AggregateNotFoundException($"Customer {command.Payer} not found");
    var dstCust = await _customers.GetByIdAsync(command.Payee, cancellationToken)
        ?? throw new AggregateNotFoundException($"Customer {command.Payee} not found");
    srcCust.DeductCredit(command.Amount);
    dstCust.AddCredit(command.Amount);
    await _customers.SaveAsync(srcCust, cancellationToken);
    await _customers.SaveAsync(dstCust, cancellationToken);
    await tx.CommitAsync(cancellationToken);
}
catch { await tx.RollbackAsync(cancellationToken); throw; }
```
== python
```python
# app/host/workflows_routes.py — POST /api/workflows/transfer_credit
async def transfer_credit_workflow(body: TransferCreditRequest, session: SessionDep) -> Response:
    await session.connection(execution_options={"isolation_level": "SERIALIZABLE"})
    payer = CustomerId(body.payer)
    payee = CustomerId(body.payee)
    amount = body.amount
    customers = CustomerRepository(session, make_dispatcher(session))
    if not (amount > 0):
        raise DomainError("Invalid value")
    src_cust = await customers.get_by_id(payer)
    dst_cust = await customers.get_by_id(payee)
    src_cust.deduct_credit(amount)
    dst_cust.add_credit(amount)
    await customers.save(src_cust)
    await customers.save(dst_cust)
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
    var srcCust = customersRepository.getById(payer);
    var dstCust = customersRepository.getById(payee);
    srcCust.deductCredit(amount);
    dstCust.addCredit(amount);
    customersRepository.save(srcCust);
    customersRepository.save(dstCust);
}
```
::: end

## Resource consumption

`objectStore` / `queue` / `api` / `mailer` resources are *used*, not persisted to. A workflow calls them through an **ambient handle** (the resource name, in scope like `currentUser`) and a closed per-kind verb vocabulary — `objectStore`: `put` / `get` / `list` / `signedUrl` / `delete`; `queue`: `enqueue` / `publish`; `api`: `get` / `post`; `mailer`: `send(to, subject, body)`. The verbs are legal in a **workflow body and a `commandHandler` / `queryHandler` body, and nowhere else** — an aggregate `operation`, an invariant, a `derived`, any `function` (a workflow's included), a handler's `return` value, a repository filter, and a `domainService` operation are all `loom.resource-op-outside-workflow` (only the application-layer render sites have the client in scope; a projection fold is `loom.projection-fold-impure`). They are capability-gated against the bound sourceType (an unknown verb is `loom.resource-verb-invalid`) and legal inside a transaction; a call whose effect cannot roll back with the DB is named by the advisory `loom.effect-in-transaction` ([`../resources.md`](../resources.md#resource-calls-inside-a-transaction)).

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
// host/workflows.ts — POST /api/workflows/archive_order
import { files$get, files$put } from "../resources/s3";
// …
const target = Ids.OrderId(body.target);
const prev = (await files$get("orders/x"));
(await files$put("orders/x", ({ id: target })));
```
== python
```python
# app/host/workflows_routes.py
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

## Reaching a workflow from elsewhere

- **From a page.** A page drives a workflow through `WorkflowForm` / an `action` body ([UI primitives](16-ui-walker-primitives.md)); a `match await` on an *aggregate instance* operation needs the page's route `:id` to identify the record — a paramless page is `loom.instance-effect-needs-route-id`.
- **From a projection.** A `projection` is the passive read-half — state fields plus pure `on(e: Event)` folds over foreign events, `keyed by` an explicit column, with no command side. It can fold the events a workflow emits; see [Repositories, queries & projections](10-repositories-and-queries.md#projection--the-read-model).
- **From another deployable.** Events leave the process over a `channel` (and its `channelSource` binding). Within ONE deployable no channel is needed — the `on(e: E)` subscribes in-process on its own (**D-PROJECTION-IMPLICIT-SUB**) — [APIs, storage, resources & channels](14-apis-storage-resources-channels.md#channel--channelsource).
