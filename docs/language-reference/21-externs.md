# 21. Externs

The escape hatches from the model to hand-written code, each with a typed boundary Loom generates and checks. Five seams: a [`port`](#port-and-adapter) (an outside system declared as typed operations, implemented by a hand-written `adapter`), an `extern` **operation** (the body declares only its preconditions; the aggregate runs them, then calls a co-located hook you own), an `extern` **commandHandler / queryHandler** (a bodyless application-layer handler whose impl file you own — the home for "one external-service call around one aggregate"), an `extern` **component** (a page region rendered by a hand-written module against a generated props interface), and an `extern` **function** (a typed pure frontend function with a generated signature + conformance shim). Reach for `extern` when the *decision* belongs outside the model — pricing, fraud scoring, a call to a system of record — while the invariants stay on the aggregate.

> **Grammar:** `Operation`, `CommandHandler` / `QueryHandler` (`extern?` after the whole signature — parameters, then return type — before the gates and the body or `;`), `Component` (`extern?='extern' 'from' externPath`), `UiFunction` (`'extern' 'from' externPath`) · **Validators:** `loom.extern-body-not-precondition`, `loom.extern-on-private-operation`, `loom.extern-handler-has-body`, `loom.handler-missing-body`, `loom.extern-component-has-body`, `loom.component-missing-body`, `loom.extern-function-shadows-stdlib`, `loom.user-component-deferred-target` · **Docs:** [`../extern.md`](../extern.md)

An extern operation's body is **gates only** — `requires` and `precondition` statements, no assignment, no `emit`, no collection mutation (`loom.extern-body-not-precondition` names the offending statement kind; `extern` on a `private` operation is `loom.extern-on-private-operation`). The aggregate owns the surrounding lifecycle and your hook owns the mutation:

```
load aggregate → run preconditions → call your hook → run invariants → save → drain events
```

The hook file is a **hatch file** on every backend: `ddd scaffold` writes it only when it is missing, `ddd generate system` never writes it and refuses while it is missing, and nothing in the file marks it — its existence is the whole state. The stub **throws** until you fill it in, so a forgotten implementation is a loud failure (501 on node), never a silent success.

## `extern` operation

`operation name(params) extern { precondition … }` — the `extern` modifier (after the whole signature, before the gates and the body, see [Behavior & statements](06-behavior-and-statements.md)) replaces the body's mutation with a **domain extension point that is a member of the aggregate** — not an injected handler. Every tab below is from one five-deployable generation of `test/fixtures/corpus/extern.ddd`.

```ddd
aggregate Order is optimisticallyConcurrent {
  customerId: string
  status: OrderStatus
  riskScore: int
  invariant riskScore >= 0
  function isMutable(): bool = status == OrderStatus.Draft

  operation confirm() extern {
    precondition isMutable()
    precondition riskScore < 80
  }
  operation flag(score: int) extern { precondition score >= 0 }
}
```

::: tabs backend
== node
`<context>/order.base.ts` is the regenerated abstract base: the operation runs the framework flow and calls a `protected abstract` hook; fields are `protected`, so nothing outside the class hierarchy can write them.
```ts
// <context>/order.base.ts — regenerated every run
export abstract class OrderBase {
  protected _status: OrderStatus;
  // …
  checkConfirm(): void { /* the two preconditions */ }
  public confirm(): void {
    this.checkConfirm();
    this.confirmExtern();
    this._assertInvariants();
  }
  /** Extension point for `extern` operation `confirm`. */
  protected abstract confirmExtern(): void;
  protected abstract flagExtern(score: number): void;
  protected _raiseEvent(ev: Events.OrderConfirmed): void { … } // the events its hooks may raise
}
```
```ts
// <context>/order.extern.ts — yours (<context>/order.ts, generated, re-exports it)
export class Order extends OrderBase {
  protected override confirmExtern(): void {
    throw new NotImplementedError("extern operation 'confirm' on Order is not implemented — write its body in order.extern.ts");
  }
  protected override flagExtern(_score: number): void { /* … */ }
}
```
A missing override is a `tsc` error (the base method is `abstract`); an unfilled one throws at runtime.
== dotnet
```csharp
// <Context>/Domain/Orders/Order.cs — sealed PARTIAL; the hook is an extended partial method
public sealed partial class Order
{
    public void Confirm()
    {
        if (!(this.IsMutable())) throw new DomainException("Business rule violated");
        if (!(this.RiskScore < 80)) throw new DomainException("Invalid value");
        ConfirmCore();
        AssertInvariants();
    }
    private partial void ConfirmCore();
    private partial void FlagCore(int score);
}
```
```csharp
// <Context>/Domain/Orders/Order.Extern.cs — yours; a MEMBER of Order → private state reachable
public sealed partial class Order
{
    private partial void ConfirmCore()
        => throw new NotImplementedException("extern operation 'confirm' on Order is not implemented — fill in this partial (<Context>/Domain/Orders/Order.Extern.cs)");
    private partial void FlagCore(int score)
        => throw new NotImplementedException("…");
}
```
A missing implementation is `CS8795` at build time (an extended partial method must be implemented).
== java
```java
// orders/domain/Order.java — the extern op is a real aggregate method
public void confirm() {
    if (!(this.isMutable())) throw new DomainException("Business rule violated");
    if (!(this.riskScore < 80)) throw new DomainException("Invalid value");
    OrderExtern.confirm(this);
    this.assertInvariants();
}
```
```java
// orders/domain/OrderExtern.java — yours; same package → package-private fields + raiseEvent
final class OrderExtern {
    private OrderExtern() {}
    static void confirm(Order order) {
        throw new UnsupportedOperationException("extern operation `confirm` on Order is not implemented — fill in OrderExtern.confirm(...)");
    }
    static void flag(Order order, int score) { /* … */ }
}
```
== python
```python
# app/<context>/domain.py
def confirm(self) -> None:
    if not (self._is_mutable()):
        raise DomainError("Business rule violated")
    if not (self._risk_score < 80):
        raise DomainError("Invalid value")
    order_extern.confirm(self)
    self._assert_invariants()
```
```python
# app/<context>/extern/order_extern.py — yours
def confirm(order: Order) -> None:
    raise NotImplementedError(
        "extern operation `confirm` on Order is not implemented — "
        "fill in app/<context>/extern/order_extern.py"
    )

def flag(order: Order, score: int) -> None: ...
```
== elixir
```elixir
# lib/<app>/sales/order_extern.ex — regenerated @behaviour, one @callback per extern op
defmodule DElixir.Sales.OrderExtern do
  @callback confirm(DElixir.Sales.Order.t(), map()) ::
              {:ok, DElixir.Sales.Order.t()} | {:error, term()}
  @callback flag(DElixir.Sales.Order.t(), map()) ::
              {:ok, DElixir.Sales.Order.t()} | {:error, term()}
end
```
```elixir
# lib/<app>/sales.ex — the context function delegates between the preconditions and the persist
def confirm_order(%DElixir.Sales.Order{} = record, params) when is_map(params) do
  with :ok <- ensure(is_mutable(record), {:precondition_failed, "Business rule violated"}),
       :ok <- ensure(record.risk_score < 80, {:precondition_failed, "Invalid value"}),
       {:ok, record} <- DElixir.Sales.OrderExternImpl.confirm(record, params) do
    # …force_change per scalar column off the returned struct, then persist
  end
end
```
```elixir
# lib/<app>/sales/order_extern_impl.ex — yours
defmodule DElixir.Sales.OrderExternImpl do
  @behaviour DElixir.Sales.OrderExtern
  @impl true
  def confirm(%DElixir.Sales.Order{} = _record, _params) do
    raise "extern operation `confirm` on Order is not implemented — fill in lib/d_elixir/sales/order_extern_impl.ex"
  end
  # …return {:ok, record} with the mutated struct, or {:error, term} to abort.
end
```
A new extern op regenerates the behaviour with a callback the impl doesn't satisfy, so `mix compile --warnings-as-errors` fails until you write it. The Elixir hook persists **scalar columns** off the returned struct; mutating a containment from an extern impl is a follow-up.
::: end

The HTTP route (and any workflow op-call) calls the operation exactly like a non-extern one — there is no handler registry, no `register*` call, and no boot-time verify on any backend:

```ts
// <api>/order.routes.ts — the confirm route body (node)
const aggregate = await repo.getById(Ids.OrderId(id));
// the gate, then the method: preconditions → hook → invariants
await repo.save(await confirmOrder(work, aggregate));
```

Around the hook the operation is a generated one: request parsing, `requires`, preconditions, invariants, the transaction, the tenant-scoped repository and audit apply as to any operation.

### Calling an extern from a workflow

A workflow reaches an extern op like any other public operation, through the command it sends; the handler's op-call is a plain `o.confirm()` on every backend and the method runs preconditions → hook → invariants internally. Parameterized externs pass their domain-typed args straight through (`o.flag(cmd.score)`).

```ddd
workflow confirmOrder {
  create(orderId: Order id) {
    send ConfirmOrder { id: orderId }   // confirm() is extern — the aggregate runs the dance
  }
}
```

## `extern` commandHandler / queryHandler

The application-layer twin: a `commandHandler … extern` / `queryHandler … extern` declares the signature (params + return contract) and hands the implementation to a user-owned impl file the generated route dispatch calls. Use it when the *whole* handler is an outbound call (a payment gateway, a quote service) rather than a DSL-expressible load → mutate → save. A non-extern handler must carry a `{ … }` body; an extern one is bodyless (`;`) or carries a gates-only body of `requires` statements, checked before the impl runs (403 when one refuses) — `loom.handler-missing-body` / `loom.extern-handler-has-body` pin the pairing. A gate on hand-written code renders on node and is refused on a frozen backend (`loom.target-frozen-unsupported`).

```ddd
context Orders {
  query GetQuote { sku: string }
  queryHandler GetQuote(q: GetQuote): string extern;
}
api OrdersApi has routes(of: Sales) {
  route GET "/quotes/{sku}" send Orders.GetQuote
}
```

::: tabs backend
== node
```ts
// sales/get-quote-handler-impl.ts — yours
import { NotImplementedError } from "../kernel/errors";
import type { GetQuoteCtx, GetQuoteRequest, GetQuoteResult } from "./get-quote-handler-contract";

export async function getQuoteImpl(request: GetQuoteRequest, ctx: GetQuoteCtx): Promise<GetQuoteResult> {
  throw new NotImplementedError("extern queryHandler 'GetQuote' is not implemented — fill in sales/get-quote-handler-impl.ts");
}
```
```ts
// sales/get-quote-handler-contract.ts — generated
export interface GetQuoteCtx {
  repositories: { orders: OrderRepositoryPort }; // the reads; a command has `work` too, and stores what a gated function returned
}
export type GetQuoteRequest = { sku: string };
export type GetQuoteResult = string;
```
== dotnet
```csharp
// <Context>/Application/Handlers/GetQuoteExternHandler.cs — yours; Scrutor registers [ExternHandler] impls
[ExternHandler]
public sealed class GetQuoteExternHandler : IGetQuoteHandler
{
    public ValueTask<string> Handle(GetQuoteRequest request, GetQuoteCtx ctx, CancellationToken cancellationToken)
        => throw new ExternNotImplementedException("extern queryHandler 'GetQuote' is not implemented — fill in Application/Handlers/GetQuoteExternHandler.cs");
}
```
== java
```java
// <context>/application/GetQuoteHandlerImpl.java — yours; a @Service implementing GetQuotePort
@Service
public class GetQuoteHandlerImpl implements GetQuotePort {
    @Override
    public String handle(GetQuoteInput request, GetQuoteCtx ctx) {
        throw new NotImplementedException("extern queryHandler 'GetQuote' is not implemented — fill in GetQuoteHandlerImpl.java");
    }
}
```
== python
```python
# app/<context>/impl/get_quote_impl.py — yours
async def get_quote_impl(request: GetQuoteRequest, ctx: GetQuoteCtx) -> str:
    raise ExternNotImplementedError(
        "extern queryHandler 'GetQuote' is not implemented — fill in app/<context>/impl/get_quote_impl.py"
    )
```
== elixir
```elixir
# lib/<app>/orders/handlers/get_quote_impl.ex — yours; the generated
# GetQuote.run/1 delegates via Application.get_env(:app, GetQuote, GetQuoteImpl).run(params)
defmodule DElixir.Orders.Handlers.GetQuoteImpl do
  @spec run(map()) :: {:ok, term()} | {:error, term()}
  def run(params) when is_map(params) do
    _ = params
    raise "extern queryHandler `GetQuote` is not implemented — fill in lib/d_elixir/orders/handlers/get_quote_impl.ex"
  end
end
```
::: end

The impl file's path is deterministic and stable, so a rename never orphans your code. The bodied handler forms are covered in [Behavior & statements](06-behavior-and-statements.md#handler-bodies--commandhandler--queryhandler) (declaration surface: [Domain modeling](03-domain-modeling.md#commandhandler--queryhandler)); the `route … send Ctx.Record` binding is in [APIs, storage, resources & channels](14-apis-storage-resources-channels.md).

### What the body receives

On node, .NET, Java and Python the generated wrapper calls the body as `(request, ctx)`; the Elixir stub takes the params map. On node `ctx` holds:

- `repositories` — the context's own repositories, inside the handler's unit of work, so tenant scope, row rules, invariants and audit apply. A read across tenants exists only as one the model writes with `ignoring tenantOwned`.
- `emit` — raises any event the context declares, on node without the shared ones under a tenancy (command handlers only; a query raises none).
- `currentUser` — when the deployable requires sign-in.
- `ports` and `idempotencyKey` — when the context declares a [port](#port-and-adapter).

It holds no raw database access, no other context's repositories, no way to send a command, no HTTP response, no DI container and no workflow state.

The files are `<context>/<name>-handler-impl.ts` (yours) and `<name>-handler-contract.ts` (generated); a name that already ends in `Handler` does not repeat it. The body implements the generated types, so a change of signature in the model is a compile error, and `ddd render <file.ddd> <path>` prints the fresh stub. A unit test calls the body with a `ctx` it builds by hand:

```ts
const result = await payByHandImpl({ token: "tok_1" }, {
  repositories: fakeRepositories,
  emit: (event) => raised.push(event),
  ports: fakePorts,
  idempotencyKey: "test",
});
```

The wrapper logs `extern_handler_invoked` and runs the body in a span named `<Context>.<Handler>`. The hand-written units are this body, a query handler's, an [operation](#extern-operation)'s, a [port adapter](#port-and-adapter), a UI [`function`](#extern-function), a UI [`component`](#extern-component) and a ui's `frame: extern`. Domain services, workflow blocks, reactions, projection folds and pages are always generated.

## `port` and `adapter`

A `port` declares an outside system as typed operations of one context. A top-level `adapter` implements it, and each deployable that hosts the context binds one in `adapters:`. The adapter's code is hand-written; the adapter takes no `extern` word. Ports are rendered on `platform: node`; a frozen backend refuses them (`loom.target-frozen-unsupported`).

```ddd
context Billing has handlers {
  error CardDeclined { reason: string }
  payload ChargeRef { ref: string }
  command PayCharge { token: string }
  port PaymentGateway {
    effect charge(token: string, amount: int): ChargeRef or CardDeclined
    read charges(): int
  }
  commandHandler Pay(cmd: PayCharge): ChargeRef or CardDeclined {
    let r = PaymentGateway.charge(token: cmd.token, amount: 500)
    match r {
      ChargeRef c => { return c }
      CardDeclined d => { fail d }
    }
  }
}

storage provider { type: restApi, config: { baseUrl: "https://pay.example.com" } }
adapter StripeGateway(secret apiKey: string, retries: int?) for Billing.PaymentGateway { use: provider }

deployable api { platform: node  contexts: [Billing]  adapters: [StripeGateway]  serves: BillingApi  … }
```

```ts
// node — platform/resources/ports.ts (generated)
export interface Billing$PaymentGateway {
  charge(token: string, amount: number, opts: { idempotencyKey: string }): Promise<({ type: "ChargeRef"; ref: string } | { type: "CardDeclined"; reason: string })>;
  charges(): Promise<number>;
}
const stripeGatewaySettings = {
  apiKey: setting("STRIPE_GATEWAY_API_KEY", false, "string"),
  retries: setting("STRIPE_GATEWAY_RETRIES", true, "int"),
  baseUrl: process.env.PROVIDER_URL || "https://pay.example.com",
} as StripeGatewaySettings;

// billing/dispatch.ts — the call in `Pay`
const r = (await callPort("PaymentGateway", "charge", true, (opts) => ports.Billing.PaymentGateway.charge(cmd.token, 500, opts)));
```

**Operations and calls.** An operation is `read` (no outside effect) or `effect`; neither is a keyword, and another word is `loom.port-op-kind`. It answers `T`, `T?`, `T or E` or nothing, and only an `or E` result must be matched (`loom.unhandled-result`). Records, enums, ids, scalars and `bytes` cross a port; a stored row (aggregate, entity part, workflow instance, projection) does not (`loom.port-type-not-allowed`). A port is called with its name as the receiver, as a statement or a `let`, in a `commandHandler`, a `queryHandler` or a workflow block of its own context (`loom.port-call-placement`); the ports a body uses are derived. An `extern` handler calls them as `ctx.ports.<Port>.<op>(…)`, without the options argument. `port:` on a deployable is the listening port and does not clash with this keyword.

**Binding.** A deployable binds exactly one adapter to each port it hosts (`loom.port-unbound`, `loom.port-ambiguous`), and lists no adapter for a port it does not host (`loom.adapter-port-not-hosted`). A setting is a `string`, `int` or `bool`, optional with `?` (`loom.adapter-setting-type`). Each is read from `<ADAPTER>_<SETTING>`, passed through in compose and k8s, and held in the chart's Secret when `secret`; an unset required one stops the service at boot with `config_missing`. `use:` names a `restApi` storage (`loom.adapter-use-not-rest`), whose base URL the adapter receives: `<STORAGE>_URL` when set, else its `baseUrl`. A test points the adapter at a fake by setting that variable, or lists a fake adapter.

**The adapter file.** On node it is `adapters/<adapter>.ts`, written once by `ddd scaffold`: a factory that takes the settings and returns the port's generated interface. `ddd generate system` refuses while it is missing. Outbound webhooks and foreign message formats are written here. An address a user typed in goes through the generated `fetchOutside`, which refuses internal addresses ([calling an address a user typed in](../extern.md#calling-an-address-a-user-typed-in-node)).

**At run time (node).** A call runs under a 10-second limit in a span named `<Port>.<op>`. A throw or a timeout is logged `port_call_failed` and answers 502 `problem.upstream-failed`; a declared `E` is a value the body matches. No result is stored.

**Effect keys.** An `effect` receives `{ idempotencyKey }` as its last argument, `<base>:<Port>.<op>:<position>`, where the position counts the body's port effects from 0; a `read` gets none. In a reaction the base is made from the message's id and the handler, so a redelivery sends the same keys and the provider can answer without repeating the effect. In a command handler it is made from the request's `Idempotency-Key`, its caller and the handler, else it is a fresh id; a command `create` of a workflow makes it from the request's `Idempotency-Key`, its caller and the workflow, else a fresh id; a `create` started by a `send` takes the sender's key for that send. `ctx.idempotencyKey` in a hand-written body is the same base.

Ports, resource verbs and typed api calls are classified alike as reads or effects for [`loom.effect-in-query` and `loom.effect-in-transaction`](13-workflows.md#resource-consumption).

## `extern` component

`component X(params) extern from "<path>"` declares the typed param contract for a page region but **no** `body:` — rendering is handed to a hand-written module at the path (relative to `src/`). The generator emits `<Name>.props.ts` (the props interface the user types their component against) and a shim that re-exports the user module, and imports the shim at every call site.

Both generated files live in the machine-owned `_extern/` directory under the framework's component directory (`src/components/_extern/`, or `src/lib/components/_extern/` on SvelteKit), and are overwritten on every generate. `ddd generate` never writes the user's module, so it may live anywhere under `src/` outside `_extern/` — including `./components/<Name>`, the framework's own component directory. A hand-written component in `src/components/` types itself against `./_extern/<Name>.props`.

On React with the `shadcn` pack the module is a scaffolded stub: `ddd scaffold` writes it once, as a visible placeholder that lists the component's props, and `ddd generate system` refuses while the file is missing. The file is `src/<path>.tsx`, or `src/<path>` when the path names an extension. A module found in another form (`<path>.ts`, `.jsx`, `.js` or `<path>/index.*`) is named in the refusal beside the expected path, and `ddd scaffold` writes no stub over it: move it, or point `extern from` at it.

```ddd
ui Console {
  component RiskBadge(score: int, label: string) extern from "./components/RiskBadge"

  page Orders {
    route: "/"
    body: Stack {
      Heading { "Orders", level: 1 },
      RiskBadge { score: 42, label: "Sample" }
    }
  }
}
```

::: tabs frontend
== react
```ts
// src/components/_extern/RiskBadge.props.ts — the contract your hand-written component satisfies
export interface RiskBadgeProps {
  score: number;
  label: string;
}
```
```tsx
// src/components/_extern/RiskBadge.tsx — generated shim re-exporting your module
export { default } from "../../components/RiskBadge";
export type { RiskBadgeProps } from "./RiskBadge.props";
```
```tsx
// src/components/RiskBadge.tsx — your module; Loom never writes it
import type { RiskBadgeProps } from "./_extern/RiskBadge.props";

export default function RiskBadge({ score, label }: RiskBadgeProps) {
  return <span>{label}: {score}</span>;
}
```
```tsx
// src/pages/orders.tsx — the shim imported + invoked at the call site
import RiskBadge from "../components/_extern/RiskBadge";
// …
<RiskBadge score={42} label="Sample" />
```
== vue
`src/components/_extern/RiskBadge.props.ts` + `src/components/_extern/RiskBadge.ts` (the shim) — same contract, Vue-shaped call site; your module is `src/components/RiskBadge.vue`.
== svelte
`src/lib/components/_extern/RiskBadge.props.ts` + `src/lib/components/_extern/RiskBadge.svelte` (the shim).
== angular
`src/components/_extern/RiskBadge.props.ts` + `src/components/_extern/RiskBadge.ts` (the shim, re-exporting your `export class RiskBadge`); the page renders the user's component class through `NgComponentOutlet` (Angular has no JSX-family tag).
::: end

Feliz binds the component by **module** (segments of the `from` path PascalCased; the page renders `RiskBadge {| score = 42; label = "Sample" |}` and `open`s the module) and Phoenix/HEEx renders `<.live_component module={Widgets.RiskBadge} …>` from a `from "widgets/risk_badge"` path — neither emits a props/shim file, so a missing module fails `dotnet fable` / `mix compile`. Flutter has **no** extern component hatch (it carries the function hatch only), and the model is refused at validation rather than rendered empty: `loom.user-component-deferred-target` names the component and nothing is written. A `body:` on an `extern` component is `loom.extern-component-has-body`; a non-extern component with no `body:` is `loom.component-missing-body`.

## `extern` function

`function f(params): T extern from "<path>"` is a typed pure frontend function backed by a hand-written module. Loom emits a typed signature (`src/lib/_extern/<name>.signature.ts`) plus a conformance shim (`src/lib/_extern/<name>.ts`) that re-exports the user's implementation annotated with that signature — so a missing module or a mismatched signature fails `tsc`. A `ui`-level `function` is extern-only; page bodies call it through the shim. Both generated files live in the machine-owned `src/lib/_extern/` directory; the user's module is never written, so it may live anywhere under `src/` outside `_extern/`, `src/lib/` included.

```ddd
ui Console {
  function initials(name: string): string extern from "./helpers/initials"

  page Orders {
    route: "/"
    body: Stack {
      Text { initials("Ann Bee") }
    }
  }
}
```

::: tabs frontend
== react
```ts
// src/lib/_extern/initials.signature.ts — the Loom-derived signature
export type InitialsFn = (name: string) => string;
```
```ts
// src/lib/_extern/initials.ts — conformance shim; tsc fails here on a signature mismatch
import { initials as _impl } from "../../helpers/initials";
import type { InitialsFn } from "./initials.signature";

export const initials: InitialsFn = _impl;
```
== vue
`src/lib/_extern/initials.signature.ts` + `src/lib/_extern/initials.ts` — identical shim.
== svelte
`src/lib/_extern/initials.signature.ts` + `src/lib/_extern/initials.ts`.
== angular
`src/lib/_extern/initials.signature.ts` + `src/lib/_extern/initials.ts`; the page component imports the shim and re-exposes it as a member so the template can call `{{ initials(…) }}`.
::: end

Feliz and Flutter call the function bare from the module the `from` path names; Phoenix/HEEx renders it fully qualified (`<%= Helpers.Format.initials(…) %>`). The function name may not shadow a walker-stdlib primitive (`loom.extern-function-shadows-stdlib` — `function Table(...)` is rejected).

When to reach for `extern`: the *decision* lives outside the model. For a purely internal mutation a plain `operation` is simpler — no extra file, no hook to fill. Keep invariants on the aggregate; `extern` is for the choice, not for relaxing the rules. An operation's `extern` is for logic inside the aggregate that Loom cannot express; a body that needs an outside call uses a [port](#port-and-adapter).
