# Extern operations

When an aggregate's operation needs business logic that lives outside the
DSL — talking to a third-party service, picking a strategy from a config
table, calling an internal billing engine — declare it `extern`:

```ddd
aggregate Order is optimisticallyConcurrent {
    customerId: string
    status: OrderStatus
    placedAt: datetime
    contains lines: OrderLine[]

    function isMutable(): bool = status == Draft

    operation confirm() extern {
        precondition isMutable()
        precondition lines.count > 0
    }
}
```

> **Backend coverage.** `extern` *operations* now ship on **all five**
 backends — Hono, .NET, **Python**, **Java**, and **Elixir/Phoenix**.  As
> [`docs/old/proposals/extern-domain-extension-point.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/extern-domain-extension-point.md) re-homes `extern` from an
> injected application-layer handler to a domain-internal extension point, **all
> five backends** now use the **domain hook (co-located hatch file)** idiom:
> the extern op is a member of the aggregate's own lifecycle, delegating to a
> **hatch** user-owned implementation that reaches the aggregate's own
> private state directly (no injected registry, no setter widening).  Per
> backend: **.NET** a `partial`-method hook, **Java** a co-located `<Agg>Extern`
> class, **Python** a hatch hook module, **Hono** an abstract hook on
> `<Agg>Base` + a concrete subclass, and **Elixir** a generated `@behaviour` +
> an impl module — see the per-backend sections below.  A missing hook is a
> compile error (or fails loudly at runtime); an unfilled one throws.
>
> Two **frontend** extern hatches exist alongside the operation one:
> `function … extern from "…"` (a typed frontend-function hook — React, Vue,
> Svelte, Angular) and `component … extern from "…"` (hand-written page
> component — React, Vue, Svelte, Angular). On Angular the function hook imports
> the conformance shim and re-exposes it as a component member (Angular template
> expressions resolve against the component instance, never a free import), so a
> body call renders as `{{ initials(name()) }}`. The Angular **component** hook
> uses `NgComponentOutlet` — the selector-free, class-reference binding — since
> Angular has no JSX-family `<Name prop={…} />` tag AND the hand-written class's
> own `@Component({ selector })` belongs to the author, so Loom has no tag to
> spell for it: Loom re-exports the user's **named** component class through
> `src/components/_extern/<Name>.ts`, the page imports it and re-exposes it as a member,
> and a body call renders
> `<ng-container [ngComponentOutlet]="Chart" [ngComponentOutletInputs]="{ … }">`.
> The typed `<Name>.props.ts` interface (the user types their `@Input()`s
> against it) emits identically to the JSX frontends.
>
> One consequence is worth knowing before reaching for the hatch: the outlet
> sets INPUTS and has **no content-projection channel**
> (`ngComponentOutletContent` takes pre-built DOM nodes, TS-side only), so
> children passed at an Angular call site — `Chart("a", Text { "child" })` — are
> dropped, with a comment in the emitted template and a
> `loom.component-children-unsupported` warning at compile time. A **walked**
> (non-`extern`) component has no such limit: Loom emits its class and stamps
> its selector, so its call site is `<app-chart …>children</app-chart>` and the
> children land in the body's `Slot { }`. To pass children on Angular, write the
> component in Loom rather than externing it — or see **M-T1.33**, which carries
> the surface (a selector clause on `extern from`) that would lift the limit.
>
> **HEEx (Phoenix LiveView)** carries both hatches too, bound the idiomatic
> Elixir way — by MODULE, not file path (the module reference *is* the binding,
> so a missing module fails `mix compile`, the fail-fast). The module is derived
> from the `from "<path>"` clause (PascalCased segments — `"widgets/order_chart"`
> → `Widgets.OrderChart`; write `"my_app_web/widgets/order_chart"` for a
> namespaced module). A **component** renders via the built-in
> `<.live_component module={Widgets.OrderChart} id="order_chart" caption={…} />`
> (the user writes a `Phoenix.LiveComponent`; no `UiComponents` function is
> emitted for it). A **function** renders fully-qualified —
> `<%= Helpers.Format.initials(@name) %>` — so no `import`/`alias` wiring is
> needed.
>
> **Feliz (F#/Fable)** carries both hatches too — the last frontend to gain
> them — bound the same module-first way (segments of the `from` path
> PascalCased into an F# module; a missing module fails `dotnet fable`). A
> reference is emitted BARE and the single `App.fs` module `open`s exactly the
> extern modules used (only *used* names, since F# warns on an unused `open`): a
> **component** renders as `OrderChart {| caption = "Q3" |}` (an anonymous-record
> props call into the user's Feliz component function), a **function** as
> `initials(args)`. So the frontends — React, Vue, Svelte, Angular, Feliz —
> plus the Phoenix/HEEx server-render path now carry both frontend extern
> hatches; Flutter carries the extern-**function** hatch (extern components are
> deferred there).

An `extern` operation's body contains **only** `precondition` statements
— no assignment, no `emit`, no collection mutation.  The framework owns
the surrounding plumbing:

```
load aggregate → run preconditions → call user handler → run invariants → save → drain events
```

The user handler decides what actually happens.

## .NET (ASP.NET Core + Mediator)

On .NET an extern operation is a **domain extension point** — a partial-method
hook the aggregate *owns* — not an injected application-layer handler.  The
generated aggregate is `sealed partial`; its `Confirm(...)` method runs the
preconditions, calls a `private partial ConfirmCore(...)` hook, then re-asserts
invariants:

```csharp
// generated <Context>/Domain/Orders/Order.cs — sealed PARTIAL, setters stay private
public sealed partial class Order
{
    public OrderStatus Status { get; private set; }

    public void Confirm()
    {
        if (!(this.IsMutable())) throw new DomainException("Business rule violated");
        ConfirmCore();          // ← the hand-written domain hook
        AssertInvariants();     // ← the aggregate's own guard still fires
    }

    private partial void ConfirmCore();   // extension point (extended partial → must be implemented)
}
```

You implement the hook in the **co-located hatch** partial
`<Context>/Domain/Orders/Order.Extern.cs`.  Because the hook is a *member* of `Order`, it
reaches the aggregate's own `private` state natively — no setter widening:

```csharp
// <Context>/Domain/Orders/Order.Extern.cs — a MEMBER of Order → full private access
public sealed partial class Order
{
    private partial void ConfirmCore()
    {
        // Your business decision — talk to the billing engine, etc.
        Status = OrderStatus.Confirmed;                       // private setter, reached natively
        _domainEvents.Add(new OrderConfirmed(Id, DateTime.UtcNow));
    }
}
```

There is no injected `I<Op><Agg>Handler`, no dev-stub, no `[ExternHandler]`
attribute, no Scrutor scan, and **no `I<Agg>Mutator`** — the aggregate's setters
stay plain `private` for *every* aggregate (finding S10 is fixed by
construction, not contained: no external holder ever gets write access).  The
auto Mediator command handler simply calls `aggregate.Confirm()` directly, and
a workflow op-call is likewise a plain `order.Confirm()`.

`Order.Extern.cs` is a **hatch file**: `ddd scaffold` writes it only when it is missing
(each `ConfirmCore` body `throw`s `NotImplementedException` until you fill it)
and **never overwritten** — its existence is the whole state; nothing in the
file marks it.  The hook is declared `private partial`, an
*extended* partial method — so a **missing** implementation is a **compile
error**, not a silent no-op:

```
<Context>/Domain/Orders/Order.cs(58,26): error CS8795: Partial method 'Order.ConfirmCore()'
must have an implementation part because it has accessibility modifiers.
```

An **unfilled** implementation is a loud runtime `NotImplementedException` (never
the silent success the old dev-stub reported).  Both directions fail loudly.

## Hono (TypeScript)

The `extern` operation is a **domain extension point that is a member of the
aggregate** — not an injected handler.  The generator splits the aggregate into
two files:

- `<context>/<agg>.base.ts` — the regenerated `abstract class <Agg>Base`.  The
  operation method runs the framework flow and calls a `protected abstract`
  hook; fields are `protected` (no app-wide setter):

  ```ts
  export abstract class OrderBase {
    protected _status: OrderStatus;
    // ...
    public confirm(): void {
      this.checkConfirm();     // preconditions
      this.confirmExtern();    // your hook
      this._assertInvariants();
    }
    /** Extension point for `extern` operation `confirm`. */
    protected abstract confirmExtern(): void;
    protected _raiseEvent(ev: Events.OrderConfirmed): void { /* ... */ }  // what the hook may raise
  }
  ```

- `<context>/<agg>.extern.ts` — the **hatch** concrete `class <Agg> extends
  <Agg>Base` you own.  `ddd scaffold` writes it once (default hook `throw`s loudly)
  and nothing overwrites it.  `<context>/<agg>.ts` stays generated: it re-exports
  your class, so every import of `<context>/<agg>` reaches it, and the path is
  never yours under one model and generated under another.  Fill in each `*Extern` method: it is a MEMBER of the
  aggregate, so it reaches the aggregate's own state directly (no editor, no
  setters):

  ```ts
  // This file is yours: it is written only when it is missing, and …
  import { OrderBase } from "./order.base.js";
  import { OrderStatus } from "./value-objects.js";

  export class Order extends OrderBase {
    protected override confirmExtern(): void {
      this._status = OrderStatus.Confirmed;                 // mutate directly
      this._raiseEvent({ type: "OrderConfirmed", order: this._id, at: new Date() });
    }
  }
  ```

**Calling another operation from the hook.** `this.lift(5)` runs `lift` without its
`requires`: that gate is asked by whoever calls, and here the caller is your code.  For each
operation with a `requires`, the base class has a `protected` twin that asks first, and the
hook is handed the caller for it:

```ddd
operation lift(to: int) requires currentUser.role == chief { total := to }
operation adjust(to: int) extern { }
```

```ts
protected override adjustExtern(to: number, currentUser: User): void {
  this.lift$called(to, currentUser);   // 403 for a caller `lift` refuses, and nothing is stored
}
```

Everyone still imports the concrete `Order` from `<context>/order`, so nothing
else changes.  Because `confirmExtern` is `abstract`, a **missing implementation
is a compile error** (and, if a stub is left in, a loud runtime `throw`) — and a
newly-added `extern` op fails the build until its hook is written.  There is no
handler registry, no `register*` call, and no boot-time verify.  S10 is fixed by
construction: fields are `protected` (writable only inside the aggregate's own
class hierarchy), so `order.status = …` never type-checks elsewhere in the app.
Your class is inside it: it can write a field the model marks `stamped`, and the
compiler does not read your code, so leave those to their `stamp` rule.

The route (and any workflow) runs the operation exactly like a non-extern one, through
its gated function:

```ts
const aggregate = await repo.getById(Ids.OrderId(id));
// the gate, then the method: preconditions → hook → invariants
await repo.save(await confirmOrder(work, aggregate));
```

## Elixir/Phoenix (plain Ecto)

Elixir uses a **co-located domain extension point** rather than an injected
handler registry: the extern op is a member of the aggregate's own module tree,
scaffolded once and owned by you thereafter.  Two files are generated per
aggregate that has an extern op:

- **`<Ctx>.<Agg>Extern`** (`lib/<app>/<ctx>/<agg>_extern.ex`) — a generated
  `@behaviour` with one `@callback` per extern op.  Regenerated every run, so it
  always tracks the operation signatures.
- **`<Ctx>.<Agg>ExternImpl`** (`lib/<app>/<ctx>/<agg>_extern_impl.ex`) — the
  hand-written implementation.  **Scaffolded once** with a raising stub, then
  **yours** — a `generate system` re-run never overwrites it (see
  *Regeneration preservation* below).

For the `confirm()` extern op above, the generated behaviour + delegating
context is:

```elixir
# lib/sales/sales/order_extern.ex — generated behaviour (one @callback per op)
defmodule Sales.Sales.OrderExtern do
  @callback confirm(Sales.Sales.Order.t(), map()) ::
              {:ok, Sales.Sales.Order.t()} | {:error, term()}
end

# lib/sales/sales.ex — the context delegates the op to the user hook
def confirm_order(%Sales.Sales.Order{} = record, params) when is_map(params) do
  with :ok <- ensure(is_mutable(record), :precondition_failed),
       {:ok, record} <- Sales.Sales.OrderExternImpl.confirm(record, params) do
    record
    |> Ecto.Changeset.change(%{})
    |> Ecto.Changeset.force_change(:status, record.status)
    # …one force_change per scalar column, off the returned struct…
    |> Sales.Sales.OrderRepository.persist_change()
  end
end
```

The scaffolded impl **fails loudly** until you fill it in — a missing
implementation is an HTTP 500 with a clear message, never a silent success:

```elixir
# lib/sales/sales/order_extern_impl.ex — a hatch file, yours to edit
# This file is yours: it is written only when it is missing, and
# regeneration never overwrites it …
defmodule Sales.Sales.OrderExternImpl do
  @behaviour Sales.Sales.OrderExtern

  @impl true
  def confirm(%Sales.Sales.Order{} = record, _params) do
    # Replace the raise with your logic — mutate the struct and return {:ok, record}:
    {:ok, %{record | status: :Confirmed}}
    # raise "extern operation `confirm` on Order is not implemented — …"
  end
end
```

The hook runs **after** the preconditions and **before** the framework
re-asserts invariants and persists (the same load → preconditions → hook →
invariants → save flow as the other backends).  Mutate the struct and return
`{:ok, record}`; the context persists every scalar column off the returned
struct via `force_change`.  Return `{:error, term}` to abort the write.
Adding a *new* extern op later regenerates the behaviour with a new `@callback`
the impl file doesn't yet satisfy, so `mix compile
--warnings-as-errors` fails until you implement it — loud at compile time too.

> Scope: the Elixir hook persists **scalar columns**.  Mutating a containment
> or reference collection from an extern impl is a follow-up.

### Regeneration preservation (hatch files)

Every extern impl file on every backend is a **hatch file**
(`src/util/hatch.ts`).  The emitter builds its stub next to the generated code
that calls it, and the stub leaves generation in a map of its own, separate from
the generated files: a path is either generated or the user's, never both.
`ddd generate system` never writes a hatch file.  While one the model calls for
is missing it refuses and names it; `ddd scaffold <file.ddd> -o <out>` writes
the missing stubs and never touches an existing file.  Nothing inside the file
and nothing in the output records it — the file's existence is the whole state
([`tools.md`](tools.md#regeneration-what-generate-reads-writes-and-leaves)).

On React with the `shadcn` pack the frontend modules are hatch files too: the
`component … extern from` and `frame: extern from` modules, and the
`function … extern from` modules (one export per declaration of a path, each
typed by its generated signature and throwing until it is written).

## Java (Spring Boot / JPA)

Java uses the same **co-located domain extension point** as Elixir — the extern
op is a member of the aggregate's own lifecycle, delegating to a hatch
hook you own.  One file is generated per aggregate that declares an extern op:

- **`<Agg>Extern`** (`.../<context>/domain/<Agg>Extern.java`) — a **hatch**
  class co-located with the aggregate (SAME package → it reaches the entity's
  package-private fields + `raiseEvent` natively; Java never had the .NET/Hono
  S10 setter leak, so no widening is needed).  One `static` method per extern op,
  taking the loaded aggregate.  Scaffolded once with a loud-throwing stub, then
  **yours** — a `generate system` re-run never overwrites it.

The generated aggregate method runs the preconditions, delegates to the hook, and
re-asserts invariants (the same load → preconditions → hook → invariants → save
flow as the other backends):

```java
// Order.java (generated) — the extern op is a real aggregate method
public void confirm() {
    if (!(this.isMutable())) throw new DomainException("Business rule violated");
    OrderExtern.confirm(this);   // ← delegate to the co-located hook
    this.assertInvariants();    // ← invariants re-run, always
}
```

The scaffolded hook **fails loudly** until you fill it in — a missing
implementation is a 500 with a clear message, never a silent success:

```java
// orders/domain/OrderExtern.java — a hatch file, yours to edit
// This file is yours: it is written only when it is missing, and
// regeneration never overwrites it …
package com.example.orders.domain;

final class OrderExtern {
    private OrderExtern() {}

    static void confirm(Order order) {
        // Reaches Order's package-private fields directly; raise events via
        // order.raiseEvent(...).  The framework re-asserts invariants + saves.
        order.status = OrderStatus.Confirmed;
        order.raiseEvent(new OrderConfirmed(order.id(), java.time.Instant.now()));
        // throw new UnsupportedOperationException("extern operation `confirm` …");
    }
}
```

The service (and any workflow's `order.confirm()`) calls the op directly —
`repository.getById(id)` → `aggregate.confirm()` → `repository.save(...)` — with
no injected handler and no DI.  Adding a *new* extern op later regenerates the
aggregate with a `<Agg>Extern.<newOp>(...)` call the hatch file doesn't
yet define, so `gradle testClasses` fails until you implement it — loud at
compile time too.

## When to reach for `extern`

Use `extern` when the *decision* belongs outside the model — pricing,
risk scoring, fraud rules, calls to a system of record you don't own,
or anything else that should be unit-testable in isolation from the
aggregate.  Keep the *invariants* on the aggregate — `extern` is for
the choice, not for relaxing the rules.

For purely internal mutations (toggle a flag, append an item) plain
`operation` is simpler and faster: no DI surface, no extra interface,
no separate user file to maintain.

### Migration — an extern op that calls an external service → `extern commandHandler`

An extern *operation* is now **pure domain logic** the DSL can't express (case 1):
compute a score, apply a bespoke state transition — code that runs *inside* the
aggregate's lifecycle and touches only its own state.  If your extern op instead
**calls out to an external service** (case 2 — a billing engine, a VCS sync, a
third-party API — e.g. a `syncFromVcs()`), that is an *application-layer*
concern, not a domain hook: it belongs in an
[`extern commandHandler` / `extern queryHandler`](#extern-application-layer-handlers-commandhandler--queryhandler)
(below), which orchestrates from the application layer and can inject the port
it needs.  Re-home such an op by deleting it from the aggregate and declaring a
`commandHandler SyncFromVcs(…) extern;` routed from your `api`.

## Calling an extern from a workflow

A workflow sends the command whose handler calls the extern op, as for any
other public operation:

```ddd
workflow PlaceAndConfirm {
  create(orderId: Order id) {
    send ConfirmOrder { id: orderId }   // confirm() is extern — the aggregate runs the dance
  }
}
```

The generators emit the same lifecycle the auto HTTP route does on **every
backend**: load → preconditions → user hook → invariant re-assertion → save.
`extern` is aggregate-owned on all five backends, so the handler's op-call is a
plain `o.confirm()` — the operation method runs preconditions → hook → invariants internally, identical to a
non-extern op-call, with no injected handler or dispatch dance.

Parameterized externs work too — the command carries the domain-typed args and
its handler passes them straight to the aggregate method
(`o.deduct(cmd.amount)`).

## `extern` application-layer handlers (commandHandler / queryHandler)

The `extern` operations above are the aggregate-*member* escape hatch (business
logic inside one aggregate's lifecycle). The **application-layer** twin is a
`commandHandler … extern` / `queryHandler … extern` — the "case-2" home:
**one external-service call around one aggregate**, at the application layer,
routed straight from an `api`. Like an extern operation its DSL body holds only
gates; Loom scaffolds a **user-owned impl file once** and the generated
dispatch calls it, preserving your implementation across regenerations.

```ddd
subdomain Sales {
  context Ordering has handlers {
    aggregate Order is optimisticallyConcurrent { code: string }
    event OrderPlaced { order: Order id }

    // The signature is the contract; the impl is yours.  The body, when
    // there is one, holds only the `requires` gates checked before it runs.
    command PlaceOrder { code: string }
    commandHandler PlaceOrder(cmd: PlaceOrder): Order id extern requires cmd.code != "";
    query GetQuote { sku: string }
    queryHandler   GetQuote(q: GetQuote): string extern;   // external read-projection
  }
}

api SalesApi has routes(of: Sales) {
  route POST "/orders"       send Ordering.PlaceOrder
  route GET  "/quotes/{sku}" send Ordering.GetQuote
}
```

A non-extern handler still requires a `{ … }` body. An `extern` one is either
bodyless (`;`) or carries a **gates-only** body: `requires` statements, checked
in order against the caller before the hand-written impl runs, and answered 403
when one refuses — the same gate a bodied handler leads with. Under
`enforcement: denyByDefault` a routed `extern` handler declares its gate this
way. Any other statement belongs in the impl file
(`loom.extern-handler-has-body`); a non-extern handler written `;` is
`loom.handler-missing-body`. The gate renders on node; a frozen backend refuses
it (`loom.target-frozen-unsupported`).

On node the impl returns **domain values** and never writes the wire form. The
generated route puts them on the wire as it does a bodied handler's: an amount at
its fixed scale, an instant in its canonical spelling, a value object without its
`secret` fields, and every `mask unless` field the caller may not read as null.
`<Name>Result` says what to return:

| Declared result | What the impl returns |
|---|---|
| `Order`, or its record `OrderResponse` | the `Order` it loaded or created |
| `Order[]`, `Order?`, `Order paged` | `Order[]`, `Order \| null`, `{ items: Order[], page, pageSize, total, totalPages }` |
| `Summary`, a record or projection row | an object with its fields: a `Decimal`, a `Date`, a value object's class |
| `money`, `datetime`, `Price` | `Decimal`, `Date`, the class `Price` |
| `Order or Summary or OutOfStock` | one variant, tagged by its `type`: `{ type: "Order", value: order }`, `{ type: "Summary", ...fields }`, `{ type: "OutOfStock", sku }` |

In a variant, a record's or value object's fields stand beside `type`; anything
else goes under `value`. A result that does not fit is a `tsc` error in the impl.
`<Name>Result` spells an aggregate `ReadOnlyOrder`, the row without its
operations; an `Order` fits it, and so does a row a repository loaded.

A body that returns nothing where a value is promised (`return found[0]!`) breaks its
contract: the request fails with a 500, its writes roll back, and the log names the
handler. To answer 404, throw `AggregateNotFoundError`; to answer `null`, declare the
result optional.

A body written before the route serialized its result returned an aggregate's
fields beside `type`. It returns the row now:

```ddd
query Either { id: Employee id }
queryHandler Either(q: Either): Employee or Gone extern;
```

```ts
// before
return { type: "Employee", id: e.id, name: e.name, salary: e.salary, rowVersion: e.rowVersion };
// after
return { type: "Employee", value: e };
```

The old form does not compile, and neither does a value already spelled for the
wire (`"2.5000"` for a `money`): `tsc` reports it at the `return`, or at the call
in the generated route when the body declares its own result type.

### A field left out, and `null` (node)

A command field that is optional and has no default of its own reaches a `commandHandler`'s
body as the caller sent it: left out is `undefined`, `null` is `null`. So a body that hands it
to a create keeps the two apart, as a handler written in Loom does:

```ddd
aggregate Shelf has crud { label: string  slots: int? = 7 }
command PutShelf { label: string  slots: int? }
commandHandler PutShelfNow(cmd: PutShelf): Shelf id extern;
```

```ts
// generated: stock/put-shelf-now-handler-contract.ts
export type PutShelfNowRequest = { label: string; slots?: number | null | undefined };

// yours: stock/put-shelf-now-handler-impl.ts
const shelf = await newShelf(ctx.work, { label: request.label, slots: request.slots });
// {"label":"a"} stores 7, {"label":"a","slots":null} stores null
```

Where the difference does not matter, test both at once: `request.slots == null`.

### Changing a row (node)

`ctx.work` is the value the generated functions take, and a row changes only
through them ([D-GATED-WRITES](decisions/D-GATED-WRITES.md)). Each aggregate has one
module, `<context>/<aggregate>.gates.ts`; its functions check the gate of the act, then
run it:

| Act | In a command's body |
|---|---|
| operation | `await orders.save(await shipOrder(ctx.work, order, "DHL"))` |
| create | `await orders.insert(await newOrder(ctx.work, { code }))` |
| remove | `await orders.remove(await destroyOrder(ctx.work, order))` |

```ddd
command ShipByHand { id: Order id }
commandHandler ShipByHand(cmd: ShipByHand): string extern;
```

```ts
// sales/ship-by-hand-handler-impl.ts — yours
import { shipOrder } from "./order.gates";
import type { ShipByHandCtx, ShipByHandRequest, ShipByHandResult } from "./ship-by-hand-handler-contract";

export async function shipByHandImpl(request: ShipByHandRequest, ctx: ShipByHandCtx): Promise<ShipByHandResult> {
  const { orders } = ctx.repositories;
  const order = await orders.getById(request.id);
  await orders.save(await shipOrder(ctx.work, order, "DHL"));
  return order.code;
}
```

A caller the gate refuses gets 403, and the transaction rolls back. A loaded row has no
operations and no field you can assign (`order.ship("DHL")` and `order.code = "x"` do
not compile), and a repository takes back only what a gated function returned.
The repository checks that when the body runs, too, so a cast or an `any` fails with a 500
and stores nothing. The same goes for a row whose operation threw partway: load it again.
Code that catches a failed `save` or `saveAll` loads the rows again, too, all of them for a
`saveAll`: the repository undid the whole call. An act on the old object throws, and so does a
save of it. A row that was new has to be made again.
Reading a row twice in one request answers the same object, with the changes made on it;
saving it a second time with no act in between does nothing.

The act asks the write row rules (`allow write own on Order`) as well, however the body read
the row: `findById`, `all` and an `ignoring` find answer rows the caller may only read, and
`shipOrder` answers 404 for those, as the generated route does.

Call an `ignoring tenantOwned` find before the body's first write. Such a find sees committed
rows only, and after a write it would also answer the rows this transaction has not committed.
In a `.ddd` body that order is [refused](tenancy.md#ignoring-and-the-tenant-filter) by the
compiler; in a hand-written one the find throws when the transaction has already stored a row,
its caller's writes included, and the request answers 500. A write that failed and was caught
counts too.

A `queryHandler` reads: its repositories have their reads alone, and its `ctx` has no
`work`, so it can neither act on a row nor store one. A body that writes does not compile
there, and belongs in a `commandHandler`:

```
get-quote-handler-impl.ts: error TS2339: Property 'work' does not exist on type 'GetQuoteCtx'.
get-quote-handler-impl.ts: error TS2339: Property 'save' does not exist on type 'OrderRepositoryPort'.
```

`ctx.repositories` is all a hand-written body reads from. A projection's rows or a
workflow's instances are read by a handler written in the model.

Who the caller is cannot be changed either: `ctx.currentUser`, and the lists in it, are
read-only, and an assignment past the compiler fails with a 500.

```
put-handler-impl.ts: error TS2540: Cannot assign to 'role' because it is a read-only property.
```

To adapt a body written before this:

```ts
// before
const order = Order.create({ code: request.code });
order.ship("DHL");
await ctx.repositories.orders.save(order);
// after
const order = await newOrder(ctx.work, { code: request.code });
await ctx.repositories.orders.insert(await shipOrder(ctx.work, order, "DHL"));
```

An `extern` handler may declare an expected failure, `T or E`, like a bodied
one. The impl returns one variant, tagged by its `type`; an `error` variant
keeps nothing — the unit of work rolls back and no `ctx.emit` event is
dispatched — and is answered at its mapped status (`httpStatus E -> <code>`)
as problem+json, exactly as a bodied handler's error arm:

```ddd
error OutOfStock { sku: string }
command Reserve { sku: string }
commandHandler Reserve(cmd: Reserve): Order id or OutOfStock extern;
```

```ts
export async function reserveImpl(
  request: { sku: string },
  ctx: ReserveCtx,
): Promise<{ type: "OrderId"; value: Ids.OrderId } | { type: "OutOfStock"; sku: string }> {
  const order = await newOrder(ctx.work, { customerId: request.sku, status: "reserved" });
  await ctx.repositories.orders.insert(order);
  if (!(await inStock(request.sku))) return { type: "OutOfStock", sku: request.sku }; // rolled back
  return { type: "OrderId", value: order.id };
}
```

A declared error on a hand-written handler renders on node; a frozen backend
refuses it (`loom.target-frozen-unsupported`).

Each backend expresses the same intent idiomatically — the generated dispatch
wires the route + DTO exactly as a normal handler but calls a hatch file —
a user-owned impl instead of a DSL-lowered body:

| Backend | Generated dispatch | User-owned impl (hatch file) |
|---|---|---|
| Hono | the route (or the record's `dispatch<Record>` entry) runs the generated wrapper — gates, one transaction for a command, the call as `(request, ctx)`, the events `ctx.emit` raised (a durable one is recorded in the transaction), commit, then their delivery — inside a log event and a span | `<context>/<kebab>-handler-impl.ts` — `throw new NotImplementedError(...)`, answered 501 `problem.not-implemented`; its `<Name>Ctx`, `<Name>Request` and `<Name>Result` types are generated beside it in `<kebab>-handler-contract.ts` (records they name in `record-types.ts`) |
| .NET | the Mediator handler runs the generated wrapper — gates, one transaction for a command, the call as `(request, ctx)`, commit, then the events `ctx.Emit` raised — inside a log event and an `Activity`; it ctor-injects `I<Name>Handler`, the port whose one method takes the generated `<Name>Request` and `<Name>Ctx` (`Repositories`, `Emit`, `CurrentUser` when the host requires sign-in), declared beside it in `<Context>/Application/Handlers/I<Name>Handler.cs`; Scrutor registers the `[ExternHandler]` impl + a startup verify | `<Context>/Application/Handlers/<Name>ExternHandler.cs` — `Handle(request, ctx, cancellationToken)` throwing `ExternNotImplementedException`, answered 501 `problem.not-implemented` |
| Java | the `@Service` handler runs the generated wrapper — gates, one transaction for a command, the call as `(request, ctx)`, commit, then the events `ctx.emit` raised — inside a log event and a span; it ctor-injects `<Name>Port` (Spring auto-wires), whose one method takes the request (the dispatched record, else a generated `<Name>Input`) and `<Name>Ctx` (`repositories()`, `emit`, `currentUser()` when the host requires sign-in), generated beside it | `<Name>HandlerImpl.java` — `handle(request, ctx)` throwing `NotImplementedException`, answered 501 `problem.not-implemented` |
| Python | `app/<context>/service.py` (and the record's `handle_<record>`) runs the generated wrapper — gates, the request's session as the unit of work, the call as `(request, ctx)`, then the events `ctx.emit` raised — inside a log event and a span; the request class and `<Name>Ctx` (`repositories`, `emit`, `current_user` when the host requires sign-in) are generated beside it in `app/<context>/impl/<snake>_ctx.py` | `app/<context>/impl/<snake>_impl.py` — `async def <snake>_impl(request, ctx)` raising `ExternNotImplementedError`, answered 501 `problem.not-implemented` |
| Elixir | `Handlers.<Name>.run` runs the generated wrapper — gates, the ambient `Repo.transaction` for a command, the call as `handle(request, ctx)`, commit, then the events `ctx.emit` raised, dispatched by `<App>.Platform.PostCommit` — inside a log event and an OpenTelemetry span; the request (an atom-keyed map of the record's fields, or of the declared parameters) and `ctx` (`repositories`, `emit`, `current_user` when the host requires sign-in) are typed by the generated `<Name>Port` behaviour in `handlers/<snake>_port.ex`; `Application.get_env` lets config swap the impl | `lib/<app>/<ctx>/handlers/<snake>_impl.ex` — `@behaviour <Name>Port`, `handle(request, ctx)` raising `NotImplementedError`, answered 501 `problem.not-implemented` |

The impl file's path is **deterministic and stable** — a rename would orphan
your code, so it never changes. The stub **fails loudly** (throws/raises) until
you fill it in, so a forgotten implementation surfaces as a 500 naming the file,
never a silent no-op (Hono answers 501 `problem.not-implemented`). The generated
Hono impl for the example above:

```ts
// sales/place-order-handler-contract.ts — generated, rewritten on every build
import type * as Ids from "./ids";
import type * as Events from "./events";
import type { HandedOrderRepository } from "./repository-ports";
import type { StoreCaller } from "../platform/auth/callers";
import type { User } from "../platform/auth/user-types";
import type { HandedWork } from "../platform/work";

export interface PlaceOrderCtx {
  work: HandedWork<StoreCaller>; // what a gated function takes
  repositories: { orders: HandedOrderRepository };
  emit(event: Events.OrderPlaced): void; // the events this body may raise, `never` for none
  currentUser?: User; // when the deployable requires auth
}
export type PlaceOrderRequest = { code: string };
export type PlaceOrderResult = Ids.OrderId;
```

```ts
// sales/place-order-handler-impl.ts — yours
// This file is yours: it is written only when it is missing, and
// regeneration never overwrites it …
import { NotImplementedError } from "../kernel/errors";
import type { PlaceOrderCtx, PlaceOrderRequest, PlaceOrderResult } from "./place-order-handler-contract";

export async function placeOrderImpl(request: PlaceOrderRequest, ctx: PlaceOrderCtx): Promise<PlaceOrderResult> {
  throw new NotImplementedError("extern commandHandler 'PlaceOrder' is not implemented — fill in sales/place-order-handler-impl.ts");
}
```

A model change reaches your file through the contract: an incompatible one
(a different result type, a removed member you use) is a `tsc` error in your
body; a compatible one changes nothing you wrote.

`request` is the handler's one declared `command` / `query` record, or the
declared parameters as one object keyed by name. `ctx.repositories` are the
context's repositories on the handler's transaction, so tenant scope, row rules
and audit apply to every write as in a generated body; an error thrown by the
body rolls the transaction back.

`ctx.emit` takes the events the same handler written in the model could raise: those of its
own context, without the [shared ones](tenancy.md#tenant-less-bodies) under a tenancy.
`_raiseEvent` takes those its aggregate could: the shared ones too where the aggregate is
shared. That is node's; a frozen backend types them all. `tsc` refuses any other event, and one
that got past the types is refused as it is raised, or as the save takes the events off the
aggregate: the transaction rolls back and the request answers 500. A save reads the events
raised, not an overridden `pullEvents`.

```
tell-handler-impl.ts: error TS2322: Type '"Announced"' is not assignable to type '"Told"'.
```

A hand-written handler in a context with write rules (`write X requires …`, `allow write …`,
`deny write …` or a share) is supported on `platform: node`; the frozen backends refuse it
(`loom.target-frozen-unsupported`). There, an operation's own `requires` is asked by the
generated route only: a body that calls the operation has to ask it.

On node the unit of work lasts as long as the body. Three mistakes store nothing, and
the log names them:

- a save, or any other store call, without its `await`: the transaction waits for
  the call, then rolls back, and the request answers 500 with `a store call was not
  awaited, so its transaction was rolled back` in the log;
- a store used after its request has answered: `a store was used after the work it was
  opened for ended`. A request that awaits the call, because it uses a store an earlier
  one kept in a module variable, answers 500 and rolls back. A call nobody awaits, in a
  timer for example, writes nothing: the server goes on, logs `late_store_call` with the
  stack that called the store, and counts it in `domain_faults_total`;
- a row an earlier request loaded or made, kept in a module variable: an act and a save
  answer 500 with `this row was not loaded or made in this request`. What one caller may
  read or change says nothing about the next one, so load the row again.

A row that belongs to a tenant is changed and stored by a caller of that tenant only. A
handler a workflow runs twice, the second time inside `with currentTenant = …`, gets a
500 with `this row belongs to another tenant than the one the caller works in` for a row
it kept from its first call.

A query handler that answers `T paged` builds the page itself, so its request also
carries what the caller asked for: `page` and `pageSize` (bounded and defaulted as on
a generated paged route), `sortKey` (any text, `""` by default) and `sortDir` (`"asc"`,
`"desc"` or `""`). The route parses and publishes them as query parameters, the last two
as `sort` and `dir`, which a model does not write (`loom.paged-param-reserved`), and the
page goes out as the body returned it. One of the four that the handler or its record
declares is the author's own. Only `platform: node` renders it; the frozen backends refuse such a handler (`loom.target-frozen-unsupported`).

```ddd
query QuotesUpTo { most: int }
queryHandler QuoteList(q: QuotesUpTo): Quote paged extern;
```

```ts
export type QuoteListRequest = { most: number; page: number; pageSize: number; sortKey: string; sortDir: string };
```

Use it when the *whole* handler is an outbound call (a payment gateway, a quote
service, an external search) rather than a DSL-expressible load→mutate→save. For
that, write a normal bodied `commandHandler` / `queryHandler`.

### What a hand-written file may not do (node)

`ddd generate system` reads the hand-written files before it writes anything, and refuses, with file and line, when one

- imports what only generated code may use: the database handle and the tables, the makers of a caller or a `work`, the modules that say who a request runs for (`platform/auth/…`, and `platform/obs/als` but for `requestLog`), a repository's class, the serializer's marks;
- imports an aggregate's class (an `extern` operation's own file may extend its own aggregate);
- casts a row to `Changed…`, `New…`, `Removed…` or `Loaded…`;
- imports `hono` or `@hono/…` as a value; `import type` is allowed.

It judges the `extern` implementations and every hand-written file they import, whatever the file is called. `--dry-run` and `--check` refuse as well; `--merge` only warns, because it is what brings a new stub into an old file. Nothing generated depends on what a hand-written file says.

Hand-written code is trusted code: it runs in the app's own process and could build a caller of its own if it set out to, so neither this check nor the ones at run time are a sandbox. The check stops mistakes, not a determined author: `as any`, `as never` and a cast through a type of your own pass. It covers node only; the hand-written files of the other backends are not judged.

### Calling an address a user typed in (node)

A webhook a customer registers, an "import from this address" box, an HTTP step in a
workflow: the server calls an address its caller chose. The server can reach what the
caller cannot: other containers, the database host, a cloud metadata address such as
`169.254.169.254` that hands out credentials. This is server-side request forgery (SSRF).
Checking the host name is not enough, because a public name can resolve to an internal
address, resolve differently the second time, or redirect to one.

Every node project that binds an adapter gets `fetchOutside` in
`platform/fetch-outside.ts`. Call it in the adapter for any address that came from
outside, and return a refusal as the port's declared error:

```ddd
error AddressRefused { reason: string }
payload Delivered { status: int }
port Webhooks {
  effect deliver(url: string, body: string): Delivered or AddressRefused
}
```

```ts
// adapters/http-webhooks.ts — yours
import { fetchOutside } from "../platform/fetch-outside";
import type { Billing$Webhooks, HttpWebhooksSettings } from "../platform/resources/ports";

export function httpWebhooks(_settings: HttpWebhooksSettings): Billing$Webhooks {
  return {
    async deliver(url, body, opts) {
      const answer = await fetchOutside(url, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": opts.idempotencyKey },
        body,
      });
      if (answer.refused) return { type: "AddressRefused", reason: answer.refused };
      return { type: "Delivered", status: answer.response.status };
    },
  };
}
```

| `answer.refused` | When |
| --- | --- |
| `invalid-url` | not a URL, not `http` or `https`, or one with a user name or password |
| `internal-address` | the host is, or resolves to, a loopback, private, link-local, shared or reserved address, in IPv4 or IPv6, or Azure's host address `168.63.129.16` |
| `too-many-redirects` | more redirects than `redirects` allows |
| `too-large` | the answer is longer than `maxBytes` |

- The connection goes to the address that was checked; the name is not resolved again.
- A redirect is not followed: the 3xx is the answer. `redirects: n` follows up to `n`,
  each checked like the first address. On the way to another origin only `accept`,
  `accept-language`, `content-type` and `user-agent` are kept, so no key or token goes along;
  a 307 or 308 does send the body again, as `fetch` does.
- `timeoutMs` is 8 seconds and `maxBytes` 1 MB unless you say otherwise. `answer.response`
  has `status`, `headers`, `bytes`, `text()` and `json()`, the body already read.
- A server that cannot be reached, or is too slow, throws, so the port call answers 502.
- A refusal and a call that throws answer differently, which tells a user which internal
  names exist. An adapter that shows its users the reason should show one text for both.
- Each refusal is logged as `outside_fetch_refused` with the reason and the host.

`OUTSIDE_FETCH_ALLOW` names the internal hosts a deployment allows on purpose, separated by
commas, each `host` or `host:port` exactly as the address spells it. It is empty by default,
and compose passes it through. Every user can then reach those hosts, so keep it short.

A plain `fetch` stays right for an address the model or the deployment sets, such as an
adapter's `baseUrl`. Nothing stops an adapter from calling `fetch` with a user's address, so
also limit where the container may connect, with a network policy in the cluster: it covers
the call someone forgot. It also covers the deployment's own public address, which counts as
public here, so a user can have the server call its own public URL.
<!-- gate: `test/kit/node-fetch-outside.test.ts`, `test/fixtures/corpus/ports.ddd` -->
