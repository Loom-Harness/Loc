# Actions & effects — `action`, `match await`, error handling

A page or component `action` is a **named event handler**: a block of statements
wired to a control (`onClick: submit`). Actions come in two flavours — a **sync**
action that only touches local `state` (Proposal A, Stage 1), and an **async**
action that invokes a remote command and discriminates its result with
`match await` (Stage 2 of [`docs/old/proposals/async-actions-and-effects.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/async-actions-and-effects.md)).

This page is the user-facing reference; the design rationale lives in the
proposals. As always in Loom, every feature carries **two** examples — the `.ddd`
source and the generated target output.

## Named actions (sync)

```ddd
page Counter {
  route: "/"
  state { count: int = 0 }
  action inc() { count += 1 }
  body: Stack {
    Heading { "Counter" },
    Button { "＋", onClick: inc }
  }
}
```

A named `action` hoists to one handler per framework (React `const inc = …`,
LiveView `handle_event("inc", …)`), referenced by name from the control. A named
`action` is the **only** home for an effect: an inline effect handler
(`onClick: e => { count += 1 }`) is rejected by `loom.effect-in-lambda`, so a
render-tree lambda stays pure (a value projection like a `Table` column
accessor). This keeps one effect-handler form across the language and, for the
[MVU/Elmish study](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/fable-elmish-frontend.md), keeps the `Model → Html`
view pure so `Msg`/`update` project straight off the action list.

### Writing one field of a state

`place.row := "B"` keeps the other fields of `place`, so `place` must hold a value.
A state of a value object or a record without an initial value may hold none, and so
may an optional one: `loom.action-absent-state-write` refuses the write there.

```ddd
state { place: Place = Place { row: "A", number: 1 } }   // a store's state too
action move() { place.row := "B" }
```

```tsx
const move = () => { setPlace((place) => ({ ...place, row: "B" })); };
```

### An action reads the value a state has at that moment

The statements of an action run in order, and each reads what the ones before it
wrote. `+=` adds to the current value, a `derived` value is computed again, and
after a `match await` a state holds what it was set to in the meantime. The same
holds for a store's fields.

```ddd
state { n: int = 0, seen: int = 0 }
action step() { n += 1  n += 1  seen := n }    // n is 2, seen is 2
```

```tsx
const [n, setN, nNow] = useCell<number>(0);
const step = () => { setN(nNow.current + 1); setN(nNow.current + 1); setSeen(nNow.current); };
```

`useCell` (`src/platform/use-cell.ts`) is a `useState` whose current value a
handler can ask for. A state no action reads after a change stays a `useState`, and
its `+=` goes through the setter: `setN((n) => n + 1)`. This is the live React
pack; a frozen frontend renders its state as before.

## What belongs in a lambda vs an action

The split is **read vs write**, not "no state." A **render-tree lambda** — a
`Table`/`Column` accessor, a `For`/`.map`/`.filter` callback, a `data:` renderer
— is a *pure projection*: given a bound item, it returns a value or markup. It
may read anything and compute freely; it may not perform an effect. An **effect**
— mutating `state`/`store`, `navigate`/`toast`/`signOut`/`signIn`/`emit` — lives in a named
`action`, referenced by name from the control (`onClick: bump`). Effects inside
an `action` body are unrestricted; the rule only governs lambdas in the view.

| In a render-tree lambda | Allowed? | |
|---|---|---|
| `o => Text { o.code }` — render a component | ✅ | value/markup |
| `o => Text { o.active ? "Y" : "N" }` — ternary / `match` value | ✅ | computed value |
| `o => Text { o.code + label }` — **reads** `state`, concatenates | ✅ | reads are fine |
| `o => Text { initials(o.code) }` — value-returning function call | ✅ | pure call |
| `orders.where(o => o.active)` / `.map(...)` — collection op | ✅ | pure callback |
| `onClick: bump` — **reference** a named action | ✅ | the effect goes here |
| `onClick: e => bump()` — **calls** a named action | ✅ | the same; `e => bump`, which never calls it, is `loom.action-payload-mismatch` |
| `e => { count := count + 1 }` — **writes** `state` | ❌ | `loom.effect-in-lambda` |
| `e => navigate("/x")` — `navigate` / `toast` / `emit` | ❌ | `loom.effect-in-lambda` |

Rule of thumb: **a lambda is any expression that computes a value; anything that
*does* something is an `action`.** Reading `state`/`store`/props/derived values
inside a lambda is always fine — only writing (or a view effect) is rejected.

```ddd
// ❌ effect inline in the view
Button { "＋", onClick: e => { count += 1 } }

// ✅ effect named; the view just dispatches
action inc() { count += 1 }
Button { "＋", onClick: inc }
```

(One deliberate exception: a direct api-hook call such as
`onClick: e => { Orders.Order.create.mutate(v) }` is *not* flagged — it is the
mutation-hook mechanism, not a free effect statement.)

## `match await` — awaiting a remote command

When an action sends a write, it **awaits** the call as the subject of a `match` and
names what comes back. An aggregate operation that answers a union (one declared
`operation foo(): Agg or SomeError`):

```ddd
error Rejected { reason: string }

aggregate Order {
  code: string
  operation confirm(): Order or Rejected { … }
}

page OrderDetail(id: Order id) {
  route: "/orders/:id"
  state { message: string = "" }
  action confirm() {
    match await Orders.Order.confirm() {
      Order o    => { message := o.code }
      Rejected r => { message := r.reason }
    }
  }
  body: Stack { Button { "Confirm", onClick: confirm } }
}
```

- The subject is `await <api>.<Agg>.<op>(args)` (on React with the shadcn pack,
  the api operation: `await OrdersApi.confirmOrder(id: id)`) — an instance operation, so it is
  invoked against the page's **route-id record**. The hosting page **must** declare
  a `:id` route param (a detail page): the instance is that record. A paramless page
  has no record in scope, so an instance-op `match await` there is rejected on every
  frontend (`loom.instance-effect-needs-route-id`) — host it on a `/…/:id` page, or
  drive the op through an `OperationForm`.
- The `args` build the request payload, so they must **match the operation
  signature** — one argument per parameter, in order (a trailing `optional` param
  may be omitted). A count mismatch is rejected (`loom.match-await-arg-mismatch`),
  and a literal argument of the wrong type (`confirm(42)` for a `string` param) is
  rejected (`loom.match-await-arg-type`) — rather than shipping a broken request.
- Each arm names a **variant** of the op's `or`-union: the **success** variant is
  the aggregate itself (`Order`); the rest are **error** variants.
- Arm bodies run statements (state writes, `navigate`), binding the narrowed
  variant (`o`, `r`).
- An operation that **returns nothing** is matched by its outcome: `Ok => { … }`
  runs on success, `else` on a refusal. `Ok` binds no value, and an arm naming a
  type is refused. A value operation keeps its arms by type.

```ddd
action cancel(o: Order) {
  match await SalesApi.cancelOrder(id: o.id) {
    Ok => { toast("Cancelled") }
    else => { message := "Refused" }
  }
}
```

- **Any write an api routes can be awaited**: a create, a delete, an operation, a
  `commandHandler`, a workflow start. The success arm has one rule for all of them: it
  binds what the route answers per the api contract, nothing more.

  | The route answers | Success arm |
  |---|---|
  | a create: `{ id }` | `Order id o => …` |
  | nothing (204): a delete, a void operation or handler, most workflow starts | `Ok => …` |
  | a declared value: a handler's or a workflow `create`'s result | `Receipt r => …`, `int n => …` |
  | a declared union `T or E` | one arm per variant |
  | `T?` | `T t => …`; `else` also runs when the value is absent |

  Another type is refused (`loom.match-unknown-variant`). A read is not awaited: it goes in
  a `QueryView`. These run on React with the `shadcn` pack; the frozen frontends await
  aggregate operations only, and refuse the others (`loom.target-frozen-unsupported`).

```ddd
action place() {
  match await SalesApi.createOrder(code: code) {
    Order id o => { navigate(OrderDetail(o)) }
    else => { message := "Not placed" }
  }
}
action book() {
  match await SalesApi.startBook(seats: 2) {
    Receipt r => { message := `Booked {string(r.number)}` }
    SoldOut s => { message := `{string(s.left)} left` }
  }
}
```

```tsx
const place = useAction(async () => {
  let answer: { value: Awaited<ReturnType<typeof createOrder.mutateAsync>> } | undefined;
  try {
    answer = { value: await createOrder.mutateAsync({ code: code }) };
  } catch {
    // `else` below answers every failure.
  }
  if (answer) {
    const o = answer.value.id;
    navigate(("/orders/" + String(o)));
  } else {
    setMessage("Not placed");
  }
});
```

  A create and a delete go out through the hooks of the aggregate's api module. Every other
  one has a `useSend<Operation>` hook in `src/api/routes.ts`, which reads the page's loaded
  queries again after the write.

- **A store action awaits the same way.** It names the record it acts on, since a store has
  no route id. A page runs it like any store action (`onClick: Cart.checkout`), and the
  button waits with it. On React with the `shadcn` pack it is a hook beside the store
  (`useCartCheckout` in `src/stores/cart.ts`), and its arms write the store's fields as they
  are when the answer comes back. The frozen frontends refuse it.

```ddd
store Cart {
  state { note: string = "" }
  action checkout(id: Order id) {
    match await SalesApi.placeOrder(id: id) {
      Ok => { note := "Placed" }
      else => { note := "Not placed" }
    }
  }
}
```

- **An arm runs only for the failure it names.** `else` runs for every failure no arm
  names: an error of the operation without an arm, a refusal (401, 403, 422), a version
  conflict, a 500, a request that never reached the server. Without `else`, such a
  failure shows the message a refused button shows, and no arm runs.
- `else` may replace the error arms entirely if you don't need to distinguish them.
- **An action that awaits runs once at a time.** Starting it again while it waits does
  nothing, and the button that starts it is disabled and marked `aria-busy` until the
  answer is there. That includes a button that starts it through another action, and one
  in a component that takes the action as a parameter.

### Generated output — client-side (React/Vue/Svelte/Angular)

The JS frontends run the async boundary in the browser: await the mutation, reify
a thrown `ApiError` back into the error variant, then `switch` on the tag.

The **Feliz** frontend reaches the same result through Elmish MVU rather than
`await`/`switch`: the action dispatches a `Msg`, the `update` fn fires
`Cmd.OfAsync.perform Api.<fn> … <ResultMsg>` (`src/generator/feliz/update-emit.ts`),
and a result-`Msg` arm branches on the variant tag — the F#/Elmish equivalent of
the JS try/catch/switch below.

```tsx
const confirm = useAction(async () => {
  let result: ConfirmOrderResponse | undefined;
  try {
    result = await confirmOrder.mutateAsync({});
  } catch (e) {
    const problem = (e instanceof ApiError ? e.body : undefined) as Record<string, unknown> | undefined;
    if (problem?.type === "/errors/rejected") {
      result = { ...problem, type: "Rejected" } as ConfirmOrderResponse;
    } else {
      showRefusalToast(e);            // with an `else` arm: nothing here, and a `default:` below
    }
  }
  switch (result?.type) {
    case "Order":    { const o = result; setMessage(o.code); break; }
    case "Rejected": { const r = result; setMessage(r.reason); break; }
  }
});

<Button onClick={confirm} disabled={confirm.busy} aria-busy={confirm.busy}>Confirm</Button>
```

`useAction` is `src/platform/use-action.ts` in the generated project. This is React on
the `shadcn` pack; the frozen frontends keep the form they had.

The backend maps an error variant to an RFC-7807 ProblemDetails whose `type` is
the error URI (the tag is clobbered), but the fields survive — so the caught body
is re-stamped with the known tag.

### Generated output — server-side (Phoenix / HEEx)

LiveView's async boundary is **server-side**: the `handle_event` loads the record,
runs the op's context function, and `case`s on the tagged Result tuple — no HTTP
round-trip, no reification.

```elixir
def handle_event("confirm", _params, socket) do
  socket =
    socket
    |> then(fn socket ->
      case Orders.get_order(socket.assigns.id) do
        {:ok, record} ->
          case apply(Orders, :confirm_order, [record, %{}]) do
            {:ok, o}                 -> socket |> assign(:message, o.code)
            {:error, "Rejected", r}  -> socket |> assign(:message, r.reason)
            _                        -> socket
          end
        {:error, :not_found} ->
          put_flash(socket, :error, "Order not found")
      end
    end)
  {:noreply, socket}
end
```

## Multiple error variants

A union may declare more than one error. Each named arm routes independently: the
client maps the caught ProblemDetails `type` URI back to the matching tag.

```ddd
operation confirm(): Order or Rejected or Blocked { … }

action confirm() {
  match await Orders.Order.confirm() {
    Order o    => { message := o.code }
    Rejected r => { message := r.reason }
    Blocked b  => { message := "blocked" }
  }
}
```

```tsx
if (problem?.type === "/errors/rejected") {
  result = { ...problem, type: "Rejected" } as ConfirmOrderResponse;
} else if (problem?.type === "/errors/blocked") {
  result = { ...problem, type: "Blocked" } as ConfirmOrderResponse;
} else {
  showRefusalToast(e);
}
```

On HEEx each variant is its own `case` clause (`{:error, "Rejected", r}`,
`{:error, "Blocked", _b}`; an unused binder is `_`-prefixed for
`--warnings-as-errors`).

### Naming a context-local error

An `error` declared inside a `context` is **context-scoped** — it is not exported
globally (so it can't collide across contexts). It is still nameable in a
match-await arm **when an api of the page's system routes the context that owns
it**. An error from a context no api covers does not resolve.

## signOut()

`signOut()` is a view effect like `navigate()` and `toast()`: it ends the signed-in
session of a ui behind `auth: ui`. It takes no arguments and is legal only as a
statement in a page or component `action` body — an inline lambda, a `then:` slot and a
store action refuse it (`loom.action-sign-out`, `loom.effect-in-lambda`,
`loom.store-action-view-effect`), and so does a ui mounted by a deployable without
`auth: ui`. There is no session object and no ready-made action: write the action where
the button lives, including in a component placed in a `frame:` region.

```ddd
component Account() {
  action leave() { signOut() }
  body: Button { "Sign out", onClick: leave }
}
ui Web {
  frame: Frame { banner: { start: Text { "Shop" }, end: Account {} } }
}
deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001, auth: ui }
```

React renders the call into the session module the `auth: ui` shell already emits
(`src/auth/session.ts`, the same `signOut` the default shell's button uses):

```tsx
import { signOut } from "../auth/session";

export default function Account() {
  const leave = () => { signOut(); };
  return (
    <Button onClick={leave}>{t("Web.component.Account.button.2niv00", "Sign out")}</Button>
  );
}
```

Frozen targets refuse it with `loom.target-frozen-unsupported`.

## signIn()

`signIn()` starts the sign-in and comes back to the page it was called on. It takes
no arguments and stands where `signOut()` does (`loom.action-sign-in`). It is for a
[public page](auth.md#public-pages), where nobody may be signed in; every other page
asks for sign-in by itself.

```ddd
component Account() {
  action enter() { signIn() }
  action leave() { signOut() }
  body: currentUser == null ? Button { "Sign in", onClick: enter }
                            : Button { "Sign out", onClick: leave }
}
```

```tsx
import { signIn, signOut } from "../auth/session";

export default function Account() {
  const currentUser = (useOptionalSession()?.user ?? null) as Record<string, any> | null;
  const enter = () => { signIn(); };
  …
```

## The effect marker

A **bare** (un-`await`ed) remote mutating call in an action body has an invisible
async boundary. The validator refuses it — `loom.missing-effect-marker`, an error
— and points at the `match await` form:

```ddd
action confirm() {
  Orders.Order.confirm()          // ✗ loom.missing-effect-marker
}
```

Reads (`byId`, finders), sibling-action calls, pure helpers, and view-effects
(`navigate` / `toast` / `signOut` / `signIn`) are **not** flagged.

## A lost race (409)

A write to an `optimisticallyConcurrent` row whose version has moved answers 409.
A form (`CreateForm`, `OperationForm`, `WorkflowForm`) shows the server's message
on the form, and the user reloads and submits again. A `match await` action does
not tell a 409 apart from the operation's own error, so use a form where a lost
race has to be reported.

## A lost answer

A press after an answer was lost repeats the request, so the operation runs once
([ch. 16](language-reference/16-ui-walker-primitives.md#what-a-pages-write-is-about)).
If an argument changed in between and the first request turns out to have been
saved, no arm runs: a toast says so, and the action ends there.

## Parameter defaults — `param: T = <expr>`

Any operation / workflow-start / create parameter may declare a default value,
the parameter analogue of a field default (`field: T = <expr>`). The scaffolded
`OperationForm` / `WorkflowForm` seeds its input from that default instead of the
type-zero placeholder — a *suggestion* the user can still override (unlike a
`stamp`, which the server owns and hides from the form entirely).

```ddd
aggregate Shipment is optimisticallyConcurrent {
  eta:    datetime
  status: string
  // constant default → seeds the op form's input
  operation cancel(reason: string = "customer request") { status := "cancelled" }
  // this-relative default → resolves against the target instance
  operation reschedule(to: datetime = this.eta) { eta := to }
}
```

The default lowers in the operation's env (so `this` binds the target instance)
and rides `ParamIR.default`. Generated create-form seed (React):

```tsx
useForm<CancelShipmentRequest>({ defaultValues: { reason: "customer request" } })
```

Seeding is best-effort over the **client-evaluable** subset — compile-time
constants and enum members. These seed on **React** (all packs), **Vue**,
**Svelte**, **Angular**, and **Feliz**, in both create forms (field defaults) and
operation forms (param defaults). A mistyped default is rejected at the source,
exactly like a field default (`operation cancel(reason: int = "x")` → validation
error).

A **`this.<field>`** default additionally seeds from the loaded record on an
**instance-qualified** op form (`OperationForm { order.<op> }`, where the instance
is in scope) rendered by a pack that threads the record into its op-form
(`seedsOpFormRecord`) — the **React** packs (**mantine, shadcn, mui, chakra**),
which pass a `record` prop into the op-form component, and the **Vue** packs
(**vuetify, shadcnVue**), which read the in-scope component prop directly
(`props.<instance>.<field>`) since Vue inlines the op-form in `<script setup>`.
The **scaffolded** Detail page's op modals render *inside* the record view (the
QueryView `data` lambda), so they are instance-qualified against the loaded
record too — a `this.<field>` op default seeds from it on those packs, the same
as the hand-written case. A pack that doesn't thread the record still falls back
to type-zero.

```tsx
// operation note(memo: string = this.customerId) → mantine op-form component
function NoteForm({ mut, record, onClose }: { …; record: OrderResponse; … }) {
  const { … } = useForm<NoteOrderRequest>({ defaultValues: { memo: record.customerId } });
```

### Server-sourced defaults — applied per-request in the create path

An **ambient** field default the client can't evaluate — `now()` or
`currentUser.<claim>` — is *a stamp the client may override*: if the request
carries the field, the server uses it; if it's omitted, the server computes the
value **per-request** at create time, exactly like an audit/tenant stamp. So the
field is **wire-optional** and every backend's create path **coalesces** it,
reusing that backend's stamp value renderer + ambient-principal accessor.

The scaffolded **create form** shows such a default pre-filled and editable, and
sends what it shows (D-FORM-PREFILL): `now()` is the time the form opened, in
the input's own format (the browser's clock; LiveView's is the server's at
mount), and `currentUser.<claim>` is read from the session the app already holds
(`/auth/me`; LiveView's `@current_user`).  A form opened at 14:02 and saved at
14:10 stores 14:02.  With no session there is nothing to read: the input starts
blank, and a blank optional field is sent as `null`, like
[any other](language-reference/16-ui-walker-primitives.md#the-form-family--createform-operationform-workflowform-destroyform),
so the row stores no value: the default fills only a field the request leaves out.
Update and operation forms are unchanged.

```tsx
// React — the create form opens on the clock and the session's region
defaultValues: { placedAt: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16),
  placedIn: (((currentUser: Record<string, any>) => currentUser.region)(useSession().user ?? {}) ?? "") }
```

```ddd
aggregate Order is optimisticallyConcurrent, has crud { customerId: string  createdAt: datetime = now() }
```
```ts
// Hono — the create field is optional; the factory coalesces per-request
createdAt: z.coerce.date().optional(),
const created = Order.create({ customerId: body.customerId,
  createdAt: body.createdAt !== undefined ? body.createdAt : new Date() });
```
```python
# Python — optional model field + coalesce in the handler
createdAt: datetime | None = None
created_at=body.createdAt if body.createdAt is not None else datetime.now(UTC)
```

A `currentUser.<claim>` default binds the ambient principal the same way
(`request.OwnerId is null ? RequestContext.Current!.CurrentUser!.TenantId : …`
on .NET, `current_user.tenant_id` off the request scope on Python/Java/Elixir).
All five backends do this; the default is authoritative server-side, so a raw
client that never touches the form still gets the real, per-request value. A
**constant** default (`status: string = "draft"`) is unchanged — it stays a
serializer default (`.default("draft")` / `= "draft"`), which has no
evaluated-once-at-boot problem; only the non-constant (server-sourced) set
switches to optional-wire + coalesce, keyed by the shared `isServerSourcedDefault`
predicate. A **sequence** or **cross-aggregate lookup** default is not
server-sourced and keeps falling back to the type-zero seed.

Everything outside this tier falls back to the type-zero seed: a `this.<field>`
on the by-name op form or a non-threading pack, and the still-deferred sources
above. `ParamIR.default` is carried in the IR for a future backend that applies
op-param defaults server-side (today none do — op params are required on the wire
and the form always seeds + sends them).

## Further reading

- [`docs/page-metamodel.md`](page-metamodel.md) — the page/component DSL surface,
  `state`, `match`, block-body lambdas.
- [`docs/payloads.md`](payloads.md) — `error` records, the `or`-union carrier, the
  ProblemDetails wire.
- [`docs/old/proposals/async-actions-and-effects.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/async-actions-and-effects.md),
  [`named-actions-and-stores.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/named-actions-and-stores.md) — design
  rationale and the remaining stages (`await`-required flip, `spawn` / `attempt`,
  `async` composition).
