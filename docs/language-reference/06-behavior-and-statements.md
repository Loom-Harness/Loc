# 6. Behavior & statements

How an aggregate changes state: the four action members — `operation` (a mutating method), `create` / `destroy` (lifecycle factory / terminator), and the event-sourcing `apply` fold — plus the statement vocabulary their bodies share (`precondition`, `requires`, `let`, `emit`, `return`, the assignment family `:=` / `+=` / `-=`, and the effect-form `match`). The same statements also fill a page `action` and an application-layer `commandHandler` / `queryHandler`. Reach for it when you need a domain method that validates, mutates, raises an event, or returns a typed outcome.

> **Grammar:** `Operation`, `Create`, `Destroy`, `Apply`, `CommandHandler` / `QueryHandler`, `Statement` (`PreconditionStmt`, `RequiresStmt`, `LetStmt`, `EmitStmt` / `EmitField`, `ReturnStmt`, `AssignOrCallStmt` / `LValue`, `MatchStmt` / `VariantStmtArm`, `IfStmt`; `ForStmt` / `IfLetStmt` are workflow-body only — see [Workflows](13-workflows.md)) · **Validators:** `loom.this-id-in-create`, `loom.extern-body-not-precondition`, `loom.lifecycle-body-dropped` / `loom.create-param-not-a-field` / `loom.create-param-required-omitted` / `loom.named-lifecycle-dropped` / `loom.lifecycle-guard-unreadable` / `loom.target-unsupported#lifecycle-guard-event-sourced`, `loom.applier-*` / `loom.emitted-event-*`, `loom.repository-access-outside-workflow`, `loom.when-references-op-param` / `loom.unmapped-error-status`, `loom.missing-effect-marker` / `loom.effect-in-lambda` / `loom.match-await-*` / `loom.instance-effect-needs-route-id` / `loom.if-stmt-page-body-unsupported`, `loom.handler-*` / `loom.query-handler-saves` / `loom.command-handler-multi-aggregate` (`src/language/validators/statements.ts`, `handlers.ts`; `src/ir/validate/checks/structural-checks.ts`, `system-checks.ts`, `api-checks.ts`, `ui-checks.ts`) · **Lowering:** [`src/ir/lower/lower-stmt.ts`](../../src/ir/lower/lower-stmt.ts), `lower-members.ts`, `lower-workflow.ts` (handler bodies); shared dispatch in [`_stmt/target.ts`](../../src/generator/_stmt/target.ts) · **Docs:** [the callable modifier surface](#the-callable-modifier-surface), [`../actions.md`](../actions.md), [`../workflow.md`](../workflow.md), [`../auth.md`](../auth.md)

Every aggregate body lowers through one shared `lowerStatement`, so an `operation`, a `create`, a `destroy`, and an `apply` all draw from the same statement set; the **kind tag** (not the body syntax) carries the lifecycle asymmetry. The lowered `StmtIR` has **12 kinds** — `precondition`, `requires`, `let`, `assign`, `add`, `remove`, `emit`, `call`, `expression`, `if`, `return`, `variant-match` — and `src/generator/_stmt/target.ts` owns the dispatch once; each backend's `render-stmt.ts` is a leaf table. Every tab below was generated from one scratch system with one deployable per backend (`node bin/cli.js generate system … -o out`) and excerpted; statements are separated by newlines (there is no `;` statement separator). The C# tabs are excerpted one step further than the rest: the .NET emitter weaves a C#10 `#line (a,b)-(c,d) "…ddd"` directive ahead of each mapped statement of a named operation (`weaveLineDirectives`, `src/generator/dotnet/emit/entity.ts`), so a debugger steps the `.ddd` source; those directives are elided here.

## Statement forms

| Statement | Section |
|---|---|
| `precondition [name:] e`, `requires e` (handler / workflow body, after a binding) | [Guards](#guards--requires-403-vs-when-409-vs-precondition-422) |
| `let x = e`, `let x: T = e`, `emit E { … }` | [`let` & `emit`](#let--emit) |
| `lhs := e`, `n += v`, `n -= v`, `coll += v`, `coll -= v` | [Assignment](#assignment-----) |
| `helper(args)`, `this.op(args)` (a `function` or `private operation` of the aggregate) | [`operation`](#operation--a-mutating-method) |
| `return e` | [`return`](#return--the-exception-less-outcome); in a workflow `create(…): T`, [returning a result](../workflow.md#returning-a-result--create-t) |
| `fail E { … }`, `notFound` | [`fail`](#fail--the-declared-error), [`notFound`](#notfound--the-not-found-answer) |
| `match x { … }`, `if c { … }` | [`match`](#match--the-statement-form), [`if`](#if--the-boolean-branch) |
| `for x in xs { … }` | [`for`](#for--a-loop-over-a-list) |
| `if let x = … { … }` (workflow / handler bodies) | [`if let`](#if-let--workflow-bodies-only) |

## `operation` — a mutating method

`[private | internal] operation name(params) [: ReturnType] [extern] [requires Gate] [when Guard] { body }`. A public method on the aggregate root that mutates `this`; `private operation` keeps it off the HTTP surface (callable only from another op via a bare `name(args)` call). The body runs, then the framework asserts invariants on the way out. The body's `{` ends a gate, so a ternary, `match`, lambda or `Name { … }` inside `requires` or `when` goes in parentheses.

Who may call one has three levels:

| Written | Its own aggregate | Workflows, listeners, timers, handlers | Requests |
|---|---|---|---|
| `operation x()` | ✓ | ✓ | ✓ |
| `internal operation x()` | ✓ | ✓ | ✗ |
| `private operation x()` | ✓ | ✗ | ✗ |

An `internal` operation is one no client may start: marking an order paid, which only the payment listener does.

```ddd
aggregate Order is optimisticallyConcurrent {
  status: Status = Open
  internal operation markPaid(at: string) requires currentUser.isSystem { status := Paid }
}
workflow settling {
  on(e: Settled) { send MarkPaid { id: e.order, at: e.at } }
}
```

A `create` and a `destroy` take the word too: `internal create(code: string)` and `internal destroy { }` make a row only the context itself creates or removes. The api serves no `POST` or `DELETE` for it, and the scaffolded pages offer neither.

`has handlers` writes its command and handler like any other's, so it can be sent, and its gates are judged for whoever runs it. `has routes` writes no route and no permission query for it, and it is in neither the OpenAPI document nor the frontend contract. A hand-written route (`loom.route-send-record`), a page call (`loom.api-call-unknown-operation`) and an api test (`loom.e2e-unknown-operation`) that name it are errors. To expose one on purpose, write a `commandHandler` of your own that calls it, with its own `requires`, and route that. The handler that `unfold` writes out of `has handlers` is yours from then on, and routing it exposes what it forwards to: `has routes` still writes no route for it, but a hand-written one compiles. `internal` takes no `rateLimited`, since that counts requests. The frozen targets refuse it (`loom.target-frozen-unsupported`).

What a field's `mask unless`, a `unique` key and a part-typed parameter ask of an operation, they ask of an `internal` one too: a handler you route may call it and answer its caller with what it returns or refuses.

```ddd
context Orders has handlers {
  enum Status { Draft, Placed, Done }
  event OrderConfirmed { order: Order id, at: datetime }

  aggregate Order is optimisticallyConcurrent {
    qty: int
    status: Status
    contains lines: Line[]

    function isMutable(): bool = status == Status.Draft

    private operation recompute() {
      qty := qty + 0
    }

    operation confirm() when status == Status.Draft {
      precondition isMutable()
      recompute()
      precondition lines.count > 0
      status := Status.Placed
      emit OrderConfirmed { order: id, at: now() }
    }

    entity Line { amount: money }
  }
}
```

The body becomes a method whose statements emit in order, opened by the `when` gate and capped by the invariant assertion.

::: tabs backend
== node
```ts
// <context>/order.ts
private recompute(): void {
  this._qty = this._qty + 0;
  this._assertInvariants();
}
public confirm(): void {
  if (this._status !== Status.Draft) throw new DisallowedError("operation 'confirm' is not allowed in the current state of Order (when status == Status.Draft).");
  if (!this.isMutable()) throw new DomainError("Business rule violated");
  this.recompute();
  if (!(this._lines.length > 0)) throw new DomainError("Business rule violated");
  this._status = Status.Placed;
  this._events.push({ type: "OrderConfirmed", order: this._id, at: new Date() });
  this._assertInvariants();
}
```
== dotnet
```csharp
// <Context>/Domain/Orders/Order.cs
public void Confirm()
{
    if (!(this.Status == Status.Draft)) throw new DisallowedException("operation 'confirm' is not allowed in the current state of Order (when status == Status.Draft).");
    if (!(this.IsMutable())) throw new DomainException("Business rule violated");
    this.Recompute();
    if (!(this.Lines.Count > 0)) throw new DomainException("Business rule violated");
    Status = Status.Placed;
    _domainEvents.Add(new OrderConfirmed(Order: this.Id, At: DateTime.UtcNow));
    AssertInvariants();
}
```
== java
```java
// orders/domain/Order.java
public void confirm() {
    if (!(this.status == Status.Draft)) throw new DisallowedException("operation 'confirm' is not allowed in the current state of Order (when status == Status.Draft).");
    if (!this.isMutable()) throw new DomainException("Business rule violated");
    this.recompute();
    if (!(this.lines.size() > 0)) throw new DomainException("Business rule violated");
    this.status = Status.Placed;
    this.domainEvents.add(new OrderConfirmed(this.id, Instant.now()));
    this.assertInvariants();
}
```
== python
```python
# app/<context>/domain.py
def confirm(self) -> None:
    if not (self._status == Status.Draft):
        raise DisallowedError("operation 'confirm' is not allowed in the current state of Order (when status == Status.Draft).")
    if not (self._is_mutable()):
        raise DomainError("Business rule violated")
    self._recompute()
    if not (len(self._lines) > 0):
        raise DomainError("Business rule violated")
    self._status = Status.Placed
    self._events.append(OrderConfirmed(order=self._id, at=datetime.now(UTC)))
    self._assert_invariants()
```
== elixir
```elixir
# lib/ex_api/orders.ex — a context function: guards are a `with` chain, the
# assignments rebuild the struct, the persist goes through a forced changeset,
# and the event is broadcast over Phoenix.PubSub after the save.
def confirm_order(%ExApi.Orders.Order{} = order, params) when is_map(params) do
  with :ok <- ensure(order.status == :Draft, {:disallowed, "operation 'confirm' is not allowed in the current state of Order (when status == Status.Draft)."}),
       :ok <- ensure(is_mutable(order), {:precondition_failed, "Business rule violated"}),
       :ok <- ensure(Enum.count(order.lines) > 0, {:precondition_failed, "Business rule violated"}) do
    order = recompute(order)  # the private op as a module-local pure transform
    order = %{order | status: :Placed}
    changeset =
      order
      |> Ecto.Changeset.change(%{})
      |> Ecto.Changeset.force_change(:status, order.status)
      |> Ecto.Changeset.optimistic_lock(:version)
      # |> ExApi.Orders.OrderChangeset.validate_invariants()  ← only when the
      #    aggregate carries a RESIDUAL invariant (cross-field, or named);
      #    a single-field rule rides a native Ecto `validate_*` instead.

    case ExApi.Orders.OrderRepository.persist_change(changeset) do
      {:ok, saved} ->
        event = %ExApi.Orders.Events.OrderConfirmed{order: order.id, at: DateTime.utc_now()}
        Phoenix.PubSub.broadcast(ExApi.PubSub, "events", event)
        {:ok, saved}
      {:error, reason} -> {:error, reason}
    end
  end
end
```
::: end

A `private operation` is invoked from another op as a bare call (an operation that calls itself draws the warning `loom.operation-self-call`, *Operation 'again' calls itself*) — `recompute()` lowers to `this.recompute()` (TS/.NET/Java), `self._recompute()` (Python) and, on Elixir, to `record = op_recompute(record)` against a module-local `defp op_recompute/1` carrying the callee's body as a PURE struct transform (the caller's persist tail writes the columns it assigned). The public twin `recompute_order/2` is not used for this: it persists, and calling it mid-operation would commit a partial write inside the caller's optimistic-lock window. **A private operation whose body reads `currentUser`** is handed the caller on node, and refused on the frozen backends with `loom.target-frozen-unsupported`. Elixir also names it with `loom.vanilla-op-call-actor` — the helper takes no actor and the caller binds `current_user` only when its own body reads the principal, so the generated project would not compile. Move the `currentUser` read up into the routed operation.

**One save, one transaction.** Saving an aggregate commits its state, the outbox rows of its durable events, and its audit and provenance rows together; the other events are dispatched in-process after the commit.

```ts
// node — <context>/order.repository.ts
await this.db.transaction(async (tx) => {
  await tx.insert(schema.order).values(orderRow); // a stored row is updated instead
  // … audit and provenance rows, on the same tx
  dispatchAfterCommit = (await this.events.recordDurable?.(pendingEvents, tx)) ?? pendingEvents;
});
for (const event of dispatchAfterCommit) await this.events.dispatch(event);
```

**No repository is in scope.** An operation is a single-aggregate state transition over state that is already loaded, so a body may not read another aggregate — `precondition Technician.get(assignTo).skills.contains(requiredSkill)` is `loom.repository-access-outside-workflow`. The rule covers every body that renders into domain code (`operation`, `create` / `destroy` and their `when` guards, `invariant`, `derived`, and `function` in both body forms), and it covers an aggregate of any context, not just this one. Loading another aggregate belongs to a [workflow](13-workflows.md), which owns the transaction and the loads — read there and pass the value in the command:

```ddd
workflow assignJob {
  create(jobId: Job id, techId: Technician id) {
    let tech = Technician.get(techId)
    let job = Job.get(jobId)
    send AssignJob { id: jobId, assignTo: techId, skilled: tech.skills.contains(job.requiredSkill) }
  }
}
```

A `domainService` may run read-only queries against its OWN context's repositories (see [Domain services](23-domain-services-and-seeds.md)); a `commandHandler` / `queryHandler` body may read them too.

Modifiers: `extern` emits only the gates and hands the business decision to a user-registered handler — its body may contain nothing but `requires` and `precondition` statements (`loom.extern-body-not-precondition`), and it can't be `private` (`loom.extern-on-private-operation`); see [Externs](21-externs.md). See [Capabilities](11-capabilities-filters-stamps.md) for `auditable`.

### `patch(…)` — a partial update

```ddd
operation update(title: string, note: string?) requires currentUser.role == editor {
  patch(title, note)
}
```

`patch(…)` writes each named parameter to the field of the same name, and makes
the operation's request a JSON Merge Patch: a key the request leaves out keeps
the stored value, `null` clears an optional field. It stands once, at the top
level of a public `operation update` that returns nothing, and names every
parameter (`loom.operation-patch`). The request behaviour is
[RS-47](../conformance-semantics.md#rs-47--the-generated-update-body-is-a-json-merge-patch-an-absent-key-keeps-the-stored-value-null-clears-a-t-field);
the call forms are in [`scaffold-macros.md`](../scaffold-macros.md#the-update-body-is-a-merge-patch).

A `commandHandler` may also write a command's fields straight to the row with
`c.patch(cmd)`, the same partial update without `update`'s gates (invariants and
`mask unless` write gates still run):

```ddd
command AmendCard { card: Card id, title: string?, note: string? }
commandHandler AmendCard(cmd: AmendCard) { let c = Card.get(cmd.card)  c.patch(cmd) }
```

```ts
// generated (Hono)
c.patchAmendCard((cmd.title === undefined ? c.title : cmd.title), (cmd.note === undefined ? c.note : cmd.note));
```

```ts
// generated (Hono) — absent keys pass the stored value
aggregate.update((body.title === undefined ? aggregate.title : body.title), (body.note === undefined ? aggregate.note : (body.note == null ? null : body.note)));
```

A request may leave out every field the handler patches, so in that handler such a field is optional, whatever the command declares. A use that needs the value tests for `null` first; without the test the compiler refuses it (*Argument 1 of 'renamed' expects 'string' but got 'string?'*):

```ddd
command RenameCard { card: Card id, title: string, note: string? }
commandHandler RenameCard(cmd: RenameCard) {
  let c = Card.get(cmd.card)
  c.patch(cmd)
  if cmd.title != null { c.renamed(cmd.title) }
}
```

```ts
// generated (Hono)
if (cmd.title != null) {
  const changedC2 = await renamedCard(work, c, cmd.title);
  await cards.save(changedC2);
}
```

On a merge-patch update the parameter gates and the `mask unless` write gates run after the row is loaded. A parameter gate reads the merged value (the sent one, else the stored one); a mask gate applies when the request names that field.

## Guards — `requires` (403) vs `when` (409) vs `precondition` (422)

Three distinct gates, three distinct HTTP failures. They type identically (each is a `bool` expression; `precondition qty` over an `int` is *'precondition' must be of type 'bool', got 'int'*) but lower to different throws so the route layer maps them to different statuses — the same three codes on every backend.

| Clause | Means | Throws | HTTP |
|---|---|---|---|
| `requires Expr` (header or body) | the caller is authorized | `ForbiddenError` / `ForbiddenException` / `{:error, {:forbidden, _}}` | **403** Forbidden |
| `when Expr` (header) | the aggregate is in a state that admits this op | `DisallowedError` / `DisallowedException` / `{:disallowed, _}` | **409** Disallowed |
| `precondition Expr` (body) | domain validity of the arguments/state | `DomainError` / `DomainException` / `{:precondition_failed, _}` | **422** Unprocessable Entity |

```ddd
aggregate Order is optimisticallyConcurrent {
  subtotal: money
  status: Status
  operation addLine(price: money, isStaff: bool) requires isStaff {
    precondition price > money("0.00")
    subtotal := subtotal + price
  }
}
```

`requires` is written in the header of an `operation`, `create` or `destroy` (`operation addLine(...) requires isStaff { … }`), one clause per gate (`requires a requires b`), before `when`. A `requires` statement in an operation, `create` or `destroy` body is an error (`loom.requires-in-body`, with a quick fix that moves it into the header); in a handler or workflow body it is legal after a binding, where it gates on what the body loaded. A `precondition` may be named (`precondition inStock: …`), which keys its user-facing text (`<Ctx>.<Agg>.<action>.rule.<name>` in an aggregate action or a workflow's named `create`, `<Ctx>.<Owner>.rule.<name>` elsewhere); an unnamed one answers the generic message, never its source. A refused `when` names its predicate the same way — `operation 'confirm' is not allowed in the current state of Order (when status == Status.Draft).` — identically on all five backends. Evaluation order at the call site is **requires → when → body**, so a 403 wins over a 409 wins over a 422.

**Where each gate runs.** `when` is a property of the **domain method**: every backend emits the predicate as the first line of the generated operation, so every caller evaluates it (the route, a workflow step, a handler). The **leading run of `requires`** is deliberately *hoisted* out of the entity to the calling handler (`src/ir/util/op-gates.ts`), because authorization needs a principal the domain layer does not carry. The hoisted gate, one level up on each backend:

::: tabs backend
== node
```ts
// <api>/routes.ts — inside the POST /{id}/add_line handler
const aggregate = await repo.getById(Ids.OrderId(id));
if (!(body.isStaff)) throw new ForbiddenError("Forbidden: isStaff");
aggregate.addLine(body.price, body.isStaff);
```
== dotnet
```csharp
// <Context>/Application/Orders/Commands/AddLineHandler.cs
var aggregate = await _repo.GetByIdAsync(command.Id, cancellationToken)
    ?? throw new AggregateNotFoundException($"Order {command.Id} not found");
if (!(command.IsStaff)) throw new ForbiddenException("Forbidden: isStaff");
aggregate.AddLine(command.Price, command.IsStaff);
await _repo.SaveAsync(aggregate, cancellationToken);
```
== java
```java
// orders/application/OrderService.java
var isStaff = request.isStaff();
if (!(isStaff)) throw new ForbiddenException("Forbidden: isStaff");
aggregate.addLine(price, isStaff);
```
== python
```python
# app/<api>/<segment>.py — inside add_line_order
if not (body.isStaff):
    raise ForbiddenError("Forbidden: isStaff")
```
== elixir
```elixir
# lib/ex_api/orders.ex — the context function's `with` chain
with :ok <- ensure(is_staff, {:forbidden, "Forbidden: isStaff"}),
     :ok <- ensure(Decimal.compare(price, Decimal.new("0.00")) == :gt, {:precondition_failed, "Business rule violated"}) do
```
::: end

The route layer turns each failure into RFC-7807 `application/problem+json`. On the Hono backend the `app.onError` handler checks `ForbiddenError` **before** `DomainError`; the same ladder is `DomainExceptionFilter` (.NET), `ApiExceptionAdvice` (Java), `app/platform/http/problem.py` (Python), and the controller's `{:error, {:forbidden | :disallowed | :precondition_failed, detail}}` clauses (Elixir):

```ts
// http/ledgerApi-routes.ts — the generated `app.onError` ladder (node).
// Every routed sub-app carries the same ladder; the root `host/app.ts` copy
// adds structured logging + a `recordDomainFault(...)` metric per arm.
if (err instanceof ForbiddenError)         return problem(403, "Forbidden", err.message);
if (err instanceof DisallowedError)        return problem(409, "Disallowed", err.message);
if (err instanceof DomainError)            return problem(422, "Unprocessable Entity", err.message);
if (err instanceof AggregateNotFoundError) return problem(404, "Not Found", err.message);
if (err instanceof ConcurrencyError)       return problem(409, "Conflict", err.message);
```

A `requires` that reads `currentUser` needs a deployable that binds a verified principal (`loom.guard-principal-without-auth`); see [Auth](17-auth.md#requires--the-authorization-gate-http-403).

### The refusal order

On `platform: node` a request that writes an existing row is refused at the first failing step:

1. authentication — 401
2. request shape (media type, JSON, schema) — 400 / 415 / 422
3. the row's read gate (`policy { read … }`) — 403
4. load through the read and write scope — 404
5. `requires`, those that read no row first — 403
6. version (`If-Match`) — 409
7. `when` — 409
8. preconditions — 422; invariants after the body — 422 on a create or an update, 500 on any other operation

So a `create` with an invalid body answers 422 even to a caller its `requires` would refuse with 403. A `create` has no row, so steps 3, 4, 6 and 7 do not apply. A frozen backend has no step 3 and runs the row-independent `requires` ahead of the load ([`../auth.md`](../auth.md)). The status, title and body of each refusal are in [Request refusals](14-apis-storage-resources-channels.md#request-refusals).

### Null narrowing in a body

A null test narrows the path it tests for the region of the body it decides: an `if`'s block (`!= null` the then block, `== null` the else block), and the rest of the body after a `precondition <path> != null` or after an `if <path> == null { … return … }` with no `else`. A member of a `T?` is otherwise refused (`loom.nullable-receiver`).

```ddd
operation rename(o: string?) {
  if o != null { name := o.trim() }                  // o is string here
}
operation stampOrg() {
  precondition currentUser.tenant != null
  name := currentUser.tenant.toLower()                  // narrowed for the rest of the body
}
```

```ts
public rename(o: string | null): void {
  if (o !== null) {
    this._name = o.trim();
  }
}
public stampOrg(): void {
  if (!(currentUser.tenant !== null)) throw new DomainError("Business rule violated", "precondition");
  this._name = currentUser.tenant.toLowerCase();
}
```

The region must not change the path before the use. A write to it, or to a prefix of it (`addr := …` changes `addr.city`), blocks narrowing after it; the value it assigns is read first, so `if addr != null { addr := addr with { city: c } }` is fine. In a loop, a write anywhere in the loop blocks. So does an operation call when the path is aggregate state, because the operation can assign the field; a param, a `let` and a `currentUser` claim cannot change under a call. A field of a contained part is state however the body got hold of the part (a reference, a loop variable, a parameter). An operation of a part changes that part and the ones inside it, so it ends the tests of their fields alone: after `if spare != null { spare.move(a) …`, `spare` is still there, and a test of `spare.note` has ended. A `requires` does not narrow: it is checked at the route, before the aggregate method runs.

### A parameterless operation needs no request body

`operation confirm()` routes to `POST /api/<plural>/{id}/confirm`, and a caller with nothing to send may send nothing: it takes no parameter, so it reads no body and answers every request alike on all five backends — no body, a JSON one with zero bytes, `{}`, or a foreign media type — with no `requestBody` published ([RS-39](../conformance-semantics.md)). A workflow started with no input answers an empty body exactly as `{}` is; its published `requestBody` is optional, and a foreign media type (`text/plain`, a form post) is `415`.

```ddd
operation confirm() when status == Requested { status := Confirmed }
```

```ts
// <api>/routes.ts
request: {
  params: z.object({ id: UuidString }),
  body: { content: { "application/json": { schema: ConfirmAppointmentRequest } }, required: false },
},
```

```python
# app/<api>/<segment>.py
async def confirm_appointment(id: …, body: Annotated[ConfirmAppointmentRequest, Body(default_factory=ConfirmAppointmentRequest)], …)
```

`curl -X POST …/appointments/$ID/confirm` → `204`. On an operation **with** parameters an empty body is the `{}` that fails validation: `422` with an `errors[]` entry per missing field — `{"pointer": "/reason", "message": "Required"}` on all five backends. A `create` with no input fields publishes an optional body too.

### `when` also auto-exposes `GET /{id}/can_<op>`

A `when`-gated operation gets a free, side-effect-free companion route returning `{ allowed }` so a UI can enable/disable the action without invoking it (the canCommand pattern), on all five backends (`can_confirmOrder` / `CanConfirmQuery` / `canConfirm` / `can_confirm_order` / `can_confirm_order/1`). This permission query exists only when none of the operation's gates reads a parameter: a `requires` over a parameter has no answer before the arguments exist, so such an operation has no companion, its button stays enabled, and its submit answers 403 or 409 itself. On `node` the same holds for a gate that looks up other rows (`when exists Badge as b where …`): the query answers from the row alone. Under `has handlers` the companion is the scaffolded `can<Op><Agg>` handler, which `routes` routes at the same path ([Macros](22-macros.md#handler-and-route-macros)). That companion route takes **no arguments**, so a `when` predicate may only read the aggregate's own state — referencing an operation parameter is `loom.when-references-op-param`, and reading `currentUser`, itself or through a function, is `loom.when-reads-caller`: who may call the operation is a `requires`. Move an argument-aware check into a `precondition` in the body, or express it as `from <Criterion>(args)`.

For `operation confirm() when status == Status.Draft`:

```ts
// <api>/routes.ts — auto-emitted alongside the confirm route
serve(app,
  createRoute({
    method: "get",
    path: "/{id}/can_confirm",
    tags: ["orders"],
    operationId: "can_confirmOrder",
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      200: { description: "OK", content: { "application/json": { schema: z.object({ allowed: z.boolean() }) } } },
      ...problems(404),
    },
  }),
  async (c) => {
    const params = c.req.valid("param");
    const query = { id: Ids.OrderId(params.id) };
    const result = await dispatchCanConfirmOrderQuery(db, events, query); // { allowed: <the predicate> }
    return answer(c, result, 200);
  },
);
```

The mutating route evaluates the same predicate post-load before the body runs; false there throws `DisallowedError` → 409. See [`../criterion.md`](../criterion.md) for `when`'s relationship to reusable criteria.

### A called operation's gates

An operation or `create` may call another operation of its aggregate, a `private operation` included. The called one's checks must pass: its `requires` (403), then its `when` (409), then its `precondition`s (422). Nothing is stored when one refuses.

```ddd
operation lift(to: int) requires currentUser.role == chief { total := to }
operation always(to: int) { lift(to) }                       // judged ahead of the body
operation maybe(to: int) { if to > 10 { lift(to) } }         // judged at the call
```

```ts
// node — order.ts
public maybe(to: number, currentUser: User): void {
  if (to > 10) {
    this.lift$called(to, currentUser);
  }
}
```

An operation [of a part](#operations-of-a-part) is called the same way, on the part, and its checks are judged the same.

No other place calls an operation: a `when`, a `requires`, a `function` or a `stamp` that does is `loom.operation-call-placement`, since it would change the row while it reads.

Which of the two it is, and what `can` answers, is in [auth.md → An operation that calls another](../auth.md#an-operation-that-calls-another).

### A loop over a read that the gate does not cover

A sweep that loops over a list read and calls a `when`-gated operation on each row — directly, or by sending the command whose handler runs it — aborts with 409 on the first row the gate refuses. When the read's predicate does not carry every `and` conjunct of the gate, Loom suggests adding them (`loom.loop-gate-not-implied`, on the advisory `Suggestions:` channel — the check is syntactic, so the data may still satisfy the gate):

```ddd
operation close() when status == Resolved { status := Closed }   // on Ticket
criterion Stale() of Ticket = this.age > 30
command Sweep { n: int }
commandHandler Sweep(cmd: Sweep) {
  let ts = Ticket.all(Stale(), page: { offset: cmd.n, limit: 100 })
  for t in ts { t.close() }        // suggestion: 'Stale' does not include 'status == Resolved'
}
```

`criterion StaleResolved() of Ticket = this.age > 30 and this.status == Resolved` carries the gate and is silent. Only a loop over a `let`-bound `Agg.all(<Criterion | Retrieval>)` is checked.

## `let` & `emit`

`let name = Expr` binds a local. A name binds once per body: a `let` that rebinds an earlier `let` (in its block or an enclosing one) or a parameter is `loom.duplicate-let`, since Java and C# refuse a local that redeclares or shadows another. A `let` named like a member is fine — the member stays reachable as `this.<name>`. `emit Event { field: value, … }` records a domain event (`EmitField`s are `name: value` pairs; a missing required field (`loom.emit-field-missing`; an optional one is `null`) or an ill-typed one is reported at the construction site, and the event must be declared in the same context). The checks read *Event 'Placed' has no field 'nope'*, *Event field 'at' not provided* and *Field 'at' expects 'datetime' but got 'int'*. Field names re-quote and re-case per backend; emit-field order is normalized to the event's declared field order on positional-constructor backends (Java/.NET).

```ddd
operation addLine(price: money) {
  let next = subtotal + price
  subtotal := next
  emit LinePriced { order: id, total: next }
}
```

::: tabs backend
== node
```ts
const next = this._subtotal.plus(price);
this._subtotal = next;
this._events.push({ type: "LinePriced", order: this._id, total: next });
```
== dotnet
```csharp
var next = this.Subtotal + price;
Subtotal = next;
_domainEvents.Add(new LinePriced(Order: this.Id, Total: next));
```
== java
```java
var next = this.subtotal.add(price);
this.subtotal = next;
this.domainEvents.add(new LinePriced(this.id, next));
```
== python
```python
next = self._subtotal + price
self._subtotal = next
self._events.append(LinePriced(order=self._id, total=next))
```
== elixir
```elixir
next = Decimal.add(record.subtotal, price)
record = %{record | subtotal: next}
# … force_change(:subtotal, record.subtotal) + persist, then:
event = %ExApi.Orders.Events.LinePriced{order: record.id, total: next}
Phoenix.PubSub.broadcast(ExApi.PubSub, "events", event)
```
::: end

`let name: Type = Expr` declares the local's type instead of taking the expression's. The value must fit it (`loom.let-type-mismatch`): a bare numeric literal promotes (`let fee: money = 5`), and a narrower numeric value widens (`int` → `long` / `decimal`, `long` → `decimal`) through the same explicit conversion `long(n)` lowers to, so a backend that infers a local from its initializer still gets the declared type.

```ddd
operation addLines(n: int) {
  let fee: money = 5
  let count: long = n
  subtotal := subtotal + fee
  lines := lines + count
}
```

::: tabs backend
== node
```ts
const fee = new Decimal("5");
const count = BigInt(n);
```
== dotnet
```csharp
var fee = 5m;
var count = (long)n;
```
== java
```java
var fee = new BigDecimal("5");
var count = (long) n;
```
== python
```python
fee = Decimal("5")
count = int(n)
```
== elixir
```elixir
fee = Decimal.new("5")
count = n
```
::: end

On an event-sourced aggregate (`persistedAs: eventLog`), `emit` does **double duty** — it records the event *and* folds it immediately via `_apply`, so the in-memory aggregate reflects the transition before the command returns. There, command bodies may *only* `emit`; the state change lives in the `apply` block (below). The event-sourced `emit` becomes `{ const __ev: Events.DomainEvent = { type: "Deposited", … }; this._events.push(__ev); this._apply(__ev); }` (node), `{ var __ev = new Deposited(…); _domainEvents.Add(__ev); _Apply(__ev); }` (.NET), the same three-step block on Java, and `__ev = Deposited(…)` / `self._events.append(__ev)` / `self._apply(__ev)` on Python.

A `let` in a workflow, handler or domain-service body that nothing reads is `loom.unused-let` (a warning). Two bindings are used without being read and are not flagged: a `get` / `getBy` read, which raises not-found on a miss, so the binding is an existence check; and a binding the body saves (`let o = Order.create(…)` is written at exit). An unread `find` / `findBy` / `all` read answers absence as a value, so it does nothing and is flagged:

```ddd
command Touch { c: Claim id }
commandHandler Touch(cmd: Touch) {
  let exists = Claim.get(cmd.c)   // fine: 404 when the claim is missing
  let maybe = Claim.find(cmd.c)   // warning: never read
}
```

```text
loom.unused-let: 'let maybe' in commandHandler Touch is never read.  Read it, or drop the binding: …
```

## Assignment — `:=`, `+=`, `-=`

`target := Expr` is scalar assignment; `target += Expr` / `target -= Expr` append to / remove from a collection (`add` / `remove` in the IR), or [count in a number](#counting-in-a-number). The target is an `LValue` — a field name, optionally rooted with an explicit `this.` (`this.name`). Assigning to a `derived` member is an error (`Cannot assign to derived property …`). A numeric/decimal literal flowing into a `money` target is elaborated to the precise money constructor at lowering (`subtotal := 0.50` → `money("0.50")`).

**A path does not go into a value object.** A value object is immutable, so writing one of its fields or lists is refused (`loom.assign-into-value-object`). Replace the value, and its invariants run:

```ddd
operation move(street: string, t: string) {
  addr.street := street                                          // error: loom.assign-into-value-object
  addr := addr with { street: street, tags: addr.tags + t }      // the new value
}
```

[`with { … }`](05-expressions.md#copy-with-changes--x-with---) keeps every field it does not name.

In a ui, `addr.zip := v` on a page's `state` stays legal: it renders as a replacement.

**A contained part is changed in place, and keeps its id.** A single part is written through its path; a part of a list is reached by its id with `get`, which answers a reference to it. An id the list does not hold answers 404, which names the part's type and not the id. The same holds one level down, through the reference:

```ddd
aggregate Order has crud {
  contains lines: Line[]
  contains bill: Bill?
  entity Line { sku: string  qty: int  tags: string[]  contains marks: Mark[]  invariant qtyPositive: qty > 0 }
  entity Mark { label: string }
  entity Bill { city: string }

  operation changeQty(line: Line id, q: int) {
    let l = lines.get(line)
    l.qty := q
    l.tags += "changed"
  }
  operation relabel(line: Line id, mark: Mark id, text: string) {
    let l = lines.get(line)
    let m = l.marks.get(mark)
    m.label := text
  }
  operation move(city: string) {
    precondition billed: bill != null
    bill.city := city
  }
}
```

```ts
public changeQty(line: Ids.LineId, q: number): void {
  const l = partOf(this._lines, "Line", line);
  l[assign$]({ qty: q });
  l[assign$]({ tags: [...l.tags, "changed"] });
  assertKept("Order.changeQty", () => this._assertInvariants());
}
```

- The invariants of every part the body changed, then the aggregate's, run once, at the end of the body. A part it did not change is not checked.
- `bill := Bill { … }` still replaces the part, and the new part has a new id.
- An optional part is written only where a test has found it (`loom.nullable-receiver`), as it is read.
- Two references may name one part, so a write to a field through any of them ends what a null test through another had shown: after `if a.note != null { b.note := null … }`, `a.note` is optional again.
- A local that refers to a part may not hide a member it is written through: with `let bill = lines.get(line)`, `bill.city := t` could mean either, and is refused (`loom.assign-through-local`). Rename the local, or write `this.bill.city`.
- Anything else that answers a part is a value picked out of the aggregate, and a write through it is refused (`loom.assign-through-local`): `lines.where(…).first`, `lines.first`, a `let` over a single part.
- `get` reads a containment itself, in an operation, a `create` or an `apply` (`loom.part-get-placement`). Elsewhere a part is read with `lines.where(l => l.id == x).first`.
- An id never changes (`loom.assign-to-id`), and a masked field takes the same write gate in a part as in the aggregate ([auth](17-auth.md)).
- A part put in a second place (`quote := spare`, `others += l`), or once more in its own list (`lines += l`), is a copy with a new id, down to the parts inside it: a later write reaches only the one it names. A part the body built (`let l = Line { … }  lines += l`) is stored itself the first time, under the id the body reads off it. In the fold of an event a copy has the same id on every replay.
- A write through a reference to a part the body has taken out (`lines -= l`, `lines := []`, a new `bill`) is refused (`loom.part-write-lost`), in one of two branches too. Where the part only may have left (after `lines := lines.where(…)`, or an operation the body calls that removes parts) the write asks the list for the part when it runs, and fails the request with a 500 (`LostPartWrite` in the log) when it is gone. A part may be written first and removed after.
- The value of a write, and the arguments of an operation of a part, are evaluated before the part is looked up. An operation called there may replace the part (`bill.move(newBill())`), and the one that is there then is written; or it may take the part out (`l.qty := drop(line)`), and the request fails with the 500 above.
- A body that changes a part and then answers its `error` stores nothing, and the caller sees that error, not a broken invariant.
- In an event-sourced aggregate the write stands in the `apply` that folds the event; an operation there only emits.

Rendered on node only; a frozen backend refuses it (`loom.target-frozen-unsupported`).

**An assignment always writes the member.** Every backend emits `name := …` as a write to the aggregate's own field (`this._name = …`), so a bare head that names a member is type-checked against that member — even when a parameter or `let` of the same name shadows it on the right-hand side:

```ddd
operation rename(name: int) {
  this.name := name   // error: Cannot assign 'int' to 'string'
  name := name        // error: Cannot assign 'int' to 'string' — the head is the field
}
```

Prefer the explicit prefix whenever a parameter shares a field's name.

A head that names a local — a `let` or a parameter — and no member is refused: locals are immutable, and a write through one lands only where the local is a reference to a part (`tasks.get(id)`), not a selection.

```ddd
operation finish(code: string) {
  let n = 1
  n := 2                  // error: loom.assign-to-local
  code := "x"             // error: loom.assign-to-local (a parameter)
  let task = tasks.where(t => t.code == code).first
  task.status := Done     // error: loom.assign-through-local
}
```

The `this.` prefix matters for a **call** too: `this.files.put(k, v)` is a member call on the aggregate even when a `resource files` is in scope, which the bare spelling would otherwise resolve to the resource.

```ddd
aggregate Order is optimisticallyConcurrent {
  status: Status
  notes: string[]

  operation addNote() {
    status := Status.Placed     // scalar
    notes  += "line"            // collection append
    notes  -= "draft"           // collection remove
  }
}
```

::: tabs backend
== node
```ts
this._status = Status.Placed;
this._notes.push("line");
{
  const removed = "draft";
  const kept = this._notes.filter((e) => e !== removed);
  this._notes.splice(0, this._notes.length, ...kept);
}
```
== dotnet
```csharp
Status = Status.Placed;
Notes.Add("line");
{ var __rm = "draft"; Notes.RemoveAll(__e => Equals(__e, __rm)); }
```
== java
```java
this.status = Status.Placed;
this.notes.add("line");
{ var removed = "draft"; this.notes.removeIf(e -> java.util.Objects.equals(e, removed)); }
```
== python
```python
self._status = Status.Placed
self._notes.append("line")
__rm = "draft"
self._notes[:] = [__e for __e in self._notes if __e != __rm]
```
== elixir
```elixir
# the struct is rebuilt, then every touched field is force_change'd onto the changeset
record = %{record | status: :Placed}
record = %{record | notes: (record.notes || []) ++ ["line"]}
record = %{record | notes: Enum.reject(record.notes || [], fn e -> e == "draft" end)}
changeset =
  record
  |> Ecto.Changeset.change(%{})
  |> Ecto.Changeset.force_change(:status, record.status)
  |> Ecto.Changeset.force_change(:notes, record.notes)
  |> Ecto.Changeset.optimistic_lock(:version)
```
::: end

A collection `-=` removes **every** element equal to the value, not only the first, on every backend and in every body that has it: an operation, an event-sourced `apply`, a projection fold and page state.

### Counting in a number

On an `int`, `long`, `decimal` or `money` field, `n += v` is `n := n + (v)` and `n -= v` is `n := n - (v)`: the same assignment, with the same range check, and the same meaning in an operation, a workflow, a fold, page state and a store. The right side is one operand, so `stock -= taken - returned` subtracts the difference.

```ddd
aggregate Meter is optimisticallyConcurrent {
  count: int
  paid: money
  operation add(n: int, fee: money) {
    count += n
    paid  += fee
  }
}
```

::: tabs backend
== node
```ts
// `count` is checked against the range of an int, as `count := count + n` is
this._count = checkedInt(this._count + n);
this._paid = this._paid.plus(fee);
```
::: end

An operation refuses both on any other type (`loom.collection-mutation-non-collection`): text and dates take `:=`, and an optional number has no value to start from, so the model says what an absent one counts as: `count := (count ?? 0) + n`.

### Collections of parts and references

`+=` / `-=` on a `contains` collection append/remove an entity part; on an `X id[]` reference collection they attach/detach a target id (the join-table row is written on save).

### Operations of a part

An `entity` part declares operations too. One runs on the part: its bare names and `this` are the part's own members. Only a body of the aggregate that may change the part calls it, on the reference or the path a direct write takes: an operation or a `create`, another operation of the same part (`bump()`), or one of a part around it.

```ddd
aggregate Order {
  open: bool
  contains lines: Line[]
  contains bill: Bill
  entity Bill { city: string  operation move(to: string) { city := to } }
  entity Line {
    qty: int
    shipped: bool
    invariant qtyPositive: qty > 0
    operation change(q: int) requires currentUser.role == clerk when not shipped {
      precondition small: q < 100
      qty := q
    }
  }
  operation changeQty(line: Line id, q: int) when open {
    let l = lines.get(line)          // an unknown id answers 404
    l.change(q)
  }
  operation moveBill(to: string) { bill.move(to) }
}
```

::: tabs backend
== node
```ts
// order.ts — `change$` is a symbol only this file holds
export class Line {
  [change$](q: number): void {
    if (!(!this._shipped)) throw new DisallowedError("operation 'change' is not allowed in the current state of Line.");
    if (!(q < 100)) throw new DomainError("Not met: small", "precondition", "C.Order.Line.change.rule.small", "/q", { q });
    this[assign$]({ qty: q });
  }
}
export class Order {
  public changeQty(line: Ids.LineId, q: number): void {
    if (!this._open) throw new DisallowedError("operation 'changeQty' is not allowed in the current state of Order.");
    const l = partOf(this._lines, "Line", line);
    l[change$](q);
    assertKept("Order.changeQty", () => this._assertInvariants());
  }
}
```
::: end

It gets no route, no form and no `can` query: the aggregate's operation has them. The rest follows from the two things it is:

- **As a called operation:** its `requires` (403), `when` (409, on the part as the body has left it) and `precondition`s (422) are judged, and nothing is stored when one refuses ([a called operation's gates](#a-called-operations-gates)). It may take parameters, a part among them, which it reads and does not write. It may answer a result or a declared error, which the caller handles (`let r = l.take(n)  match r { … }`).
- **As a write into a part:** the part keeps its id, and the rules hold once, at the end of the aggregate's body: those of every part it changed, then the aggregate's. So a value may be out of range between two calls. A call after the part was taken out is `loom.part-write-lost`, and one that changes the list a loop walks is `loom.for-changes-list`.

Refused:

| Case | Diagnostic |
|---|---|
| A call from a handler, a workflow, a `function`, a `destroy`, a test, or a body of another aggregate | `loom.part-operation-call` |
| A call on a part picked out of a list (`let l = lines.where(…).first  l.change(q)`), on one selected in the same expression (`let r = lines.get(id).take(n)`), or on a parameter | `loom.part-operation-call` |
| `lines.get(id).change(q)` as a statement: a statement starts with a name and a path. Bind the part first: `let l = lines.get(id)  l.change(q)` | does not parse |
| A call of the aggregate's own operations or functions, or of another part's, from a part operation | `loom.part-operation-call` |
| `emit`: the aggregate's operation raises the event and names both (`emit LineClosed { order: id, line: l.id }`) | `loom.part-operation-emit` |
| `private`, `internal`, `extern`, `rateLimited`: only the aggregate's own bodies call it, so there is no caller to choose | `loom.callable-modifier-not-allowed-here` |
| On an event-sourced aggregate, whose parts change in `apply` | `loom.part-operation-event-sourced` |
| On a frozen target | `loom.target-frozen-unsupported` |

## Call statements

A call on a line of its own is a statement: a sibling operation or function
(`recalculate()`), an operation on a value (`order.confirm()`), a domain-service
or port operation (`Pricing.quote(order)`), a resource verb, or a delete
(`Order.remove(o)`).

```ddd
command Close { id: Order id }
commandHandler Close(cmd: Close) {
  let o = Order.get(cmd.id)   // a read binds with `let`
  o.close()               // a call statement
}
```

A head that answers no call is refused (`loom.statement-receiver`): a
criterion, enum, value object, event, projection, payload or channel; an
operation a domain service or port does not declare; and, in a handler or
workflow body, a read or `create` whose result the line would drop.

## `create` / `destroy` — lifecycle actions

`create [name](params) { body }` is the factory marker: an **unnamed** `create(...)` makes the aggregate constructible over HTTP (`POST /<aggs>` + a static factory whose input is the parameter list — or, for the empty `create()`, the whole client-suppliable field set; see below); `destroy [name][(params)] { body }` is the terminator (`DELETE /{id}`). Neither is ever `private` or `extern`. The `crud` capability injects the canonical pair plus an `update`. Two gates are distinct: the **domain factory** `Agg.create(...)` is emitted for every *constructible* aggregate — one that declares a create, or whose every invariant is satisfiable from the create input (`isConstructible`, `src/ir/enrich/wire-projection.ts`) — and is parameterized over the create-input field set, while the **REST** `POST /<aggs>` appears only when a canonical `create` is actually declared (by hand or by `crud`). Field defaults do not decide either: a default only makes that field optional *input*.

**A `create` body is a body like an operation's, run on the new row.** On a **state-based** aggregate the factory first builds the row: a parameter with a field's name sets that field, and every other field starts at its default. Then the body runs (`createBodyStatements`, `src/ir/util/op-gates.ts`), with the same statements an operation has: `:=`, `+=` / `-=`, `if`, `match`, `let`, a call to a private operation, `precondition` (the domain-floor 422) and `emit` (dispatched by the create's save). The invariants are checked once, when the body is done, so a rule the body itself fulfils, such as `lines.count > 0`, holds at creation; an operation the body calls does not check them midway. A header `requires` gates the route (403, below).

A parameter that names no field is there for the body or the `requires` to read, and is an error when neither uses it (`loom.create-param-not-a-field`). A value the caller sends is never thrown away: when the body assigns a field on every path without reading what came in, that field may not be a parameter, and with an empty `create()`, which takes every field a client may write, the parameters have to be listed without it (`loom.create-param-overwritten`). The same code refuses an assignment to a field a `stamp onCreate` writes, `tenantId` included: the stamp runs at the save and would replace it. A required field that the parameters leave out must be assigned by the body on every path and before anything reads it; otherwise it is `loom.create-param-required-omitted`.

```ddd
valueObject LineInput { product: string, units: int }

aggregate Order {
  buyer: string
  speed: Speed
  contains lines: Line[]
  entity Line { product: string  units: int }
  invariant hasLines: lines.count > 0

  create(buyer: string, first: LineInput, rush: bool) {
    if rush { speed := Express } else { speed := Standard }
    lines += Line { product: first.product, units: first.units }
  }
}
```

::: tabs backend
== node
```ts
// <context>/order.ts
static create(input: { buyer: string; first: LineInput; rush: boolean }): Order {
  const inst = new Order({ id: Ids.newOrderId(), buyer: input.buyer,
    speed: (null as unknown as Speed), lines: [] }, true);   // true: no invariant check yet
  inst._createBody(input.first, input.rush);
  inst._assertInvariants();                                  // hasLines holds here
  return inst;
}

private _createBody(first: LineInput, rush: boolean): void {
  if (rush) { this._speed = Speed.Express; } else { this._speed = Speed.Standard; }
  this._lines.push(Line._create({ id: Ids.newLineId(), parentId: this._id,
    product: first.product, units: first.units }));
}
```
::: end

The create form follows the parameters: a value-object parameter is a group of inputs, and a list of them (`items: LineInput[]`) is a list of rows with **Add** and **Remove**. What the caller sends for a masked field is stored without the mask's write gate, because a new row holds no value the caller may not see; the answer still redacts it. An assignment that restates what the factory has stored (`buyer := buyer`) is allowed and emits nothing.

Use a `protected` field's default or a `stamp onCreate` for a value that is the same rule on every create, and the body for one that depends on what this create was given. The frozen backends render only `requires`, `precondition`, `emit` and `let` in a `create` body and refuse one that changes the row (`loom.target-frozen-unsupported`). A `destroy` body renders its `requires` and nothing else; any other statement in it is `loom.lifecycle-body-dropped`.

A **named** `create open(...)` / `destroy close(...)` on a state-based aggregate reaches no emitter at all and is refused whole (`loom.named-lifecycle-dropped`) — with one exception: on an **event-sourced** aggregate the single `create` is canonical whether or not it is named, so `create open(owner: string) { emit Opened { … } }` is emitted and ungated. Reading the identity as the explicit `this.id` inside a `create` body is `loom.this-id-in-create`; a bare `id` is not gated, and is what the event-sourced `create` above emits.

**The parameter list IS the request contract.** On a state-based aggregate, a non-empty unnamed `create(p1, p2, …)` narrows the create input to exactly the fields it lists — the `POST /<plural>` wire schema, the route binding, the OpenAPI document, the generated clients, the domain factory and the scaffolded `CreateForm` all derive from it (`declaredCreateParamNames` / `buildCreateInput`, `src/ir/enrich/wire-projection.ts`). Every field the list leaves out is initialised by the factory: its declared constant default, `null` for a `T?`, `false` for a bare `bool`, `[]` for a collection. A request body that names such a field anyway is ignored for it:

```ddd
aggregate Appointment is optimisticallyConcurrent {
  doctor: Doctor id
  minutes: int
  status: AppointmentStatus = Requested
  notes: string?
  create(doctor: Doctor id, minutes: int) { }
  operation complete(summary: string) when status == Confirmed { status := Completed  notes := summary }
}
```

::: tabs backend
== node
```ts
// <api>/appointment.schemas.ts + domain/appointment.ts
const CreateAppointmentRequest = z.object({
  doctor: UuidString,
  minutes: z.number().int()…,
})   // `status` / `notes` are not create input — a POSTed "status":"Completed" is dropped

static create(input: { doctor: Ids.DoctorId; minutes: number }): Appointment {
  return new Appointment({ id: Ids.newAppointmentId(), doctor: input.doctor, minutes: input.minutes,
    status: AppointmentStatus.Requested, notes: null, version: 1 });
}
```
::: end

So a `when`-gated state field cannot be set at creation, and the create form shows only the listed fields. A parameter that names no field and that the create's body or gate reads is **input only**: the request and the factory take it, and nothing stores it by itself (the registry's founding `owner`, below in [`../tenancy.md`](../tenancy.md#founding-a-tenant--registryfounded)). Two shapes are refused: a parameter that sets no field and that nothing reads, or that names a `protected` / `internal` / `token` field or has another type than its field (`loom.create-param-not-a-field`); and a field outside the list that neither the factory nor the body gives a value, being required with no default, or defaulted to something that is not a compile-time constant (`now()`, `currentUser.*`, a value-object constructor) (`loom.create-param-required-omitted`). The empty list `create() { … }` keeps the full field-derived input, as does the create `has crud` synthesizes, and an event-sourced create's parameters are its command payload. **The parens stay: `create() { … }`, not `create { … }`.** Unlike `destroy`, whose parens are optional, `Create` requires them (`Expecting token of type '(' but found \`{\`` otherwise) — a deliberate asymmetry recorded in the grammar, and the reason this sentence spells the form.

**Calling `create`.** The factory is a lifecycle method, called like any other method: by name, or by position against a declared `create(…)` signature like this one ([D-CREATE-CALL-STYLE](../decisions/D-CREATE-CALL-STYLE.md)). With no declared signature, positional arguments are `loom.create-args` and the call names each argument. Against the `Appointment` above, `Appointment.create(d, 30)` and `Appointment.create(minutes: 30, doctor: d)` are the same call; both build the factory's one input record:

```ddd
test "books" { let a = Appointment.create(minutes: 30, doctor: "d-1") }
```

```ts
const a = Appointment.create({ minutes: 30, doctor: Ids.DoctorId("d-1") });
```

The record form `Appointment.create({ doctor: d, minutes: 30 })` is refused (`loom.create-record-form`); write the named form instead.

**Call sites are checked against the same contract.** An `Agg.create(…)` written in a `test`, a workflow body or a handler is validated against the factory the emitters actually emit, using those same two derivations: calling it on an aggregate that is not constructible is `loom.create-call-not-constructible` (the message names the invariant that removed the factory — e.g. `invariant lines.all(l => l.currency == currency)`, which reaches a containment and so cannot be satisfied from the create input), omitting a required create-input field is `loom.create-call-missing-field` (`loom.workflow-create-missing-field` inside a workflow or handler body), and passing a field a narrowed `create(…)` does not list is `loom.create-args`. Unknown and server-owned argument names at the same call site stay `loom.create-unknown-field` / `loom.create-server-field`, and any other argument list that maps onto no create input is `loom.create-args` too.

A header `requires` gates the canonical pair: every backend evaluates it and denies with 403. A `requires` statement in the body is `loom.requires-in-body`. What the gate may read is narrow (`loom.lifecycle-guard-unreadable`): a `create` gate reads `currentUser` and the create's parameters; a `destroy` gate reads `currentUser` and `this`, never a parameter. On an event-sourced aggregate a `create` gate is enforceable only on `elixir`, which hoists it to the context function; elsewhere it is refused (`loom.target-unsupported#lifecycle-guard-event-sourced`), so gate the operation or workflow that issues the create. Under `denyByDefault` that ungateable create is reported as a warning (`loom.default-deny-es-create-ungateable`).

```ddd
aggregate Order {
  name: string
  create(name: string) requires currentUser.role == admin { }
  destroy requires this.name == "" { }
}
```

```ts
// node — domain/order.gates.ts, in destroyOrder
if (order.name !== "") throw new ForbiddenError("Forbidden: this.name == \"\"");
```

```ddd
aggregate Wallet is optimisticallyConcurrent {
  name: string
  balance: int
  create(name: string) {
    name := name          // admitted — a no-op restatement of the wire contract
  }
  destroy { }
}
```

::: tabs backend
== node
```ts
// <context>/wallet.ts — the factory is synthesised from the field set
static create(input: { name: string; balance: number }): Wallet {
  return new Wallet({ id: Ids.newWalletId(), name: input.name, balance: input.balance, version: 1 });
}
// <api>/routes.ts — POST / (operationId createWallet) …
const created = await newWallet(work, { name: body.name, balance: body.balance });
await repo.insert(created);
return c.json({ id: created.id as string }, 201);
// … and DELETE /{id} (operationId destroyWallet) — the delete is wrapped in a
// try/catch that turns a PG 23503 FK violation into a 409 problem+json
const wallet = await repo.getById(Ids.WalletId(id));
try {
  await repo.remove(await destroyWallet(work, wallet));
} catch (err) { /* … 23503 → 409 "Wallet is still referenced and cannot be deleted." */ }
return c.body(null, 204);
```
== dotnet
```csharp
// <Context>/Domain/Wallets/Wallet.cs
public static Wallet Create(string name, int balance) { var e = new Wallet(); /* … */ e.AssertInvariants(); return e; }
// <Context>/Application/Wallets/Commands/DestroyWalletHandler.cs
public async ValueTask<Unit> Handle(DestroyWalletCommand command, CancellationToken cancellationToken)
{
    var aggregate = await _repo.GetByIdAsync(command.Id, cancellationToken)
        ?? throw new AggregateNotFoundException($"Wallet {command.Id} not found");
    await _repo.DeleteAsync(aggregate, cancellationToken);
    return Unit.Value;
}
```
::: end

Java (`Wallet.create(...)` behind `WalletService.createWallet` + a `@DeleteMapping` route), Python (a `Wallet.create(...)` classmethod + `DELETE /{id}`) and Elixir (`defdelegate create_wallet(attrs), to: WalletRepository, as: :insert`, plus `destroy_wallet!/1`) follow the same shape. The **event-sourced** `create` is the exception: its body is rendered — see `apply` next.

## `apply(e: Event)` — the event-sourcing fold

On a `persistedAs: eventLog` aggregate, `apply(e: SomeEvent) { body }` is the fold that turns an emitted event into state. Applier bodies are **pure folds** — `:=` / `+=` / `-=`, `let`, `if` and, on an aggregate, a [`for`](#for--a-loop-over-a-list) over a list of the event or the row only: an `emit` is `loom.applier-emits`, a guard is `loom.applier-guard`, a call is `loom.applier-impure-call`, and so is a read of the clock or the caller (`now()`, `today()`, `currentUser`), in the body or in what it calls: an applier sets a constant or a value of the event. A `return` or a bare call statement is `loom.applier-stmt-invalid` (an applier yields nothing and calls nothing for its effect). Every emitted event needs an applier (`loom.emitted-event-no-applier` / `loom.emitted-event-unhandled`). The command bodies decide and `emit`; the appliers own the actual state transition. A field holds its default, or `null` for `T?`, until an event assigns it; a list starts empty. Any other field must be assigned, on every path, by the `apply` of an event that each `create` emits (`loom.applier-field-no-start`). A `+=` reads the field, so it does not give the first value: write `balance: int`. A default that reads the clock or the caller (`now()`, `now() + days(3)`, `currentUser.*`), or calls a domain service, which may read the clock, is none here, on an optional field either, because a stream folds to the same state on every load. A frozen backend leaves the field unset, so it refuses a default that a `create` leaves standing (`loom.target-frozen-unsupported`). (`apply` lowers to its own `ApplyIR` and never joins `agg.operations`.)

```ddd
aggregate Account persistedAs: eventLog {
  owner: string
  balance: int

  create open(owner: string) {
    emit Opened { account: id, owner: owner }
  }

  operation deposit(amount: int) {
    precondition amount > 0
    emit Deposited { account: id, amount: amount }
  }

  apply(e: Opened) {
    owner := e.owner
    balance := 0
  }
  apply(e: Deposited) { balance := balance + e.amount }
}
```

Each applier becomes a private `_apply<Event>` method; a `_apply` dispatcher switches on the event; a `_fromEvents` rehydrator folds a stream from an empty shell on load.

::: tabs backend
== node
```ts
// <context>/account.ts
private _applyOpened(e: Events.Opened): void {
  this._owner = e.owner;
  this._balance = 0;
}
private _applyDeposited(e: Events.Deposited): void {
  this._balance = this._balance + e.amount;
}
private _apply(ev: Events.DomainEvent): void {
  switch (ev.type) {
    case "Opened":
      this._applyOpened(ev as Events.Opened);
      break;
    case "Deposited":
      this._applyDeposited(ev as Events.Deposited);
      break;
  }
}
static _fromEvents(id: Ids.AccountId, events: Events.DomainEvent[]): Account {
  const inst = Account._rehydrate({ id } as unknown as { id: Ids.AccountId; owner: string; balance: number });
  for (const ev of events) inst._apply(ev);
  return inst;
}
```
== dotnet
```csharp
// <Context>/Domain/Accounts/Account.cs
private void _ApplyOpened(Opened e)
{
    Owner = e.Owner;
    Balance = 0;
}
private void _ApplyDeposited(Deposited e)
{
    Balance = this.Balance + e.Amount;
}
private void _Apply(IDomainEvent ev)
{
    switch (ev)
    {
        case Opened e: _ApplyOpened(e); break;
        case Deposited e: _ApplyDeposited(e); break;
    }
}
public static Account FromEvents(AccountId id, IReadOnlyList<IDomainEvent> events) { /* fold from an empty shell */ }
```
== java
```java
// accounts/domain/Account.java — a sealed-interface switch
private void applyOpened(Opened e) {
    this.owner = e.owner();
    this.balance = 0;
}
private void applyDeposited(Deposited e) {
    this.balance = this.balance + e.amount();
}
void apply(DomainEvent ev) {
    switch (ev) {
        case Opened e -> applyOpened(e);
        case Deposited e -> applyDeposited(e);
        default -> { }
    }
}
public static Account fromEvents(AccountId id, List<DomainEvent> events) {
    var account = new Account();
    account.id = id;
    for (var event : events) account.apply(event);
    account.assertInvariants();
    return account;
}
```
== python
```python
# app/<context>/domain.py — isinstance ladder
def _apply_opened(self, e: Opened) -> None:
    self._owner = e.owner
    self._balance = 0

def _apply_deposited(self, e: Deposited) -> None:
    self._balance = self._balance + e.amount

def _apply(self, event: DomainEvent) -> None:
    if isinstance(event, Opened):
        self._apply_opened(event)
    elif isinstance(event, Deposited):
        self._apply_deposited(event)
```
== elixir
```elixir
# lib/ex_api/accounts/account_fold.ex — one apply_event/2 clause per applier
def apply_event(state, %ExApi.Accounts.Events.Opened{} = e) do
  state = %{state | owner: e.owner}
  state = %{state | balance: 0}
  state
end

def apply_event(state, %ExApi.Accounts.Events.Deposited{} = e) do
  state = %{state | balance: state.balance + e.amount}
  state
end

def apply_event(_state, ev) do
  raise ArgumentError, "no applier for event #{inspect(ev.__struct__)}"
end
```
::: end

The full runnable example is [`examples/event-sourcing.ddd`](../../examples/event-sourcing.ddd). See [`../workflow.md`](../workflow.md) §"Member forms" for the applier discipline and how the event log persists.

## `return` — the exception-less outcome

`operation foo(): X or Error { … return … }` declares an `or`-union return; instead of throwing, the body answers a designed-in outcome that the route translates: `return` a success, answered 200 (on a hand-written route, at the success status its api declares), and [`fail`](#fail--the-declared-error) a declared error, answered at its RFC-7807 status. Each answer is tagged at lowering with the variant whose structural shape matches the returned value. An `error` with no stdlib status and no `httpStatus <Error> -> <code>` line on the serving `api` defaults to **500** and warns (`loom.unmapped-error-status`), whether an operation, a routed handler or a workflow start answers it.

```ddd
context Orders has handlers {
  error NotAllowed { reason: string }
  aggregate Order is optimisticallyConcurrent {
    status: Status
    operation place(): Order or NotAllowed {
      precondition status == Status.Draft
      fail NotAllowed { reason: "already placed" }
    }
  }
}
```

::: tabs backend
== node
```ts
// <context>/order.ts — record variant flattens beside the `type` tag on the wire
public place(): ({ type: "Order"; id: string; /* …the Order wire shape… */ } | { type: "NotAllowed"; reason: string }) {
  if (this._status !== Status.Draft) throw new DomainError("Business rule violated");
  return { type: "NotAllowed", ...(({ reason: "already placed" })) };
}
```
== dotnet
```csharp
// <Context>/Domain/Orders/Order.cs — constructs the union variant record <Union>_<Tag>(…)
public OrderOrNotAllowed Place()
{
    if (!(this.Status == Status.Draft)) throw new DomainException("Business rule violated");
    return new OrderOrNotAllowed_NotAllowed("already placed");
}
```
== java
```java
// orders/domain/Order.java — variant record, args ordered by the variant's declared fields
public OrderOrNotAllowed place() {
    if (!(this.status == Status.Draft)) throw new DomainException("Business rule violated");
    return new OrderOrNotAllowed_NotAllowed("already placed");
}
```
== python
```python
# app/<context>/domain.py — a dict carrying the wire keys
def place(self) -> dict[str, object]:
    if not (self._status == Status.Draft):
        raise DomainError("Business rule violated")
    return {"type": "NotAllowed", **{"reason": "already placed"}}
```
== elixir
```elixir
# lib/ex_api/orders.ex — the value is the last expression; an error variant is an {:error, tag, fields} tuple
def place_order(%ExApi.Orders.Order{} = order, params) when is_map(params) do
  with :ok <- ensure(order.status == :Draft, {:precondition_failed, "Business rule violated"}) do
    {:error, "NotAllowed", %{reason: "already placed"}}
  end
end
```
::: end

A record variant flattens its fields beside `type` on the wire; a scalar variant wraps a `value`; a `none` variant is the bare `{ type: … }`. See [Payloads & unions](09-payloads-and-unions.md) for the union wire shape and `httpStatus` mapping.

**A caller must handle the error case** (`loom.unhandled-result`, [D-FAILURE-MODEL](../decisions/D-FAILURE-MODEL.md)). An `or E` result whose `E` is an `error` is matched, or bound with `let` and read. A call statement and an unread `let` drop it, which in a workflow would answer 204 on the failure. There is no implicit propagation: `return withdraw(amt)` is refused (`loom.return-error`), and each arm says `return` or `fail`.

```ddd
operation withdraw(amt: money): Account or InsufficientCredit { … }
operation drain(amt: money) { withdraw(amt) }                                   // loom.unhandled-result
operation pay(amt: money): Account or InsufficientCredit {
  let r = withdraw(amt)
  match r { Account a => { return this }  InsufficientCredit e => { fail e } }  // OK: both outcomes answered
}
```

## `fail` — the declared error

`fail <Error> { … }` answers a declared `error`, and `fail v` answers one already bound (a `match` arm's binding). It is the only statement that does: `return` answers a success, and a `return` of an error, of a value `match` with an error leg, or of an unmatched "value or error" result is `loom.return-error`.

A `fail` stops the body where it stands, and nothing the body did is kept. In a `commandHandler`, a `queryHandler` or a workflow `create` it may sit in an `if`, a `for`, an arm of a `match` other statements follow, or the `else` of the single-row `if let`:

```ddd
commandHandler DrainAll(cmd: DrainAll): bool or Refused {
  let rows = Account.all(Named(cmd.prefix), page: { offset: 0, limit: 10 })
  for a in rows {
    if a.bal < 5 { fail Refused { reason: a.name } }   // the rows already drained are rolled back
    a.deposit(-5)
  }
  return true
}
```

```ts
// node — ledger/dispatch.ts
await db.transaction(async (tx) => {
  const accounts = new AccountRepository(work);
  const rows = await accounts.findNamed(cmd.prefix, { offset: 0, limit: 10 });
  for (const a of rows) {
    if (a.bal < 5) {
      handlerResult = { type: "Refused", ...(({ reason: a.name }) as Record<string, unknown>) };
      throw rollback;
    }
    a.deposit(-5);
    await accounts.save(a);
  }
  handlerResult = { type: "bool", value: true };
});
```

| Rule | Diagnostic |
|---|---|
| The value is a declared `error` | `loom.fail-not-error` |
| The body's declared result names that error; a reaction (`on`, an event-started `create`) has no caller to answer | `loom.fail-undeclared` |
| It is the last statement of its block | `loom.fail-unreachable` |

`notFound` stays the statement for the standard 404. A frozen backend renders a `fail` in an operation or domain service, and one that is a handler's or workflow's last answer; a `fail` earlier in a handler or workflow body is refused there (`loom.target-frozen-unsupported`, `stmt:earlyFail@entry`).

## `match` — the statement form

`match SUBJECT { Variant [b] => stmt | { stmts }, …, else => … }` (`MatchStmt` / `VariantStmtArm`) is the **statement** twin of the variant-match expression: its arms run statements rather than yield a value, and each arm may bind the narrowed variant. It lowers to the `variant-match` statement and is legal in two families of body:

- **Backend bodies** — an aggregate `operation`, `create` or `destroy`, a domain-service operation, a workflow `create` / `on`, and a `commandHandler` / `queryHandler`. The subject is a value the body already holds — a union-typed `let` (an `or`-returning operation or domain-service call, a remote api call) or a `T?` (a param, a field, a `find…` read) — and must be a name or a member read, not a call (`loom.match-subject-not-simple`; bind the call with `let` first). A `T?` subject is a presence check: the `T` arm runs when there is a value (its binding *is* the narrowed value) and `else` when there is none.
  Over an **enum value** (`match status { Draft => { … } Placed => { … } }`) each arm names a value of the enum, or `null` where the subject may be absent, and it runs as the `if` / `else if` chain it stands for. A case with no arm and no `else` is an error here too (`loom.match-non-exhaustive`).
- **A page / component `action`** — `match await <Api>.<operation>(…)` over the remote operation's result (below). It has no statement that branches on a value, so a `match` on an enum value is refused there (`loom.variant-match-placement`): assign the value form, `label := match status { … }`.

It is refused (`loom.variant-match-placement`, phase ④) in the **pure** bodies — an event-sourced `apply` fold, a projection `on` fold and a `function` — which have no statement form of it: a fold is a straight-line state transition and a function computes a value, so the value form `let x = match r { … }` is the one that fits there ([D-FOR-IN-DOMAIN](../decisions/D-FOR-IN-DOMAIN.md)). A variant of the `or`-union that no arm covers, with no `else`, is a warning on the statement (nothing runs for it) and an error on the value form (`loom.match-non-exhaustive`).

In a workflow or handler body an arm of a `match` other statements follow does not `return` (it may `fail`): the body answers once, after it has run (`loom.handler-return-not-last` / `loom.workflow-return-not-last` name the arm). Compute the answer with the value form and return it. An aggregate an arm binds and changes is saved at the end of that arm, the rule an `if let` branch follows.

```ddd
context Sales {
  error Rejected { reason: string }
  aggregate Order is optimisticallyConcurrent {
    code: string
    note: string?
    operation probe(): string or Rejected { return code }
    operation settle() {
      let r = probe()
      match r {
        string s   => { code := s }
        Rejected e => { code := e.reason }
      }
    }
    operation annotate(n: string?) {
      match n {
        string s => { note := s }
        else     => { note := "none" }
      }
    }
    operation touch() { code := "t" }
  }
  command Close { orderId: Order id }
  commandHandler Close(cmd: Close) {
    let o = Order.find(cmd.orderId)
    match o {
      Order x => { x.touch() }
      else    => { notFound }
    }
  }
}
```

::: tabs backend
== node
```ts
// <context>/order.ts — the union's `type` narrows the subject in each case; a
// scalar variant binds its carrier's `value`
public settle(): void {
  const r = this.probe();
  switch (r.type) {
    case "string": {
      const s = r.value;
      this._code = s;
      break;
    }
    case "Rejected": {
      const e = r;
      this._code = e.reason;
      break;
    }
  }
  this._assertInvariants();
}

public annotate(n: string | null): void {
  if (n != null) {
    this._note = n;
  } else {
    this._note = "none";
  }
  this._assertInvariants();
}

// http/a-routes.ts — the handler saves the arm's binding at the arm's end
const o = await orders.findById(orderId);
if (o != null) {
  const x = o;
  x.touch();
  await orders.save(x);
} else {
  throw new AggregateNotFoundError("Order not found");
}
```
== dotnet
```csharp
// <Context>/Domain/Orders/Order.cs — a switch STATEMENT over the carrier records
switch (r)
{
    case stringOrRejected_string __sCarrier:
    {
        var s = __sCarrier.Value;
        Code = s;
        break;
    }
    case stringOrRejected_Rejected e:
    {
        Code = e.Reason;
        break;
    }
    default:
        throw new System.InvalidOperationException("unmatched variant");
}
```
== java
```java
// orders/domain/Order.java — an arrow switch over the sealed union
switch (r) {
    case stringOrRejected_string sCarrier -> {
        var s = sCarrier.value();
        this.code = s;
    }
    case stringOrRejected_Rejected e -> {
        this.code = e.reason();
    }
}
```
== python
```python
# app/<context>/domain.py — the tagged dict's `type` per arm; the last arm of an
# exhaustive match is the unconditional tail
r = self.probe()
if r["type"] == "string":
    s = cast(str, r["value"])
    self._code = s
else:
    e = r
    self._code = cast(str, e["reason"])
```
::: end

On Phoenix the subject is the tagged tuple an `or`-returning call answers, and the operation threads its `record` through a value-producing `case` (a `T?` subject is a presence `if`, as the `if` statement renders):

```ddd
operation priced(c: string) {
  let q = Pricing.quote(c)
  match q {
    Receipt rc => { code := rc.code }
    Rejected e => { code := e.reason }
  }
}
```

```elixir
# lib/d/sales.ex — every clause ends in `record`, and the `case` rebinds it
q = D.Domain.Services.Pricing.quote(c)
record = case Function.identity(q) do
  {:ok, rc} ->
    record = %{record | code: rc.code}
    record
  {:error, "Rejected", e} ->
    record = %{record | code: e.reason}
    record
end
```

A workflow or handler runs the same `case` as one `{:ok, _} <- (case … end)` with-clause whose arms end in `{:ok, _}` (or the first `{:error, _}` they hit). `loom.elixir-match-stmt-unsupported` refuses what that rendering cannot express: a `return` (`#return-in-arm`, except from every arm of a domain service's tail `match`), a guard (`#guard-in-arm`) or an `emit` / provenanced write (`#arm-statement`) inside an operation arm, any statement `match` in an event-sourced body (`#event-sourced`), and a union of two success variants (`#multi-success` — their `{:ok, value}` tuples carry no tag).

### In a page action

The frontend form awaits a remote operation and matches its result:

```ddd
ui Console {
  page OrderPage(id: Order id) {
    route: "/orders/:id"
    state { message: string = "" }
    action place() {
      match await OrdersApi.Order.place() {
        Order o      => { message := "placed" }
        NotAllowed e => { message := e.reason }
      }
    }
    body: Stack { Text { message }, Button { "Place", onClick: place } }
  }
}
```

The `await` is the **effect marker**. A bare `OrdersApi.Order.place()` in an action body is `loom.missing-effect-marker` (an error — every remote mutating command is awaited and its result matched); the same call inside a render-tree lambda is `loom.effect-in-lambda`; an instance op needs a `:id` route param in scope (`loom.instance-effect-needs-route-id`); the call's arguments must match the operation signature (`loom.match-await-arg-mismatch` / `loom.match-await-arg-type`). A context-local `error` resolves in an arm only when an api of the page's system routes the context that owns it.

::: tabs frontend
== react
```tsx
// src/pages/order-page.tsx — the awaited mutation, the ProblemDetails → variant
// re-tagging, and one switch case per arm
const orderPlace = usePlaceOrder(id ?? "");
const place = async () => { {
  let result: PlaceOrderResponse;
  try {
    result = await orderPlace.mutateAsync({});
  } catch (e) {
    if (e instanceof ApiError) {
      result = { ...(e.body as Record<string, unknown>), type: "NotAllowed" } as PlaceOrderResponse;
    } else {
      throw e;
    }
  }
  switch (result.type) {
    case "Order": {
      const o = result;
      setMessage("placed");
      break;
    }
    case "NotAllowed": {
      const e = result;
      setMessage(e.reason);
      break;
    }
  }
} };
```
::: end

Vue / Svelte / Angular / Feliz / Flutter emit the same try-match shape through their own reactivity primitives; Phoenix LiveView renders each variant as a `case` clause on the context function's `{:ok, _}` / `{:error, "Tag", _}` result. See [`../actions.md`](../actions.md) for the full contract and [UI pages](15-ui-pages-structure.md#state--derived--action) for `action` itself.

## Handler bodies — `commandHandler` / `queryHandler`

`commandHandler Name(cmd: Record) [: Return] [extern] { … }` and `queryHandler Name(q: Record): Return [extern] { … }` are context-level, application-layer handlers — the named entry points of a context, routable from an `api { route POST "/…" send Ctx.Record }` body. Their body is the **workflow vocabulary** (`lower-workflow.ts`, see [Workflows](13-workflows.md#body-vocabulary)): `let x = Agg.get(id)` / a single non-nullable `find`, an optional read bound as `T?` (`let c = Agg.find(<Criterion>)`, `Agg.find(id)`, `findBy`, a `T?` find), `if let x = <optional read or binding> { … } else { … }`, a statement `match` over a union or `T?` value, an operation call on the binding, `Agg.remove(x)`, `precondition` / `requires`, `emit`, `return`, `fail`. A loaded aggregate is saved automatically when an operation was invoked on it — you don't write the save. The save runs before the `return` is evaluated, so an operation called in the `return` is refused (`loom.workflow-mutation-unsaved`): bind it first, `let r = o.close()  return r`. Gates: a non-`extern` handler needs a body (`loom.handler-missing-body`) and an `extern` one is bodyless `;` or holds only `requires` gates (`loom.extern-handler-has-body`); a parameter named `id` shadows the implicit entity id inside that handler, so `Order.get(id)` reads the parameter; an optional binding is not dereferenced until a null test or an `if let` narrows it (`loom.nullable-receiver`); a `queryHandler` may not mutate (`loom.query-handler-saves`) and a `commandHandler` reads any aggregate of its context and changes one (`loom.command-handler-multi-aggregate`): creating, deleting, or calling an operation of a second one is refused, wherever the call stands. A read in a handler takes the gates, row rules, masks and tenant scope of any other read. A handler does not start a workflow by name, and neither does a workflow's `on` body; another workflow's `create` may, by sending its start command (a `queryHandler` reads a workflow's instances with `W.instances()` / `W.instance(k)`, see [Workflows](13-workflows.md#body-vocabulary)): a caller starts a workflow by emitting an event the workflow's event-started `create(e: …) by …` reacts to, after the caller commits. A body that names a workflow is `loom.handler-starts-workflow`. A handler answers once, after its body has run, so its `return` is the last top-level statement — or the whole then-branch of a final `if let x = <lookup> { return x } else { …; notFound }` (or `fail`), the single-row read [`getHandler`](22-macros.md) emits; a `return` anywhere else is `loom.handler-return-not-last`. A `commandHandler` that ends in `return` declares its result type (`commandHandler H(…): T`); one without it is `loom.handler-return-untyped`. A `commandHandler` with no `return` declares none and answers 204 No Content.

```ddd
context Accounts {
  aggregate Wallet is optimisticallyConcurrent {
    name: string
    operation rename(label: string) { name := label }
  }
  command RenameWallet { walletId: Wallet id  name: string }
  commandHandler RenameWallet(cmd: RenameWallet): Wallet {
    let w = Wallet.get(cmd.walletId)
    w.rename(cmd.name)
    return w
  }
}
api LedgerApi has routes(of: Core) {
  route POST "/wallets/{walletId}/rename" send Accounts.RenameWallet
}
```

::: tabs backend
== node
```ts
// http/ledgerApi-routes.ts — the routed handler body, save implied by the op-call
const w = await wallets.getById(walletId);
w.rename(name);
await wallets.save(w);
return answer(c, walletWire(w), 200);
```
== dotnet
```csharp
// <Context>/Application/Wallets/Commands/RenameWalletHandler.cs
public async ValueTask<Wallet> Handle(RenameWalletCommand command, CancellationToken cancellationToken)
{
    var w = await _wallets.GetByIdAsync(command.WalletId, cancellationToken)
        ?? throw new AggregateNotFoundException($"Wallet {command.WalletId} not found");
    w.Rename(command.Name);
    await _wallets.SaveAsync(w, cancellationToken);
    return w;
}
```
== java
```java
// <context>/application/RenameWalletHandler.java
public Wallet handle(WalletId walletId, String name) {
    var w = walletRepository.getById(walletId);
    w.rename(name);
    walletRepository.save(w);
    return w;
}
```
== python
```python
# app/<context>/service.py
async def rename_wallet(session: AsyncSession, wallet_id: WalletId, name: str) -> dict[str, object]:
    wallets = WalletRepository(session, NoopDomainEventDispatcher())
    w = await wallets.get_by_id(wallet_id)
    w.rename(name)
    await wallets.save(w)
    return wallets.to_wire(w)
```
== elixir
```elixir
# lib/ex_api/accounts/handlers/rename_wallet.ex — the context's own operation
# function persists, so the handler only chains load → op
def run(params) when is_map(params) do
  %{"wallet_id" => wallet_id, "name" => name} = params
  with {:ok, w} <- Accounts.get_wallet(wallet_id),
       {:ok, _} <- Accounts.rename_wallet(w, %{"label" => name}) do
    {:ok, w}
  end
end
```
::: end

An `extern` handler keeps the routed dispatch but calls a user-owned implementation file — see [Externs](21-externs.md) and [`../extern.md`](../extern.md#extern-application-layer-handlers-commandhandler--queryhandler). The scaffold macros `routes` / `handlers` unfold this layer for you ([Macros](22-macros.md)).

## `if` — the boolean branch

`if cond { … } [else if cond { … }]* [else { … }]` branches on a boolean expression inside any domain body (an `operation`, `create`, `destroy`, applier, or domain-service body). `else` is optional and `else if` chains. The condition is a `bool` (`loom.if-not-bool`): a number or a text is compared, not tested. It is a full boolean expression except that a form opening its own `{` (a part / value-object construction, an object literal, a `match`) and a ternary must be parenthesised, or it would claim the `if`'s body block. A `return` inside a branch is an early exit: lowering moves the statements after the `if` into the branch that does not return, so every backend receives each `return` as the last statement of its block. A `ui` body refuses it with `loom.if-stmt-page-body-unsupported` — a page expresses a condition as a value (`cond ? a : b` or `match`).

```ddd
context Tasks {
  enum Status { Open, Done, Failed }

  aggregate Task is optimisticallyConcurrent {
    status: Status
    attempts: int

    operation finish() {
      if status == Status.Open {
        status := Status.Done
      } else if attempts > 3 {
        status := Status.Failed
      } else {
        attempts := attempts + 1
      }
    }
  }
}
```

::: tabs backend
== node
```ts
if (this._status === Status.Open) {
  this._status = Status.Done;
} else {
  if (this._attempts > 3) {
    this._status = Status.Failed;
  } else {
    this._attempts = ((value: number): number => { if (value < -2147483648 || value > 2147483647) throw DomainError.arithmeticOverflow(); return value; })(this._attempts + 1);
  }
}
```
== dotnet
```csharp
if (this.Status == Status.Open) {
    Status = Status.Done;
} else {
    if (this.Attempts > 3) {
        Status = Status.Failed;
    } else {
        Attempts = checked(this.Attempts + 1);
    }
}
```
== java
```java
if (this.status == Status.Open) {
    this.status = Status.Done;
} else {
    if (this.attempts > 3) {
        this.status = Status.Failed;
    } else {
        this.attempts = Math.addExact(this.attempts, 1);
    }
}
```
== python
```python
if self._status == Status.Open:
    self._status = Status.Done
else:
    if self._attempts > 3:
        self._status = Status.Failed
    else:
        self._attempts = check_int(self._attempts + 1, -2147483648, 2147483647)
```
== elixir
```elixir
record = if record.status == :Open do
  record = %{record | status: :Done}
  record
else
  record = if record.attempts > 3 do
    record = %{record | status: :Failed}
    record
  else
    record = %{record | attempts: (case record.attempts + 1 do v when v >= -2147483648 and v <= 2147483647 -> v; _ -> raise(E.Kernel.GuardError, kind: :overflow, message: "Value out of range") end)}
    record
  end
  record
end
```
::: end

Each `else if` renders as an `else` wrapping a nested `if` on every target; the elixir tab shows the statement as a rebinding expression because the record is immutable.

## `for` — a loop over a list

`for x in xs { … }` runs its block once per element, in order. It stands in two places.

**In an aggregate's operation or `apply`** it walks a list the body holds: a parameter, a list of the event, a list field, a contained list, or a list made from one of them (`lines.where(l => l.qty > 0)`).

```ddd
aggregate Trip has crud {
  tags: string[]
  contains attendees: Attendee[]
  contains lines: Line[]
  entity Attendee { member: Member id  role: Role }
  entity Line { qty: int  invariant qty >= 0 }
  operation seatHosts(members: Member id[]) {
    for m in members { attendees += Attendee { member: m, role: Host } }
  }
  operation zero() { for l in lines { l.qty := 0 } }
}
```

```ts
// node
public seatHosts(members: Ids.MemberId[]): void {
  for (const m of members) {
    this._attendees.push(Attendee._create({ id: Ids.newAttendeeId(), parentId: this._id, member: m, role: Role.Host }));
  }
  assertKept("Trip.seatHosts", () => this._assertInvariants());
}

public zero(): void {
  for (const l of this._lines) {
    l.assign$({ qty: 0 });
  }
  assertKept("Trip.zero", () => this._assertInvariants());
}
```

- Over a contained list (`lines`, `this.lines`, `l.marks`) the variable refers to the part itself, as `let l = lines.get(id)` does, so a write through it changes that part in place. Over any other list it is a value: a write through `for l in lines.where(…)` is `loom.assign-through-local`.
- The invariants of every part the body changed, then the aggregate's, run once, at the end of the body, not once per turn.
- The body may not change the list it walks, itself, through an operation it calls, or through the fold of an event it emits (`loom.for-changes-list`). Change it after the loop (`lines := lines.where(l => …)`) or walk a list made from it (`for l in lines.where(…) { lines -= l }`).
- A value that is no list is `loom.for-not-list`. The variable is a local like a `let`: it may not reuse the name of a parameter, of an earlier `let` or of a loop around it (`loom.duplicate-let`).
- A `return` inside the loop ends the operation.

The fold of an event takes a loop under its own rules (no `emit`, no call, no guard), so one event can carry the list its parts are built from:

```ddd
apply(e: Ordered) {
  for i in e.items { rows += Row { sku: i.sku, qty: i.qty } }
}
```

```ts
// node: each part's id is derived from the event and its place in the fold,
// so folding the stream again gives the same one
private _applyOrdered(e: Events.Ordered): void {
  for (const i of e.items) {
    this._rows.push(Row._create({ id: Ids.RowId(this._foldPartId() ?? Ids.newRowId()), parentId: this._id, sku: i.sku, qty: i.qty }));
  }
}
```

Rendered on node only; a frozen backend refuses it (`loom.target-frozen-unsupported`).

**In a `workflow`, a `commandHandler` or a `queryHandler`** it walks the rows of a read, and each row the block changes is saved at the end of its turn. The iterable is a `let`-bound `Agg.all(…)` result or that read written inline; anything else is `loom.workflow-foreach-source`.

```ddd
command CloseStale { n: int }
commandHandler CloseStale(cmd: CloseStale) {
  for t in Ticket.all(Stale(), page: { offset: cmd.n, limit: 100 }) { t.close() }
}
```

```ts
// node (logging left out)
const readTicketRepository = await ticketRepository.findStale({ offset: n, limit: 100 });
for (const t of readTicketRepository) {
  await ticketRepository.save(await closeTicket(work, t));
}
```

No other body takes a loop (`loom.for-placement`): a `function`, a `create`, a `destroy`, a projection fold, a workflow's `apply` and a domain service compute with expressions. A check over a list is one expression too: `lines.all(l => l.qty > 0)`.

## `if let` — workflow bodies only

`if let x = Agg.find(C) { … } else { … }` binds the optional result of a repository read and branches on its presence, in a `workflow`, `commandHandler` or `queryHandler` body. The row a branch changes is saved at the end of that branch.

In these bodies the variable of a `for`, an `if let` or a `match` arm may reuse a name: inside its block it hides the row the name stood for, and after the block the name is that row again (or free for a `let`). `if let n = n { … }` narrows an optional row under its own name. The generated code gives such a binding a name of its own:

```ddd
command MarkFound { t: string }
commandHandler MarkFound(cmd: MarkFound) {
  let n = Note.find(Texted(cmd.t))
  if let n = n { n.mark(1) }
}
```

```ts
// node
const n = (await notes.findTexted(t, { limit: 1 }))[0] ?? null;
const n2 = n;
if (n2 !== null) {
  const changedN2 = await markNote(work, n2, 1);
  await notes.save(changedN2);
}
```

Anywhere else it is `loom.if-let-placement` (`src/language/validators/stmt-placement.ts`), since a domain body reaches its own state through `this`:

```ddd
aggregate Order is optimisticallyConcurrent {
  operation touch() {
    if let c = code { code := c }  // loom.if-let-placement
  }
}
```

## `notFound` — the not-found answer

`notFound` / `notFound "detail"` ends a workflow or handler body with the standard ProblemDetails 404 — the same response a `getById` miss produces, because each backend raises its by-id read's own error (`AggregateNotFoundError` on node / python, `AggregateNotFoundException` on .NET / Java, the tagged `{:not_found, detail}` on Elixir). Its home is the `else` of an `if let` over a criterion read, which has no uniqueness guarantee and so no must-exist `get`:

```ddd
command EscalateOpen { customer: string }
commandHandler EscalateOpen(cmd: EscalateOpen) {
  if let t = Ticket.find(OpenFor(cmd.customer)) { t.escalate() } else { notFound "no open ticket" }
}
```

```ts
// node (Hono)
} else {
  throw new AggregateNotFoundError("no open ticket");
}
```

A bare `notFound` in an `if let` else names the lookup's aggregate (`Ticket not found`). Two placement rules: it is refused outside a workflow / handler body (`loom.not-found-placement` — an operation is called *by* a handler and refuses with `precondition` / `requires` / a declared `error` variant), and it must be the last statement of its block (`loom.not-found-unreachable` — anything after it can never run). See [`workflow.md`](../workflow.md).

## Choosing a callable kind

Pick by *what the body must be allowed to touch*, not by what feels natural to write. Each row is a different capability set; the validators below enforce the "no" cells.

| Kind | Purpose | May mutate? | Transaction scope | Routed (HTTP)? | May call resources? | Emits events? | Minimal example |
|---|---|---|---|---|---|---|---|
| aggregate `operation` | A state change on one aggregate | `this` only | One aggregate save (its own request) | `POST /api/<aggs>/{id}/<op>`; none when `private` or `internal` | No (`loom.resource-op-outside-workflow`) | Yes (`emit`) | `operation place() { status := Status.Placed }` |
| aggregate `create` / `destroy` | Factory / terminator of the root | `create`: the new instance; `destroy`: nothing | One aggregate save | `POST /api/<aggs>` / `DELETE /api/<aggs>/{id}` | No | `create`: yes; `destroy`: no (its body is empty; the gate is in the header) | `create(total: int) { emit OrderPlaced { order: id } }` |
| aggregate `apply` (`persistedAs: eventLog` only) | Pure fold of one emitted event into state | `this`; assignments and `let` only | None — runs when events are appended and replayed | No | No | No | `apply(e: OrderPlaced) { status := Status.Placed }` |
| `function` (aggregate / entity / workflow / value object) | Reusable pure calculation | No | None | No | No | No | `function isDraft(): bool = status == Status.Draft` |
| `domainService` `operation` | Cross-aggregate calculation or decision | Nothing (it may read) | None | No | No | No | `operation withTax(base: int): int { return base + base.divTrunc(5) }` |
| workflow `create` | Use-case that spans aggregates | Its own state; aggregates only through the commands it sends (`loom.workflow-changes-aggregate`) | One transaction over the whole block | `POST /api/workflows/<wf>…` | Yes, anywhere; an effect inside a transaction gets the `loom.effect-in-transaction` suggestion | Yes (orchestration-level `emit`) | `create(target: Order id) by target { … }` |
| workflow `on(e: Event)` | React to an event (saga step) | As `create` | One transaction over the whole reaction | No — driven by the event | As `create` | Yes | `on(paid: PaymentReceived) by paid.order { … }` |
| `commandHandler` | One-aggregate use-case without a workflow | Reads any aggregate of the context, changes one (`loom.command-handler-multi-aggregate`); save is implied | One transaction over the whole body | Only through an explicit `api { route … send Ctx.Record }` | Yes; an effect gets the `loom.effect-in-transaction` suggestion | Yes | `command PlaceExistingOrder { orderId: Order id }  commandHandler PlaceExistingOrder(cmd: PlaceExistingOrder): Order { … }` |
| `queryHandler` | One-aggregate read with a typed result | No (`loom.query-handler-saves`) | None | Only through an explicit `route` | Yes | No | `query GetOrder { orderId: Order id }  queryHandler GetOrder(q: GetOrder): Order { … }` |
| page / component `action` | Client-side event handler | Page `state` / `store` only | None — it runs in the browser | No (it *calls* routes, via `match await`) | No | No (UI effects such as `navigate` / `toast`) | `action bump() { count += 1 }` |

Rules of thumb: a rule about one aggregate's own state belongs in its `operation`; a calculation that reads two aggregates but writes none is a `domainService`; the moment a use-case changes a second aggregate, or needs a resource, an inbound event or an explicit transaction it is a `workflow`; a single-aggregate endpoint that needs a custom route or a resource is a `commandHandler` / `queryHandler`. Everything the table calls pure can be called from anywhere; everything that mutates is reachable only from the kinds that may mutate. All the kinds below parse and validate together:

```ddd
system Shop {
  subdomain Sales {
    context Orders has handlers {
      enum Status { Draft, Placed }
      event OrderPlaced { order: Order id }

      aggregate Order is optimisticallyConcurrent {
        total: int
        status: Status = Draft

        function isDraft(): bool = status == Status.Draft
        create(total: int) { emit OrderPlaced { order: id } }
        operation place() when status == Status.Draft {
          status := Status.Placed
          emit OrderPlaced { order: id }
        }
        destroy() { }
      }

      domainService Pricing {
        operation withTax(base: int): int { return base + base.divTrunc(5) }
      }

      workflow checkout transactional: default {
        orderId: Order id
        create(target: Order id) by target {
          send PlaceOrder { id: target }
        }
      }

      command PlaceExistingOrder { orderId: Order id }
      commandHandler PlaceExistingOrder(cmd: PlaceExistingOrder): Order {
        let o = Order.get(cmd.orderId)
        o.place()
        return o
      }
      query GetOrder { orderId: Order id }
      queryHandler GetOrder(q: GetOrder): Order {
        let o = Order.get(q.orderId)
        return o
      }
    }
  }
  api ShopApi has routes(of: Sales) {
    route POST "/orders/{orderId}/place" send Orders.PlaceExistingOrder
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  ui Web {
    page Home {
      route: "/"
      state { count: int = 0 }
      action bump() { count += 1 }
      body: Button { "+", onClick: bump }
    }
  }
  deployable api { platform: node contexts: [Orders] resources: [ordersState] serves: ShopApi port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: Web port: 3001 }
}
```

The modifiers each kind accepts (`private`, `internal`, `extern`, `requires`, `when`) are in [the callable modifier surface](#the-callable-modifier-surface) below; the per-kind detail lives in [Workflows](13-workflows.md), [Domain services & seeds](23-domain-services-and-seeds.md), [Handler bodies](#handler-bodies--commandhandler--queryhandler) and [Actions](../actions.md).

## The callable modifier surface

A named body of statements runs in `operation`, `create`, `destroy`, `apply`, `function`, `commandHandler`, `queryHandler`, a `domainService` `operation`, a workflow's `create` / `on`, and a page `action`. One table (`CALLABLE_SITES`, `src/language/callable-sites.ts`) says which modifiers and clauses each takes. Writing one a site does not take is a diagnostic that names it. Header order:

```
[private | internal] <keyword> <name>(<params>) [: <ReturnType>] [extern] [requires <expr>] [when <expr>] [rateLimited(…)] { … }
```

| site | `private` | `internal` | `extern` | `requires` | `when` | `rateLimited` |
|---|---|---|---|---|---|---|
| aggregate `operation` | yes | yes | yes | yes | yes | yes |
| `operation` of an `entity` part | — | — | — | yes | yes | — |
| `create` / `destroy` | — | yes | — | yes | — | — |
| `commandHandler` / `queryHandler` | — | — | yes | yes | — | yes |
| workflow `create` | — | — | — | yes | — | yes |
| `apply`, `function`, `domainService` `operation`, workflow `on`, page `action` | — | — | — | — | — | — |

Anything outside a row is **`loom.callable-modifier-not-allowed-here`**, and the message says what the site *is* rather than only that the modifier is wrong:

```ddd
domainService Pricing {
  operation quote(base: int): int { return base }
}
```

```
error: 'extern' is not allowed on a domain-service operation. A domain service is a
stateless, context-internal calculator: no instance to gate, no route to authorize, no
persistence to audit — and its body already refuses repository / extern / emit /
this-write. Move the rule to the aggregate operation that owns the state.
```

The two callable-*shaped* declarations that are deliberately **not** rows: `criterion` (it carries `of <T>` / `as <alias>` and is inlined at its call sites) and `component` (it returns markup, not a value). The ui-level `function` is a separate rule that is `extern` by construction — the `extern from "<path>"` clause *is* its body — so it has no modifier surface to police.

### Parameter defaults

`param: T = <expr>` parses at every callable site (one shared `Parameter` rule), but only an aggregate `operation` / `create` / `destroy` and a workflow `create` lower the default so the generated signature carries it. A `domainService` operation, a `commandHandler` / `queryHandler` and a `function` drop it — so a caller omitting the argument would reach a signature that still requires it. A default there is **`loom.param-default-unsupported`**:

```ddd
domainService Pricing {
  operation quote(base: int = 3): int { return base }
}
```

```
error: Parameter 'base' declares a default, but a domain-service operation does not
support parameter defaults: the default would be dropped and every generated signature
would still require the argument. Remove '= …' and pass the value at each call site.
```
