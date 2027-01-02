# Page metamodel

> The UI half of the language: `ui` blocks holding pages, components, stores,
> areas and frames, with the CRUD baseline recovered as a `scaffold`
> macro that desugars into the same metamodel.
>
> **Status (audited 2026-09-03 against `main`).**  This began as the v0 RFC and
> is now the shipped surface, so the "v0" scoping notes below are kept only
> where they still describe today's behaviour; every §14 non-goal that has since
> shipped is marked *resolved* in place.  The chaptered reference is
> [`language-reference/15-ui-pages-structure.md`](language-reference/15-ui-pages-structure.md)
> (declarations) and
> [`language-reference/16-ui-walker-primitives.md`](language-reference/16-ui-walker-primitives.md)
> (the primitive library, with generated output per primitive); this page is the
> narrative rationale behind them.

---

## 1. Vision

Before the metamodel, the React generator was a procedural emitter that printed
TSX straight from the domain IR.  There was no source representation of "a
page", so any UI choice diverging from the implicit list/new/detail-per-aggregate
shape meant forking the generator in TypeScript.  This document promoted the page
to a first-class language construct, with the CRUD behaviour recovered as a
`scaffold` macro that desugars into the same metamodel — and the same `ui`
source now drives **six frontends** (react, vue, svelte, angular, feliz, flutter)
plus Phoenix LiveView on `platform: elixir`.

Three rules:

1. **Closed and minimal.** A small declaration vocabulary and a closed
   primitive library (plus its sub-elements).  Extension happens at
   the edges — user `component`s, `extern` components/functions, and the macro
   API — never by adding primitives.
2. **Reuse the existing IR for typing.** Data sources resolve to repository
   finds, operations, workflows, external APIs — every name typed
   via the existing signature. No parallel type system.
3. **Declarative, expression-driven.** Each property is a fact; structural
   variation lives in the expression engine (`match`), not in dedicated
   declaration forms.

---

## 2. New keywords

The original RFC promised "six declaration keywords".  The shipped surface is
wider — these are the productions in `src/language/ddd.langium` today.

**Declaration-level:**

| Keyword | Role |
|---|---|
| `ui` | The block itself.  A `SystemMember` (peer to `subdomain`, `deployable`, `theme`, `user`, `api`) *and* a root-level `ModelMember`, so a `.ddd` file can be a pure UI library. |
| `framework:` | Optional first clause inside `ui` — `react`, `vue`, `svelte`, `angular`, `feliz`, `flutter`, `phoenixLiveView`.  The UI's own technical identity; omitted, it is derived from the hosting deployable's platform (§3). |
| `page` | Route + params + body (§4). |
| `component` | Parameterised region tree — typed function from params (and optional state / derived / actions) to a body expression (§5).  `extern from "<path>"` hands rendering to a hand-written file. |
| `store` | Shared client-side state container: named `state {}` + `action`s, referenced by dotted name (`Cart.lines`).  Optional `persist: memory\|local\|session\|url` lifetime (§6). |
| `area` | Groups pages (and nested areas); the path is half of a page's identity (§10b). |
| `frame:` | The shell around every routed page of a `ui` or an `area`; its `nav:` carries the navigation (§11). |
| `state` | Block of reactive local fields, in a `page`, `component` or `store` (§6). |
| `derived` | Named computed binding over params / state / other deriveds — `derived label: string = …`. |
| `action` | Named, typed effect handler — the only place a body may write state or call a mutation (§8). |
| `api` / `on` / `function` | `ui`-level members: a handle on a system `api`, an `on <Context>.<Event>(e) { … }` live-event handler, and an `extern` frontend function. |

`pages` is **not** a keyword.  It is a macro applied through the universal
`has` clause (`ui WebApp has pages(of: [SalesApi]), home { … }`) — see §10
and [`scaffold-macros.md`](scaffold-macros.md).  Mix it with hand-written pages
via override-by-name / unfold — see
[`customization-gradient.md`](customization-gradient.md).

**Expression-level:**

| Keyword | Role |
|---|---|
| `match` | Two shapes: predicate arms (first true arm wins) and **variant** arms over a union subject.  An expression *and* a statement (§7). |
| `else` | Fallthrough arm of `match`. |
| `await` | Marks the awaited remote command in `match await <op>(…) { … }` (§8, [`actions.md`](actions.md)).  A soft keyword — a field named `await` still parses. |

**Reused without change:** `requires` (auth gate), `let`, all existing operators, `:=` / `+=` / `-=` (state mutation, already in operations).

**Soft keywords inside their parent block:** `framework` and `persist` (inside `ui` / `store`) — all still usable as ordinary identifiers elsewhere.

**Live events (channels.md Part I):** a `ui` member
`on <Context>.<Event>(e) { … }` runs a handler as a published event arrives;
the event is carried by a `delivery: broadcast` channel.  A handler body admits two actions
(anything else is `loom.ui-handler-statement-unknown`):

- `toast(<expr>)` — show the arriving event as a message notification.
  The message is a bounded expression subset, identical on every target: a
  literal, the event binding `e`, a **member access chain of any depth** off
  it (`e.order.id`), parentheses, and binary operators between those.  A
  conversion (`string(e.at)`), a method call (`e.name.toUpper()`), a ternary,
  or a chain rooted at anything but the binding is
  `loom.toast-message-unsupported` — compute those server-side and carry the
  result on the event.  **A chain through a null link renders as the empty
  string** on all four renderers, rather than throwing or printing
  `null`/`undefined`.
- `refetch(<Aggregate>[, …])` — invalidate that aggregate's query cache,
  the realtime twin of a mutation's `onSuccess` invalidation.  Each target
  must name an aggregate declared in the system (`loom.ui-handler-refetch-target`
  otherwise); the invalidation reuses the exact `["<snake-plural>"]` query
  key the aggregate's api hooks register, so a live event and a local
  mutation refresh the same cache entries.

The handlers compile to one renderless `RealtimeHandlers` component mounted
by the App shell, fed by the `src/api/realtime.ts` SSE client; the toast
call routes through each design pack's `realtime-toast` micro-template, and
each `refetch` emits `qc.invalidateQueries` against the frontend's query
client (react-/vue-/svelte-query alike).

```ddd
on Fulfillment.OrderShipped(e) {
  toast("Order " + e.order.id + " shipped")
  refetch(Order)
}
```

generates (React `src/components/RealtimeHandlers.tsx`):

```tsx
const qc = useQueryClient();
// …
switch (event.type) {
  case "OrderShipped":
    notifications.show({ message: "Order " + String(event.order?.id ?? "") + " shipped" });
    qc.invalidateQueries({ queryKey: ["orders"] });
    break;
}
```

The same message on the other three renderers — each spells the null guard
its own way, and all four answer `""` for a chain through a null link:

```fsharp
// Feliz, src/App.fs — `toastField` walks the path and stops at the first
// null link (Fable's `?` compiles to `payload.order.id`, which would throw).
showToast ("Order " + (toastField payload [| "order"; "id" |]) + " shipped")
```

```dart
// Flutter, lib/realtime.dart — null-aware index, then `?? ''`.
_toast('Order ' + '${payload['order']?['id'] ?? ''}' + ' shipped');
```

```elixir
# Phoenix LiveView, the page's handle_info/2 — a struct has no `Access`, and
# `nil.id` raises, so each hop past the first is `&&`-guarded.
put_flash(socket, :info, "Order " <> to_string(e.order && e.order.id) <> " shipped")
```

---

## 3. Where `ui` lives

`ui` is declared at system scope; deployables reference it.

```ddd
system Acme {
  subdomain Sales { context Orders has handlers { ... } }

  theme { primary: "#3b82f6"  neutral: "#9ca3af" }
  user  { id: string  permissions: string[] }

  api SalesApi has routes(of: Sales)

  ui SalesAdmin has pages(of: [SalesApi]), home {
    framework: react
    page OrderConsole(customerId: Customer id) { ... }
  }

  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }

  deployable api    { platform: dotnet, contexts: [Orders], resources: [ordersState], port: 8080, serves: SalesApi }
  deployable webApp { platform: web design: shadcn,  targets: api, ui: SalesAdmin { SalesApi: api }, port: 3001 }
}
```

A `ui` may equally be declared at the **file root**, outside any `system { … }`
— it is a `ModelMember` as well as a `SystemMember` — so a `.ddd` file can be a
pure UI library pulled in by `import`.

The deployable references the ui via `ui: SalesAdmin`, mirroring how it
already references hosted contexts, and binds each api the ui names to the
backend that serves it: `ui: SalesAdmin { SalesApi: api }`.  The backend is the
deployable's `targets:`, or the deployable itself when a backend hosts the ui.
A ui that names no api is mounted with the bare `ui: SalesAdmin`.
`hosts: [A, B]` is the inverse spelling (a host naming the uis it serves), for
uis that name no api.

A ui renders in one framework.  Several deployables may mount it (one per
region, say) as long as all of them render it in that framework; two frameworks
are two uis over one model.  A component declared at file level is shared by
both, since the primitives are framework-neutral.

**Validator obligations**

- Every **UI-mounting** deployable must declare `ui:` / `hosts:` — not just
  react.  The absence is a hard error (`… deployable '<n>' must declare a 'ui:'
  binding`).
- `deployable.ui` must reference an existing `ui` block.
- Only a platform that mounts a UI may set `ui:` — a `platform: node` API
  deployable may not (`loom.ui-binding-unmountable-platform`).
- The host must be able to *run* the ui's framework: a `framework: phoenixLiveView`
  ui only mounts on `platform: elixir`, and a JS-bundle framework only on a host
  that serves bundles (`loom.ui-framework-unhostable`).
- The deployables that mount one `ui` render it in the same framework
  (`loom.ui-several-frameworks`).
- Every aggregate a page (or component) of the `ui` reads through an api
  (`NotesApi.listTasks()`) must
  belong to a context the frontend deployable's `targets:` backend serves
  (`loom.ui-aggregate-unserved`, phase ⑦).  The frontend is generated against
  that ONE backend, so a `pages(of: [AApi, BApi])` whose target serves only
  `A` is refused at `parse` rather than failing on the generated `B` pages.

---

## 4. `page`

A page is a route + parameters + optional state + body. Body is a single expression. Properties use Loom's existing
colon-separator idiom (matches `Deployable`, `ThemeProp`, `EmitField`).

```ddd
page OrderDetail(id: Order id) {
  route: "/orders/:id"
  title: "Order detail"
  body: QueryView {
    of: SalesApi.getOrderById(id: id),
    single: true,
    loading: Loader {},
    empty: Empty { "Order not found" },
    data: o => Stack { KeyValueRow { "Status", o.status } }
  }
}
```

List/detail pages are normally produced wholesale by `has pages(of: […])` (§10).  **There is no `scaffoldList { … }` / `scaffoldDetails { … }` body
sentinel**: the macro writes each page's body as source, which `unfold` ejects, and a page
body naming `scaffoldList` is an error:

```ddd
// ✗ error: Unknown builder type 'scaffoldList'.
page OrderList { route: "/orders"  body: scaffoldList { of: Order } }
```

What such a body leaves to the model is its lists of fields and of actions, through the macros `columns(of: Order)`,
`fields(of: Order, from: data)`, `cards(of: Order, from: data)` and
`actions(of: Order, via: [SalesApi], id: id, from: data)`; a frame leaves its links to `menu()`
([22-macros.md](language-reference/22-macros.md#columns-fields-and-cards--inside-a-page-body)).

To embed a list in a larger custom body, compose `QueryView` + `Table` directly
(§9.2), or scaffold the page and edit the unfolded source.

| Property | Meaning |
|---|---|
| `route:` | Path-with-`:params`. Path params bind to typed parameters. |
| `title:` | String expression, may interpolate page data. Without one, the tab of a React page on `shadcn` takes the page's main heading. |
| `requires` | Auth predicate — same syntax as on operations. On a frontend with `auth: ui`, the page renders a client-side `<Forbidden/>` guard (evaluated against the session user) — the mirror of the backend's 403. Gates are `currentUser`-only (see [auth.md](auth.md)). `requires true` makes the page public: it shows without sign-in ([public pages](auth.md#public-pages)). |
| `state { … }` | Reactive local fields (see §6). Multiple blocks merge. |
| `derived <n>: T = <expr>` | Named computed binding over params / state (§6). |
| `action <n>(…) { … }` | Named effect handler — the only place effects may live (§8). |
| `body:` | Single expression. May be a `match`, a ternary, a component invocation, anything. |
| `description:` / `ogImage:` / `canonical:` | Static SEO / social-graph metadata (string literals), projected into the generated `index.html` shell. Only on the landing page (`loom.page-metadata-misplaced`). |

---

## 5. `component`

Components are typed functions from parameters (and optional local state)
to a body expression. They never declare a route.

```ddd
component OrderPanel(order: Order) {
  body: Stack {
    Heading { `Order {order.id}`, level: 2 },
    EnumBadge { order.status },
    Money { order.total, decimals: 2 },
    Table { rows: order.lines,
      Column { "Product", l => l.productName },
      Column { "Qty",     l => l.quantity } },
    Toolbar {
      Action { order.confirm, then: navigate(Home) },
      Action { order.cancel,  then: toast("Cancelled") }
    }
  }
}
```

Two things that example pins down and earlier drafts got wrong:

- **A user-visible slot may not be built by `+` concatenation.**
  `Heading { "Order " + order.id }` is rejected (`loom.user-visible-concat`) —
  word order, plural rules and formatting don't survive translation.  Use a
  backtick template (`` `Order {order.id}` ``), which the extractor turns into
  one ICU catalog message.
- **Every named argument is read by name, so an invented one is an error.**
  `Table { …, columns: [ … ] }` raises `loom.page-primitive-unknown-arg`
  (`Table` has no `columns:` argument) — columns are `Column { … }` children.

The compiler enforces parameter relationships at every call site: `CreateForm
{ of: Order }` binds form fields to `wireShape(Order.create)`; `OperationForm
{ of: <record>.<op> }` resolves the operation and its payload.

User-defined components are pure functions over their parameters and local
state — they cannot synthesise pages, routes, or menu entries.

### 5.1 Where components may live

Components declare in two scopes; both forms parse identically and share the
same emission path (one component per ui that references them: react
`src/components/<Name>.tsx`, vue `.vue`, svelte `src/lib/components/<Name>.svelte`,
**angular** a standalone class at `src/app/components/<Name>.ts`, flutter a widget
in `lib/components.dart`, and **feliz** — which has no per-component file — an F#
props function in App.fs's nested `Components` module).  Per-target deferrals are
listed in [`generators.md`](generators.md).

A component body admits the same declarations a page does *except* routing
metadata: `state { … }`, `derived …`, `action …`, then one `body:` expression.
`component X(…) extern from "./X.tsx"` declares only the typed param contract —
Loom emits a re-export shim plus a typed `<Name>.props.ts` in the machine-owned
`_extern/` directory under the component directory and the user owns the
module (`loom.extern-component-has-body` if such a declaration also carries a
body; `loom.component-missing-body` if a non-extern one doesn't).

- **`ui`-scope** (`ui WebApp { component X(…) { … } }`) — visible only to
  pages and other components inside the same ui block. Use when the
  component is specific to one frontend.
- **Top-level** (`component X(…) { … }` at the file root, outside any
  `system { … }`) — visible workspace-wide through Loom's import-graph
  walk. A `.ddd` file can be a pure component library: declare components
  bare at the root and `import "./marketing-lib.ddd"` from any other
  `.ddd` to use them. Lives in the same global scope as root-level value
  objects and enums.

On a name collision the **ui-scope wins** — a `component Hero` inside a ui
shadows a top-level `component Hero` reachable through imports.

### 5.2 Parameter types

| Type | Example | Meaning |
|---|---|---|
| Primitive | `(title: string, level: int)` | Plain value, rendered into JSX positions or used in expressions. |
| Aggregate | `(order: Order)` | Strongly-typed aggregate instance — `order.confirm` resolves to the operation and the walker hoists the mutation hook into the calling page. See `web/src/examples/action-showcase.ddd`. |
| `slot` | `(heading: slot, primaryAction: slot)` | Element-shaped marker — the caller passes any walker expression (`Heading { … }`, `Action { order.confirm }`, even a nested component invocation) and the component body renders it via a bare ref (`Stack { heading }`). Slots are walked in the **caller's** scope, so refs / aggregate ops / route params resolve against the calling page. `slot?` marks an optional slot. |

Slot params unlock generic structural components: a `DetailCard` declares
where the heading, summary, and action positions sit; each call site fills
them with site-specific JSX. Every component invocation is implicitly a slot
value, so components nest into each other's slots without further ceremony.

```ddd
component DetailCard(heading: slot, primaryAction: slot, secondaryAction: slot?) {
  body: Stack {
    heading,
    Toolbar { primaryAction, secondaryAction }
  }
}

page OrderDetail(id: Order id) {
  route: "/orders/:id"
  body: DetailCard {
    heading:        Heading { "Order #" + id, level: 2 },
    primaryAction:  Action { order.confirm, then: navigate(Home) },
    // secondaryAction is `slot?` — omitting it is admitted.
  }
}
```

The validator rejects `slot` anywhere except a component parameter list
(`loom.slot-out-of-position`) and member access on a slot ref
(`loom.slot-member-access`).

The `Slot { }` **primitive** is the unnamed sibling of a `slot` param: it
renders the extra positional arguments a caller passed (`PageBox { "Welcome",
Text { "hi" } }`), and the component shell declares the matching children
parameter for it. It therefore only means something in a `component` body — a
page has no caller, so a page-level `Slot { }` emits an unbound children
reference (a compile error on React and Feliz, silently empty on Vue / Svelte /
Angular / Flutter). The validator rejects that placement with
`loom.slot-outside-component`.

**Sub-element placement is the same kind of contract.** `Tab` and `Column` have
no renderer of their own — their parent consumes them inline, so `Tab` is only
meaningful as a direct child of `Tabs`, and `Column` only as a direct child of
`Table` or `DataGrid`. Anywhere else the primitive reaches the walker's own
dispatch, finds no renderer, and degrades to a comment on every frontend
(`{/* Tab: not supported by the walker yet */}` on the JSX family,
`<%!-- Tab: … --%>` on Phoenix LiveView) — the element and everything nested
inside it silently vanish from the page, with nothing failing to compile. The
validator rejects the misplacement with `loom.sub-primitive-misplaced`.

---

## 6. `state { … }` block

Reactive local fields. Same shape as `theme { … }`, `user { … }`,
`permissions { … }` — a block of typed declarations. Multiple blocks merge
(matches `permissions`).

```ddd
state {
  step:  int               = 0
  draft: PlaceOrderRequest = {}
}
```

Each field is `name: TypeRef ('=' init=Expression)?`. Init optional;
omitted fields default to `null` for optionals, zero/empty for non-optionals.
Writes use `:=` (already a Loom statement form), and only inside an `action`
(§8).

A sibling `derived <name>: <T> = <expr>` declares a computed binding over
params / state / other deriveds — it is read-only, so it needs no action.

A page's state belongs to its path: going from `/orders/1` to `/orders/2` opens
the page anew, with its state at its initial values, its forms empty and its
dialogs closed, so nothing typed for one record is saved on another. A changed
query string (a `persist: url` store) keeps the state; a page's own
`state persist: url { … }` follows it
([State in the address](language-reference/15-ui-pages-structure.md#state-in-the-address)). State that must outlive a
change of path lives in a `store`. This holds for React with the `shadcn` pack.

### `store` — shared state across pages, and its lifetime

A `store` is a `ui`-level member holding the same `state { }` + `action`s a page
does, referenced from any page or component by **dotted name** — there is no
`use` clause and no per-page binding; the dependency is derived from the refs.

```ddd
store Cart persist: local {
  state { lines: string[] = [ ]  step: int = 0 }
  action add(id: string) { lines += id }
  action clear() { lines := [ ] }
}

page Home {
  route: "/"
  body: Stack { Text { Cart.step }, Button { "Clear cart", onClick: Cart.clear } }
}
```

generates (React, `src/stores/cart.ts` — zustand + the `persist` middleware):

```ts
export const useCart = create<CartState>()(
  persist(
    (set) => ({
      lines: [],
      step: 0,
      add: (id) => set((s) => ({ lines: [...s.lines, id] })),
      clear: () => set(() => ({ lines: [] })),
    }),
    { name: "shop.store.Cart", storage: createJSONStorage(() => localStorage) },
  ),
);
```

**`persist:` is the lifetime ladder** — `memory` (default), `local`, `session`,
`url`.  It answers the v0 "URL synchronisation deferred" note: URL-synced state
ships, as `persist: url`.  The value is parsed as an identifier, not a keyword,
so `url` / `local` / `session` stay usable as ordinary field names.

Its gates, all in the catalog:

| Rule | Diagnostic |
|---|---|
| The lifetime must be one of the four | `loom.store-lifetime-invalid` |
| `persist: url` fields must be scalar (string/number/bool/enum/id) — structural state needs `persist: local` | `loom.store-url-field-invalid` |
| A page/component action may not write store state inline (`Cart.step := 1`) — mutate through a store action | `loom.store-state-inline-write` |
| A store action may not run a view effect (`navigate` / `toast`) — a store has no router | `loom.store-action-view-effect` |
| Store actions must compose acyclically | `loom.store-action-cycle` |
| On `phoenixLiveView` a store is a server-side per-process struct: no browser storage, no URL ownership | `loom.store-lifetime-liveview-invalid`, `loom.store-cross-store-on-liveview-invalid` |
| Feliz / Flutter persist through a typed codec, so a field of an uncovered type can't cross | `loom.store-lifetime-target-unsupported` |

Stores emit on all six `walkBody` frontends (react/vue/svelte/angular/feliz/flutter).

---

## 7. `match` expression

Predicate-arms expression — first true arm wins, optional `else`. Lives in
the expression engine and is usable anywhere an expression appears.

```ddd
body: match {
  step == 0 => Stack { Field { "Customer", bind: customerName },
                       Button { "Continue", onClick: toReview } }
  step == 1 => Stack { KeyValueRow { "Customer", customerName },
                       Button { "Place order", onClick: submit } }
  else      => Empty { "Unknown step" }
}
```

> **Known emitter gap (2026-09-03).**  A page whose `body:` is a *top-level*
> `match { … }` is silently **dropped** by the React and Svelte page emitters —
> no file, no route, no diagnostic — because `isWalkableLayoutBody`
> (`src/generator/_walker/walker-core.ts`) admits only a `call` or `ternary`
> body, even though the walker itself renders `match` fine.  Vue, Angular and
> the other targets emit the page.  Until that is fixed, wrap the `match` in a
> layout container (`body: Stack { match { … } }`) or use a ternary.

Reusable across the language, not just in page bodies:

```ddd
derived display: string = match {
  status == Draft     => "Pending"
  status == Confirmed => "Awaiting shipment"
  status == Shipped   => "In transit"
  else                => "Closed"
}
```

### Variant `match` — over a union subject

The second shape discriminates a union (an operation's `T or E` result, a
`payload` union) by **variant arms**:

```ddd
match outcome {
  Order o    => Text { o.status }
  Rejected r => Alert { r.reason }
  else       => Empty { "unknown" }
}
```

- The subject must be a simple ref or let-bound name, not a call
  (`loom.match-subject-not-simple`) — the one exception being the `await`-marked
  call of `match await` (§8).
- Arms name variants of the subject's union (`loom.match-unknown-variant`,
  `loom.match-duplicate-variant`, `loom.match-non-union-subject`); a variant
  match that covers neither every variant nor an `else` is
  `loom.match-non-exhaustive`.

`match` is also a **statement** (`MatchStmt`, with statement-block arms), which
is what an `action` body uses (§8).

---

## 8. Effectful handlers live in a named `action`

A "mutate then navigate" event handler is a block of statements — `:=` state
writes, `+=`/`-=`, calls, `emit`, `navigate`. **These live in a named `action`,
never in an inline render-tree lambda.** An inline effect handler
(`onSubmit: c => { step := 1 }`) is rejected by `loom.effect-in-lambda`
([`docs/actions.md`](actions.md)); a render-tree lambda must be pure (a value
projection — §8.1). Declare the handler and reference it by name:

```ddd
page PlaceOrderWizard {
  state { step: int = 0  customerName: string = ""  draft: PlaceOrderRequest = {} }
  action toItems(c: PlaceOrderRequest) {
    draft.customerId := c.customerId   // nested state write
    step := 1                          // scalar state write
    tags  += newTag                    // collection append
    tags  -= oldTag                    // collection remove
    count += 1                         // scalar increment
  }
  body: Stack { match {
    step == 0 => Field { "Customer", bind: customerName }
    else      => Empty { "done" }
  } }
}
```

An `action` body reuses the `Statement` rule (`let`, `:=`, calls, `emit`). It has
no `if` statement (`loom.if-stmt-page-body-unsupported`): write a condition as a
value (`cond ? a : b`, `match { cond => …, else => … }`), and branch on a call's
result with `match await`. An action creates nothing either; a create goes through
a `CreateForm`. The
block-body lambda still exists in the render tree, but only for **pure** value
composition (§8.1). The split is **read vs write** — a render-tree lambda may
read `state`/`store`/props and compute freely, but only an `action` may write —
tabulated allowed/rejected in
[`docs/actions.md` → "What belongs in a lambda vs an action"](actions.md).

### `match await` and the effect marker

A **remote, mutating** command called bare in an action body has an invisible
async boundary, so the validator rejects it — `loom.missing-effect-marker`,
raised at severity **error** (`src/ir/validate/checks/ui-checks.ts`) — pointing
at the `match await` form that handles the returned union:

On React with the shadcn pack a page calls an api, never an aggregate, a
workflow or a projection by name, in a read, an action or any other expression
(`loom.ui-read-api-shaped`, `loom.ui-call-api-shaped`); each refusal names the
api form to write. The other frontends spell the call `SalesApi.Order.confirm()`.

```ddd
page OrderDetail(id: Order id) {
  route: "/orders/:id"
  state { message: string = "" }
  action confirmOrder() {
    match await SalesApi.confirmOrder(id: id) {
      Order o    => { message := o.status }
      Rejected r => { message := r.reason }
    }
  }
  body: Stack { Button { "Confirm", onClick: confirmOrder } }
}
```

Reads (`byId`, finders), sibling-action calls, and the view effects `navigate` /
`toast` are not flagged — and there is **no** "spurious marker" diagnostic in
the catalog, so an `await` you didn't strictly need is never an error.  An
instance-op `match await` needs the page's route `:id` record
(`loom.instance-effect-needs-route-id`); the arg list must match the operation
signature (`loom.match-await-arg-mismatch` / `loom.match-await-arg-type`).
Full treatment, with the generated client- and LiveView-side output, in
[`actions.md`](actions.md).

State-mutation lowering across the frontends (inside an `action` body):

- **`:=` nested** (`addr.zip := v`) — React rebuilds the object immutably
  (`setAddr({ ...addr, zip: v })`); Vue refs / Svelte `$state` / Angular
  signals mutate in their native idiom (Vue/Svelte in place, Angular via
  `set`).
- **`+=` / `-=` are type-driven.** On a **collection** target they append /
  remove (`[...tags, v]` / `tags.filter(x => x !== v)`); on a **scalar**
  target they're arithmetic (`count + 1`). The collection-vs-scalar signal
  rides the lowered target type.

### 8.1 Inline collection ops

A lambda is also admissible in plain **expression** position — as the
callback of a higher-order collection op on a list value. This lets a page
shape a collection inline instead of pushing every variant back into a
backend `find` `where`-clause:

```ddd
body: Stack {
  For { each: orders.where(o => o.status == Confirmed), o => OrderCard(o) }
}
```

The ops are the stdlib collection ops — `where` to filter, `map` to project
(table below) — and each frontend renders them through its own seam; there
is no pass-through of host-language array methods, so `orders.filter(…)` is
refused with `loom.unknown-member`. The callback's parameter binds in scope
exactly like a `For` item or a `Table` column accessor. Chains compose
(`orders.where(…).map(…)`).

Three boundaries to know:

- **Single-param callbacks only** — the grammar's `Lambda` is `param=ID =>
  …`, so a two-arg comparator (`sort((a, b) => …)`) isn't expressible.
- **Nine stdlib collection ops render in a page body; eight do not.** The
  ops that **reshape** a collection — `count`, `where`, `any`, `all`, `map`,
  `sortBy`, `take`, `skip`, `join` — have a real renderer on every frontend,
  reached through the walker's `renderCollectionOp` seam:

  ```ddd
  // ✓ renders on all six frontends and on Phoenix LiveView
  body: QueryView { of: OrdersApi.listOrders(), data: rows =>
    Stat { "open", rows.where(o => o.open).count } }
  ```

  | `.ddd` | React / Vue / Svelte | Angular | Feliz | Flutter | Phoenix |
  | --- | --- | --- | --- | --- | --- |
  | `xs.count` | `(xs).length` | `(xs()).length` | `(List.length xs)` | `(xs).length` | `Enum.count(@xs)` |
  | `xs.where(λ)` | `.filter(λ)` | `.filter(λ)` | `xs \|> List.filter λ` | `.where(λ).toList()` | `Enum.filter(@xs, λ)` |
  | `xs.sortBy(λ)` | `[...xs].sort(…)` | `[...xs()].sort(…)` | `xs \|> List.sortBy λ` | `([...xs]..sort(…))` | `Enum.sort_by(@xs, λ)` |
  | `xs.take(n)` | `.slice(0, n)` | `.slice(0, n)` | `xs \|> List.truncate n` | `.take(n).toList()` | `Enum.take(@xs, n)` |

  The other **eight** — `sum`, `min`, `max`, `avg`, `first`, `firstOrNull`,
  `distinct`, `contains` — are an **error** in a page / component / store
  expression, `loom.frontend-collection-op-unsupported`:

  ```ddd
  // ✗ loom.frontend-collection-op-unsupported
  body: QueryView { of: OrdersApi.listOrders(), data: rows => Stat { "total", rows.sum(o => o.total) } }
  ```

  They are refused because the frontends disagree on how the **result** is
  represented, not because the spelling is missing:

  - `sum` / `min` / `max` / `avg` fold **arithmetic**, and `money` is a
    `Decimal` **object** on React/Vue/Svelte/Angular and Phoenix but a native
    scalar on Feliz and Flutter — a naive `+` / `<` is silently wrong on the
    first two. (`avg` desugars to `count`/`sum`, so it is refused via `sum`.)
  - `first` / `firstOrNull` differ on **partiality**: `first` yields
    `undefined` on the JS frontends but raises on F# `List.head` and Dart
    `.first`; `firstOrNull` is `T | null` there and `'T option` on F#.
  - `distinct` / `contains` need **value equality**, and Flutter's generated
    wire models define no `operator ==` — a dedupe would silently keep the
    duplicates.

  For those, compute the value where the data lives — a criterion read, an
  aggregate `derived`, or a `projection` read model — and bind the result in
  the page.
- **The gate is target-agnostic, with no per-framework carve-out.** It fires
  on Phoenix too, so a `.ddd` renders on every frontend or fails on every
  frontend rather than silently breaking on a `framework:` change. `map` used
  to be the exception in both directions — ungated everywhere but Feliz,
  whose walker emitted a JS arrow into the `.fs` file; `WalkerTarget.exprLambda`
  (`(fun p -> …)`) closed that.
- **Frontend coverage.** React, Vue, Svelte, and Angular share the `emitExpr`
  engine and one JS table (`src/generator/_expr/js-collection-ops.ts` — the
  *same* table the Hono backend renders a `derived` with, so a page body and
  an aggregate expression agree); Angular re-spells `sortBy` alone, because
  its template grammar rejects a block-bodied arrow. Feliz supplies F# arms
  (`src/generator/feliz/fs-expr.ts`, `FS_COLLECTION_RENDERERS`) that BOTH its
  page-body walk and its action/update path consume; Flutter supplies Dart
  arms (`src/generator/flutter/dart-expr.ts`); Phoenix/HEEx runs a parallel
  engine (`src/generator/elixir/heex-walker-core.ts`) with its own arms.

### 8.1a Scalar intrinsics in a page body

Unlike the collection ops, the **scalar intrinsics** ([`stdlib.md`](stdlib.md)
Layer 0 — `toUpper`, `trim`, `substring`, `replace`, `abs`, `round`, …) *do*
belong in a page body: they act on page-local `state` that may never reach the
server, so "compute it server-side" is not an available answer.

On the four JS frontends they render through the **same snippet table the
TypeScript backend uses** (`src/generator/_expr/js-intrinsics.ts`), so an
intrinsic means the same thing wherever you write it:

```ddd
state { code: string = "" }
body: Text { code.toUpper() }
```

```tsx
<Text>{code.toUpperCase()}</Text>
```

That sharing is the point. Loom's spelling is its own, and two intrinsics have
contracts JavaScript spells identically but defines differently — `replace`
replaces **every** occurrence (JS `.replace` replaces the first) and
`substring(start, len)` takes a **length** (JS `.substring` takes an end
index). Before the table was shared, a page body emitted the raw JS spelling
and those two were **silently wrong**: the same expression computed one thing
in an aggregate `derived` and another in the page.

Two earlier limits are now closed, and one rule is worth knowing:

- **`money.min` / `money.max` / `money.round` render.**  The page shells detect
  a `Decimal`-binding intrinsic (`usesDecimalBinding`, `_expr/js-intrinsics.ts`)
  and pull `decimal.js` into scope, so `Money { amount.min(money("2.00")) }`
  emits `<MoneyValue value={ Decimal.min(amount, new Decimal("2.00")) } />`.
- **Feliz and Flutter have their own intrinsic tables** on the walker path —
  `renderIntrinsic` is a `WalkerTarget` seam, fed by `feliz/fs-expr.ts`
  (`"string.toUpper": recv => (recv.ToUpper())`) and `flutter/dart-expr.ts`.
- **A call on a nullable receiver is rejected** (`loom.nullable-receiver`):
  `nick.toUpper()` on a `string?` is an error — guard it with a null-narrowing
  ternary (`nick != null ? nick.toUpper() : ""`), which the checker treats as
  narrowing.  A *field* read off a nullable record (`p.budget.amount`) is
  spelled null-safe (`p.budget?.amount`) and passes.
  Arity and argument types are checked too (`loom.intrinsic-arity`,
  `loom.intrinsic-arg-type`, `loom.intrinsic-unknown`).

### 8.2 Dependent / conditional form validation — use `state`

There is **no dedicated "conditional field" or "dependent validation"
construct**, and you don't need one — the existing pieces compose to it.
Split the problem by where the rule lives:

- **Cross-field rules over fields that travel the wire** (`endDate >
  startDate`, `total <= creditLimit`, "`vatId` required when `kind ==
  company`") are a **contract** concern, not a form concern. Declare them as
  an aggregate / value-object `invariant … (when …)` (or an operation
  `precondition`). Loom already lowers each to a zod `.refine((data) => …, {
  path, message })` on the form's request schema **and** to every backend's
  validator **and** to the live RFC-7807 `errors[]` surface — so a
  `CreateForm` shows the error inline, with no per-form wiring.
  See [`docs/language.md`](language.md) (invariants) and the shipped
  `validation-error-extension.md`.

- **Rules over client-only fields that never reach the server**
  (`confirmPassword == password`, "repeat email", an un-stored consent
  checkbox, or showing/hiding a field on another's live value) belong on the
  **page**, not the wire. Hand-compose the form from the bindable inputs
  (`Field` / `PasswordField` / `SelectField` / `Toggle`) over `state`,
  derive the predicate with `derived`, gate visibility with `match`, and pass
  the inline message through each input's **`error:`** slot:

  ```ddd
  page SetHint(id: Account id) {
    route: "/accounts/:id/hint"
    state {
      hint:        string = ""
      confirmHint: string = ""
    }
    derived hintsMatch: bool = confirmHint == hint
    action save() {
      match await AccountsApi.setHint(id: id, hint: hint) {
        Account a      => { toast("Saved") }
        WeakPassword w => { toast(w.reason) }
      }
    }

    body: Stack {
      PasswordField { "Hint",    bind: hint },
      PasswordField { "Confirm", bind: confirmHint,
                      error: hintsMatch ? "" : "The two must match" },
      Button { "Save", disabled: not hintsMatch, onClick: save }  // confirmHint never sent
    }
  }
  ```

  Here `setHint(hint: string): Account or WeakPassword` is an operation the
  `AccountsApi` api routes.

  ```tsx
  const hintsMatch = useMemo(() => (confirmHint === hint), [confirmHint, hint]);
  // …
  <Input type="password" value={confirmHint} onChange={(e) => setConfirmHint(e.currentTarget.value)} />
  {(hintsMatch ? "" : "The two must match")
    ? <p className="text-sm text-destructive">{hintsMatch ? "" : "The two must match"}</p>
    : null}
  ```

  `confirmHint` is a `state` field, so it is in scope for `derived` /
  `match` / `error:`, and the `save` action posts only the
  wire fields — the confirmation never travels. `error:` takes any expression
  (empty string ⇒ no error); it renders in each pack's native error slot —
  Mantine's `error=` prop, MUI's `helperText`, Chakra's `ErrorText`, shadcn's
  destructive `<p>`, Vuetify's `:error-messages`, Angular Material's error
  span — across all React / Vue / Svelte / Angular packs.

---

### Calling an api operation

A page or component calls an operation of an `api` through the api's own name, by the operation's
operationId, with named arguments. The list read is named like its handler: `SalesApi.listOrders()`,
where the plural is the one the `language` block declares, and the aggregate name as written without one.
An api-bound resource calls it the same way (`orders.listOrders()`).

```ddd
page Board {
  route: "/board"
  state { message: string = "" }
  action ship() {
    match await SalesApi.shipOrder(id: "o-1", carrier: "dhl") {
      else => { message := "not shipped" }
    }
  }
  body: Stack { Button { "Ship", onClick: ship } }
}
```

An argument that is a record is built as in a handler, by its name: a `valueObject`, a `payload`, or a variant
of the union the parameter takes. There the name is the record, also when a page primitive shares it: an
argument is a value, and `Card` or `Stat` as an element stands in a body. For a union the record is
built in the call itself: a record the page already holds does not say which variant it is, and is refused.

```ddd
payload Card { token: string }
payload Cash { note: string? }
payload Pay = Card or Cash
// workflow checkout { create(pay: Pay) … }
action pay() { match await ShopApi.startCheckout(pay: Card { token: "t-1" }) { Ok => toast("Paid") } }
```

```tsx
await sendStartCheckout.press({}).send({ pay: { type: "Card", token: "t-1" } });
```

A read can be named once as a handle and read through its parts. The handle is the read it names, so
`order.data`, `order.isLoading` and `order.error` are the read's own:

```ddd
page OrderDetail(id: Order id) {
  route: "/orders/:id"
  use order = SalesApi.getOrderById(id: id)
  body: Text { order.data.status }
}
```

An element that uses an answer renders once the read has answered, and shows nothing before that. The call itself stands for its answer too, so `Text { SalesApi.orderCount() }` needs no
handle:

```tsx
const order = useOrderById(id);
// …
<>{ order.data !== undefined && (
  <p className="text-sm leading-relaxed">{order.data.status}</p>
) }</>
```

A handle no part of the page reads is `loom.unused-use`, a warning: the page does not ask the api for it,
and a form of the page opens blank, not on the record's values.

When the read behind a handle fails and nothing on the page tests for it, the page shows the failure's
message in its place. An `action` that uses a handle's answer needs it when it runs, so the whole page waits
for that read:

```ddd
use task = SalesApi.getTaskById(id: id)
action say() { toast("about " + task.data.title) }
```

```tsx
const task = useTaskById(id);
if (task.data === undefined) return task.error ? <p role="alert">{task.error.message}</p> : null;
const say = () => { toast(("about " + task.data.title)); };
```

An element that tests the read itself (`order.isLoading`, `order.error`, `order.data == null`) decides on
its own what to show meanwhile, and reads the rest null-safely:
`Text { match { order.isLoading => "…", else => order.data.status } }`. `QueryView` has an arm for each case.

A list read's `data` is the page of rows it answers, with `total`, `page`, `pageSize` and `totalPages`
beside them (`orders.data.total`); a `DataGrid` over it reads every page.

A `derived`, a page title and a `state` default are computed before the page has any read, and a bare call in
an `action` (`count := SalesApi.orderCount()`) has not answered when the next statement runs. These are
`loom.api-answer-out-of-place`.

The call resolves against the operations the api routes, so it carries the operation's method, path,
parameters and response type. A path or query parameter is an argument of its own name; a body
parameter is its request record's fields, one argument each.

A paged list read also takes the paging controls, each optional, after its own arguments: `page`,
`pageSize`, `sortKey` and `sortDir` (the wire's `page`, `pageSize`, `sort` and `dir`; the sort pair is
spelled as `Table` spells it, because `sort:` inside a call is a repository's `sort: [...]` slot). An
omitted control takes its default: page 1, 20 rows, sorted by `id` ascending.

```ddd
QueryView { of: SalesApi.listOrders(page: pageNum, pageSize: 10, sortKey: sortKey, sortDir: sortDir), … }
```

```tsx
const orders = useOrderList({ page: pageNum, pageSize: 10, sort: sortKey, dir: sortDir });
```

An `OperationForm` names a write and gives it the record it changes; the form asks for the other fields
([ch 16](language-reference/16-ui-walker-primitives.md#the-form-family--createform-operationform-workflowform-destroyform)):

```ddd
page OrderDetail(id: Order id) {
  route: "/orders/:id"
  body: Stack { OperationForm { SalesApi.shipOrder(id: id) } }
}
```

Inside the `QueryView` that read the same `id`, the form opens on the record's current values, as
`OperationForm { data.ship }` does. So does a form on a page that shows the record through a `use` handle
(`use order = SalesApi.getOrderById(id: id)`, `order.data.status`): it appears once the record is there. In a `Modal`, the trigger's `disabled: not can SalesApi.shipOrder(id: id)` is
the form's gate; a form that names an api write adds no probe of its own. Naming an operation without
calling it anywhere else, or naming a read, is `loom.api-call-argument`.

`onResult:` matches the write's result. The operation declares `Order or Rejected`; an arm names a
variant and runs one `toast(<text>)`. The success arm replaces the default toast and the dialog then
closes; an error arm shows its toast and leaves the dialog open. The error body names its record by
`type`, so two error variants are told apart by the record and never by status.

```ddd
OperationForm { SalesApi.shipOrder(id: id), onResult: r => match r {
  Order o    => toast("Shipped")
  Rejected e => toast(e.reason)
} }
```

```tsx
const result = await mut.mutateAsync(vals);
const o = result; sonnerToast.success("Shipped");
// catch (e)
const problem = (e as { body?: any }).body;
if (problem?.type === "/errors/rejected") { const e = problem; sonnerToast.error(e.reason); return; }
```

An arm reads only its own binding: the form runs it, so page state, derived values and `currentUser` are
refused. An arm that is not a `toast`, a lambda that is not `r => match r { … }`, or `onResult:` on a form that
names no api operation is `loom.api-call-argument`. Over an operation that returns nothing the success
arm is `Ok => toast(…)`, in `onResult:` as in `match await` ([`actions.md`](actions.md)). A form over an api write that answers `T or E` and
carries no `onResult:` drops the error case, which is `loom.unhandled-result`. A `CreateForm` needs none: it shows
the refusal at the form, keeps what was typed, and opens the new record on success.

An explicit `route` of the api is named by the handler it reaches (`route GET "/orders/by_customer/{customerId}"
send SalesCtx.ListOrdersByCustomer` is `SalesApi.listOrdersByCustomer`), and a page reaches it as a link: only a GET
route, only as the `href:` of an `Anchor`, with its path and query parameters as arguments.

```ddd
Anchor { "Orders", href: SalesApi.listOrdersByCustomer(customerId: c.id) }
```

```tsx
<a href={`${API_BASE_URL}/orders/by_customer/${encodeURIComponent(String(c.id))}`}>…</a>
```

A field the route binds under another wire name (`since: query "from_date"`, `code: path "c"`) rides the link under that name. A route that reads a field from anywhere but its path or query string (a header, a body) cannot be linked (`loom.api-call-argument`).

`href:` takes nothing else; a destination inside the app is `to:`.

A write on a row the page lists is an action with a declared parameter. A `Button` hands the action
its arguments with `onClick: ship(<expr>)`; the expression is read where the button stands, so a row
binding is in scope. Any other handler slot takes an action by name and receives its payload from the
primitive.

```ddd
action ship(id: Order id) {
  match await SalesApi.shipOrder(id: id, carrier: "dhl") { Order o => { note := "shipped" } else => { note := "refused" } }
}
Table { rows: orders, Column { field: o => Button { "Ship", onClick: ship(o.id) } } }
```

```tsx
const orderShipAt = useShipOrderAt();
const ship = async (id: string) => { const result = await orderShipAt.mutateAsync({ id: id, input: { carrier: "dhl" } }); … };
<Button onClick={() => ship(o.id)}>Ship</Button>
```

`use<Op><Agg>At()` takes no id where it is hoisted; the call names the record. It is emitted for each
write a page calls with an explicit `id:`. An argument count that differs from the action's parameters,
or arguments in another slot, is `loom.action-payload-mismatch`. So is a lambda that names an action and
never calls it (`onClick: e => ship`); `onClick: e => ship(o.id)` runs it.

A store's action follows the same rule, called or by name:

```ddd
Button { "Add", onClick: Cart.add(o.id) }
Button { "Clear", onClick: Cart.clear }
```

```tsx
<Button onClick={() => add(o.id)}>Add</Button>
<Button onClick={clear}>Clear</Button>
```

The page binds a store member under its own name, or under the store's (`cartAdd`) where the page
already uses that name: for a state cell or its setter, a parameter, a derived value, an action, a
lambda's row, or a member of a second store. An action the store does not declare is
`loom.unresolved-action-ref`.

A write that carries a `when` has a permission probe. `can SalesApi.shipOrder(id: "o-1")` asks it, and a
trigger gates on it explicitly:

```ddd
Button { "Ship", onClick: ship, disabled: not (can SalesApi.shipOrder(id: order.id)) }
```

```tsx
const orderCanShip = useCanShipOrder(order.id);
<Button disabled={(!(orderCanShip.data?.allowed))}>…</Button>
```

The trigger stays disabled until the probe answers `allowed`.

- `loom.api-call-unrouted-probe`: the api routes no probe for that write (a write with no `when`).
- `loom.api-call-unknown-operation`: the api routes no operation of that name.
- `loom.api-call-argument`: an argument is positional, names no parameter, a required parameter is
  missing, or a read or a probe takes a value of the row a `data:` or a `For` binds. A page starts
  its calls when it opens, before it has the row, so such a call goes in a component that takes the
  value as a parameter: `For { each: rows, r => Quote { sku: r.sku } }`.
- `loom.api-call-unmatched`: a write is called anywhere but as the subject of `match await` — as a
  statement, bound to a `let`, passed as an argument or read in the body.  Nothing would send it.
- `loom.api-use-not-a-call`: a `use` handle names something other than a call on an api operation.
- `loom.ui-binding-source-not-serving` / `loom.ui-binding-source-not-target`: the api is not served by
  the backend the page's frontend is generated against, so the call has no route to reach.

## 9. Builtin component library — closed

The set is **closed**: the top-level primitives (`WALKER_LAYOUT_PRIMITIVES`) plus
two sub-elements (`Tab`, `Column`), all declared in
`src/util/walker-primitive-names.ts` and dispatched from
`src/generator/_walker/registry.ts`.  Users compose them into their own
`component`s; they cannot add primitives.  The per-primitive reference, with
generated output for each, is
[`language-reference/16-ui-walker-primitives.md`](language-reference/16-ui-walker-primitives.md);
the table below is the map.

| Component | Purpose |
|---|---|
| `CreateForm { <Api>.create<T> }`, `OperationForm { <Api>.<op><T> }`, `WorkflowForm { <Api>.start<Wf> }`, `DestroyForm { <Api>.destroy<T> }` | The four named-leaf forms (the old polymorphic `Form { creates: \| runs: \| into: }` split into these). `DestroyForm` names the api's delete, not a loaded record — the emitter resolves it through the aggregate map, and anything else degrades to a comment on every target with no diagnostic (an honest gap to know about). |
| `OperationForm { <Api>.<write>(id: id), then: navigate(Ts.List()) }` | What the page does once the write has succeeded and the dialog has closed. React with `shadcn` only; other targets refuse it. The scaffold writes it on a command that takes the destroy's route. |
| `CreateForm { <Api>.create<T>, then: navigate(Ts.List) }` | What happens after the create, in place of the success toast and of opening the new record (the effects `DestroyForm`'s `then:` takes). React with `shadcn` only; other targets refuse it (`loom.target-frozen-unsupported`). The scaffold writes it on the tenant registry's New page, which also says that the new organization is separate and is opened only by its members. |
| `Stack`, `Group`, `Grid`, `Tabs` (+ `Tab`), `Card`, `Toolbar`, `Container`, `Paper`, `Breadcrumbs`, `Divider`, `Section`, `Sticky` | Layout primitives. `Section` is a semantic anchor target; `Sticky` a sticky-position wrapper; `Tab` is the sub-element of `Tabs` — `Tab { <label>, …children }`, a children container like `Card`: every positional after the label renders in the panel. |
| `Heading`, `Text`, `Bold`, `Italic`, `InlineCode`, `Badge`, `Stat`, `Empty`, `Anchor`, `Image`, `Avatar`, `Loader`, `Skeleton`, `Alert`, `KeyValueRow`, `Icon`, `Slot` | Display primitives. `Bold`/`Italic`/`InlineCode` are inline-emphasis spans, and a `Text` may interleave strings, `` `{hole}` `` templates and those spans as ONE sentence — `Text { "Read the ", Bold { "terms" }, " first" }` is the single catalog message `Read the <b>terms</b> first`, so a translator can reorder the parts (the tags are `<b>`, `<i>`, `<code>`; any other child is `loom.page-primitive-extra-children`); `Slot { }` renders the children a caller passed (component bodies only — `loom.slot-outside-component`); `Icon` is a builtin-name or `svg:` literal, decorative-by-default (`aria-hidden`) unless `label:` gives it meaning — which makes it a named `role="img"` and makes that name a user-visible slot, translated through the message catalog. |
| `Field`, `NumberField`, `PasswordField`, `MultilineField`, `Toggle`, `SelectField { label, bind, options }`, `FileUpload` | Bindable inputs, each `bind:`-bound to a `state` field. `MultilineField` is the textarea twin of `Field`; `SelectField` is a controlled single-select over a string-array `options:` expression; `FileUpload` binds a `File` state field (`loom.file-upload-not-file-field`). All accept an optional `error:` expression rendered in the pack's inline error slot (§8.2). |
| `FilterBar { page, … }`, `DateField`, `DateRangeField { label, from, to\|before }` | The filters of a list and the day inputs ([chapter 16](language-reference/16-ui-walker-primitives.md#filterbar--the-filters-of-a-list)); React with `shadcn` only. |
| `Chart { of:, kind:, x:, y: }` | Line / bar series over a **grouped** query-time `projection` — `kind:` is `"line"` or `"bar"` (`loom.chart-kind-invalid`), `of:` must be a grouped projection (`loom.chart-of-not-grouped`), and the accessors must be simple row fields (`loom.chart-accessor-not-field`). Ships on every frontend, LiveView included (inline SVG there — no JS charting library). |
| `Timeline { of: <entries> }` | A change-audited aggregate's history (the `AuditEntry` records served at `GET /<agg>/{id}/history`) as an ordered action / time / actor / field-change list. |
| `Action { operation, then? }`, `Button { label, on? }` | Action primitives. |
| `Modal { trigger, … }` | Disclosure surface — hosts an `OperationForm` (scaffold detail pages) or a state-controlled `open:` body. The state-controlled form ships on **all six frontends**. Flutter's dialogs are imperative (`showDialog` pushes a route), so there is no widget to conditionally render: it bridges through a generated `AppModalHost` that drives `showDialog` on the flag's rising edge and reports dismissal back, keeping the page's state the single source of truth. `title:` is a user-visible slot on both shapes — it is the dialog's title, translated through the message catalog. The two shapes do not COMBINE on every target: `Modal { open: <stateBool>, OperationForm { … } }` renders on Angular, Feliz and HEEx (which drive the dialog from their own trigger) and collapses the whole modal to a comment on React/Vue/Svelte/Flutter, so it is a compile error there (`loom.modal-controlled-op-form-unsupported`) — use the trigger shape, which drives the dialog itself. |
| `Money { value, currency?, decimals?, format? }`, `DateDisplay`, `EnumBadge`, `IdLink`, `FileLink` | Formatter primitives. `Money` renders the wire value **verbatim** by default — its own digits, locale-neutral, with no `Number()` coercion, no grouping separators, no currency symbol and no re-scaling, so a `NUMERIC(19,4)` value's 4th decimal is visible (Loom `money` has no currency dimension, so nothing may be invented for it). React on `shadcn` leaves out the zeros after the second decimal: `12.5000` shows as `12.50`, `12.3456` as it is. `decimals: n` re-scales the digit string to exactly *n* fraction digits, half-even — the backends' own rounding mode, never through a float. `currency: "EUR"` prefixes **the code you passed**, verbatim (`EUR 12.3456`). The contract is one shared implementation across all 15 design packs (`src/generator/_frontend/money-format.ts`; [design-packs.md](design-packs.md) § the money-display contract). Feliz renders the raw string and prefixes only a declared currency, so it matches by construction — it ignores `decimals:` on the verbatim path; Flutter follows the same contract through `Money.display` on the wire string. **`format: "locale"`** (or bare `format: locale`) is the opt-in locale mode: the same digits in the active locale's number conventions and currency placement (`1 234,50 €` in fr), formatted from the decimal string, never a float (`Intl.NumberFormat` on the JS frontends and Feliz, `intl`'s pattern on Flutter). Phoenix LiveView refuses it (`loom.target-unsupported#money-locale-format`). `Money { m }` over a built-in `Money` (`i.total`) shows `m.amount` with the code `m.currency`, a dash when an optional one is absent, and `format: "locale"` formats with `m.currency`; it renders on react + shadcn and a frozen design pack refuses it (`loom.target-frozen-unsupported`, `expr:moneyDisplay@ui`). |
| `ProvenanceInfo { of:, field: }` | A "?" disclosure over a `provenanced` field's lineage (a native `<details>`/`<summary>`; [provenance.md](provenance.md)). Reads the co-located `<field>_provenance` lineage; scaffolded onto a provenanced field's detail row. Renders on **five of the six frontends** (all but Flutter) plus the Phoenix/HEEx server render — React/Vue/Svelte/Angular/Feliz off the JSON wire sibling; HEEx reads the string-keyed jsonb struct field server-side (`<%= if … %>`/`<%= for … %>`). |
| `CodeBlock` | Syntax-highlighted code block. The highlighter is **vendored, not CDN-loaded**: a deployable with at least one `CodeBlock` gains a `highlight.js` dependency plus an emitted `src/lib/highlight.ts` (the 36-language `lib/common` bundle), so the app builds and runs air-gapped. It is loaded **lazily**: the module dynamic-imports the highlighter the first time an unhighlighted `pre code` appears, so it ships as its own chunk and a page with no code block never fetches it. An app without a `CodeBlock` gains neither, and a `language:` outside the bundled set degrades to plain text. `title:` is a user-visible slot — a caption above the sample, translated through the message catalog. The code SOURCE deliberately is not: translating code breaks it, so an untitled block leaves a page string-less. |
| `Table`, `Column` | Tabular display (data lambda accessors). `Column` is the sub-element of `Table`/`DataGrid`. `filter: <state>` binds a client-side search box above the table; it renders on the six `walkBody` frontends and on a CLIENT-paged table only. On HEEx there is no filter seam (`loom.table-filter-unsupported`), and a server-paged table's rows are one server window, so a client filter there would narrow that page rather than the result set (`loom.table-filter-server-paged`) — and a `Table { rows: rows, filter: q }` over a paged `.all` has no pager, which is refused (`loom.table-paged-read`). |
| `DataGrid` | **React, Vue, Svelte, Angular, Feliz.** Interactive grid over the same `Column` children — multi-column sort, per-column filters, column-visibility toggles, client pagination, optional row selection. Backed by [TanStack Table](https://tanstack.com/table); see §9.1 below. Sort, filter and pagination all run over the `rows:` it was handed — the grid issues no server read of its own; the `QueryView` around it reads the whole list (§9.1). Using it on HEEx or Flutter is a permanent compile error (`loom.target-unsupported#datagrid`) — use `Table`, which sorts and pages on every frontend (its client `filter:` is the six `walkBody` frontends, client-paged only — see the `Table` row). |
| `For { each: T[], empty?: markup, item => markup }` | List comprehension — emits the item lambda's markup once per element. TSX lowers to a keyed `.map` + `<Fragment>`, Vue to `<template v-for :key>`, Svelte to a keyed `{#each}`, Angular to an `@for (… ; track …)` block, Phoenix LiveView to a `for … do … end` block. A child primitive (nest inside a layout container — it isn't a standalone page body); the list key is the loop index. The optional `empty:` arm is rendered when the collection is empty — Svelte's native `{:else}`, a TSX `length === 0 ? … : .map(…)` ternary, a Vue `v-if` sibling `<template>`, Angular's `@for`/`@empty` block, a HEEx `Enum.empty?/1` guard. |
| `QueryView { of:, loading:, error:, forbidden?:, empty:, data:, single?:, paged?: }` | 4-arm query-state branching (collection or single-record), with an optional `forbidden:` arm that takes a 403 in place of `error:` (React with `shadcn` only). There a one-record read of a record that does not exist (404) shows `empty:`, and is not asked for again; a view with no `empty:` shows `error:`. The `data:` binding also exposes the paged envelope's page metadata — see §9.2. |

**Removed from earlier drafts:** `Wizard`, `Stage`, `Switch`, `Case`, `When`,
`Sequence` — all subsumed by `match` plus the state/transition primitives.  The
polymorphic `Form { creates: | runs: | into: | <instance>.<op> }` dispatcher is
also gone: it split into the four named-leaf forms above.  The `Form { … }`
snippets that remain in the §12 wizard sketches predate that split — read them
as the corresponding named-leaf form (the `into:` / `fields:` draft-binding
shapes are illustrative only; multi-step draft forms are a §14 non-goal, not a
shipped primitive).

**Containers vs fixed slots.** A layout primitive (`Stack`, `Group`, `Card`,
`Tab`, `Section`, `Toolbar`, `Container`, …) renders *every* positional as a
child. Most display primitives are not containers but fixed SLOT shapes, and
every design pack renders exactly their declared positions: `Stat { <label>,
<value> }`, `KeyValueRow { <label>, <value> }`, `Text { <text> }`,
`EnumBadge { <value> }`, `Image { <src> }`, `Icon { }` (named args only), and the
op-form `Modal { trigger: …, OperationForm { … } }` (which renders the trigger
button plus the operation's generated field set, and nothing else). Each
primitive's slot count is declared once, in `WALKER_PRIMITIVE_SLOTS`
(`src/util/walker-primitive-names.ts`), where every primitive is classified as
capped or as a children container — so a new one cannot land outside the rule.
An extra positional past the cap is rendered by nobody, so it is a validation error
(`loom.page-primitive-extra-children`) rather than content that silently
disappears — wrap the extra markup in a `Stack { … }` and pass that as the slot,
or use the state-controlled `Modal { …children, open: <stateBool> }`, which *is*
a children container.


**Accessibility is part of the primitive contract, not a pack concern.**  Each
registry entry declares its role / naming obligation, and three gates fire at
validation time: `loom.a11y-missing-alt` (an `Image` / `Avatar` with neither
`alt:` nor `decorative: true` — alt text is human content Loom cannot derive),
`loom.a11y-icon-only-no-name` (an icon-only `Button`, which a screen reader
would announce as the meaningless default), and `loom.a11y-theme-contrast` (a
`theme { … }` pair whose contrast ratio fails WCAG).

**Named arguments are read by name, so an unknown one is an error**
(`loom.page-primitive-unknown-arg`) — the vocabulary per primitive lives in
`src/util/walker-primitive-args.ts` and is tabulated in
[`language-reference/16`](language-reference/16-ui-walker-primitives.md).

A bare name anywhere in a page, component, frame or store must resolve to a
route parameter, a `state` field, a `derived` binding, an enclosing lambda's
parameter, a `let`, a store field or an enum value.  An unresolved one
(`Text { nosuchthing }`, `Column { "Name", o => nosuchthing }`,
`count := nosuchthing`) has nothing to read, so it is rejected as
`loom.unresolved-page-ref`, the ref-spelling twin of
`loom.unknown-page-element`.

`List` / `Detail` / `MasterDetail` were also retired: they were legacy
archetype names that never had walker renderers (they silently degraded to a
`// not supported` comment), so they're gone as standalone primitives — see
[decisions.md → D-NO-PAGE-ARCHETYPES](decisions/D-NO-PAGE-ARCHETYPES.md).  The
list / detail use case is served by the `scaffold` macro (§10), or by composing
`QueryView` + `Table` directly.  The **`scaffoldList { of: T }` /
`scaffoldDetails { of: T }` body sentinels earlier drafts of this doc described
never shipped either** — a page body naming one is a parse error (§4).

Six further names from earlier drafts of this table are not primitives:
`Dashboard` and `Review` (composite read-only pages — express them as a
`Stack`/`Grid` of the display primitives; the `Review(…)` calls in the §12
wizard sketches are illustrative, like the draft-form shapes above), `Select`
(use `SelectField`), `Fieldset` (an internal value-object render shape, not a
hand-writable input), and `Switch` (control flow is `match`; the boolean input
is `Toggle`).  A body naming any of them raises `loom.unknown-page-element`.
The closed set is exactly the rows above.

Users freely define their own `component`s, which compose these builtins.

### 9.1 `DataGrid` — the interactive grid

`Table` is deliberately simple and portable: it renders markup around a rows
expression the walker has already sorted/sliced, so all seven frontends
implement it. It covers single-column sort, one substring
filter, and prev/next paging — and for the scaffold's server-paged list the
server does the work anyway.

`DataGrid` is the case where hand-rolling stops paying: **multi-column sort,
per-column filters, and column visibility** are row-model concerns, which is
exactly what [TanStack Table](https://tanstack.com/table) is. So the primitive
delegates to it rather than growing `Table` a fourth and fifth interactive mode.

```ddd
page CustomerList {
  route: "/customers"
  state { picked: string[] }
  body: Stack {
    Button { "Delete selected ({picked.length})", onClick: bulkDelete },
    QueryView { of: SalesApi.listCustomers(), data: rows => DataGrid {
      Column { "Name", o => o.name, sortable: true, filterable: true },
      Column { "Tier", o => o.tier, sortable: true },
      rows: rows, selection: picked, multiSort: true, columnVisibility: true,
      pageSize: 25, testid: "customers-grid" } }
  }
}
```

| Arg | Meaning |
|---|---|
| `rows:` | The collection to render (usually a `QueryView` `data:` lambda param). |
| `Column { header, accessor, sortable?, filterable? }` | Same children as `Table`. A column whose accessor isn't a simple member has no value to sort or filter *by*, so both flags are forced off rather than emitted and silently ignored. |
| `multiSort:` | Shift-click accumulates sort columns instead of replacing. |
| `columnVisibility:` | Renders a per-column show/hide toggle row. |
| `pageSize:` | Client page size (default 25). |
| `selection:` | Names a `string[]` field in the page's `state { }`; the grid adds a leading checkbox column and keeps that field in sync with the selected rows' ids. |
| `testid:` | Test id on the grid root; also names the emitted component (`customers-grid` → `CustomersGrid`). |

**It emits a child component, not inline markup.** `useReactTable` is a hook,
and a `DataGrid` almost always sits in a `QueryView`'s `data:` slot, which the
walker emits as a *conditional expression* — a hook cannot run there. Hoisting
the hook to the page component doesn't work either (it needs `rows`, which only
exists inside the lambda), and a component declared *inside* the page would get
a fresh identity every render, remounting the grid and losing its sort state.
So the walker hoists a generic child to **module scope** and renders
`<CustomersGrid rows={…} />` at the call site — the same shape shadcn's own
DataTable recipe uses.

Only `selection:` crosses back out of that child. Sort, filter, and visibility
are opaque view-state nothing outside the grid reads; a selected-id list is the
one thing a sibling ("Delete selected (3)") has a real need for, so it lives in
`state { }` like any other page state. It must be declared `string[]` —
`loom.datagrid-selection-not-array` rejects any other type, and
`loom.datagrid-selection-not-state` rejects a ref that isn't a declared state
field (which the walker would otherwise silently drop).

The grid's **chrome** comes from the active design pack
(`primitive-data-grid.hbs` — all 15 JS design packs ship one); the TanStack wiring above it is framework-level. The checkbox column
is walker-emitted as a plain `<input type="checkbox">` rather than a pack
component: it is the one cell whose *behaviour* is load-bearing, so keeping it
out of the packs means selection needs no template change anywhere.

**Where the child lands differs by framework, and that is the whole reason the
grid is a walker seam rather than a pack template.** React declares the child at
module scope in the page's own file. A Vue SFC cannot — `<script setup>` compiles
to exactly one component per file — so the Vue target emits a whole
`src/components/<Name>.vue` and the page imports it like any other component.
Svelte does the same at `src/lib/components/<Name>.svelte`, and Angular at
`src/app/components/<kebab>.component.ts` (a standalone component needs both an
import line and an `imports: []` entry on the page). Cells diverge for the same
reason: React's column defs carry `cell: ({ row }) => <JSX/>`, while the other
three would have to return framework-specific render output, so a computed
column renders in the markup selected by column id.

**Feliz hosts the real row model too, through Fable interop.** It has no
per-component *file*, so the child is a `[<ReactComponent>]` declaration spliced
into `App.fs` ahead of the page views (F# is order-sensitive). Because the
walker resolves no DTO type name and F# has no structural typing to stand in for
that generic, the **call site** projects each row into a plain JS object — one
key per `accessorKey` column, plus a lazy `unit -> ReactElement` thunk per
computed column, closing over the typed row. `selection:` cannot be a direct
write on Feliz (Elmish state lives in `update`), so the grid dispatches a
`SetSelectedIds` Msg like any other bound input.

The two remaining targets are honest gaps, not silent ones, and both are
**permanent**. `loom.target-unsupported#datagrid` rejects a `DataGrid` on
**Flutter** and on **HEEx**, under one rule: `DataGrid` is a TanStack row model,
so a target can host it only if it can host TanStack *without forking its own
contract*.

- **Flutter** cannot host it at all: there is no Dart adapter or port, and while
  Flutter *web* has `dart:js_interop`, the shipping target is a native build
  with no JS runtime. Flutter's own `DataTable`/`PaginatedDataTable` are the
  trap the decision exists to avoid — they give you *a* grid, not *the same*
  grid.
- **HEEx** could, and that is exactly why it does not. A hand-rolled
  server-side grid is feasible — the rows are already in a socket assign, so
  sort/filter/paging would be `Enum.sort_by`/`Enum.filter`/`Enum.slice` over it
  — but it means re-deriving TanStack's `alphanumeric` ordering, multi-sort
  tie-breaks, `includesString` filtering and pagination edges in Elixir. The
  other road, a `phx-hook` mounting `table-core` over a `phx-update="ignore"`
  subtree, buys the real row model by handing a DOM island to JS that LiveView
  must not patch — forfeiting the server-rendered markup every other HEEx
  primitive is built on. `Table` is server-driven on HEEx and carries real sort
  + pagination, so Phoenix is not left degraded.

> **Note — a grid loads every row the caller may read, so a large list belongs
> in a paged `Table`.** The grid sorts, filters and pages in the browser, over
> the `rows:` it was handed. On React, a `QueryView` over an api's list read
> (`SalesApi.listOrders()`) whose rows go to a `DataGrid` therefore reads every
> page of the list, 500 rows a request, and shows the grid when the last page
> has answered; a page that fails is the view's `error:`. A paged handler's read
> is walked the same way; one whose route takes no `page` and `pageSize` query
> parameter is refused (`loom.datagrid-paged-read`). A read that passes a
> page (`listOrders(page: p, pageSize: 50)`) or a `paged: true` view asks for
> that page, and the grid works within it. The frozen frontends hand the grid the
> first page of the list.

**Svelte and Feliz drive `@tanstack/table-core` directly rather than an adapter.**
The official `@tanstack/svelte-table` peers on Svelte 3/4 — it predates runes —
and Svelte 5 support exists only in a `9.0.0-beta` whose API differs enough to
make the Svelte grid behave differently from the others. `table-core` is the
framework-agnostic package every adapter wraps, on the same v8 API, with no
framework peer; runes supply the reactivity the adapter would have. Feliz uses
the same package for the simpler reason that no F# adapter exists at all.

Two consequences are visible in the emitted code for both. *Every* state slice
is controlled, including `pagination`, because the table is rebuilt on each
render and an uncontrolled `pageIndex` would reset to 0 on every sort click. And
because `table-core`'s `getState()` returns the raw `state` option — it does not
merge its own defaults the way the framework adapters do — both targets spread
`table.initialState` in first. Without that, `getHeaderGroups()` throws and the
grid renders nothing, with the compiler and the bundler both reporting success.

---

### 9.2 `QueryView` over a paged read — the envelope's page metadata

The auto-`findAll` is **paged by default**, so `X.all` returns the
`paged<T>` envelope rather than a bare array:

```
paged(T) → { items: T[]; page: int; pageSize: int; total: int; totalPages: int }
```

`QueryView` binds its `data:` lambda so both halves of that envelope are
reachable from one binding — the rows to iterate, and the page metadata to
label:

```ddd
QueryView {
  of: SalesApi.listOrders(),
  data: rows => Stack {
    Text { rows.total },                     // 1 284 — across ALL pages
    For { each: rows, o => Text { o.id } }   // this page's rows
  }
}
```

```tsx
const orders = useOrderList();
…
<Text>{orders.data.total}</Text>
{ orders.data.items.map((o, oIdx) => ( … )) }
```

Note the two different levels of the same envelope. Which one `rows` itself
binds to depends on the mode:

| Mode | `rows` is | Written by |
|---|---|---|
| **auto-paged** — no `paged:` flag, but the query returns `paged<T>` | the row **array** (`.data.items`) | a body that shows the rows without paging them, such as `For { each: rows, … }`, and reads the page's own numbers (`rows.total`) |
| **explicit** `paged: true` | the **envelope** (`.data`) | the scaffold's server-paged list, whose `Table` reads `rows.items` and whose pager reads `rows.totalPages` |

In **both** modes a page-metadata read (`rows.total`, `rows.pageSize`,
`rows.totalPages`) resolves against the envelope. Under auto-paging the binding
was unwrapped one level, and the metadata read is re-rooted past that unwrap —
`rows` stays the array and `rows.total` is still the true all-pages count.
`rows.items` is deliberately **not** re-rooted: on an unwrapped binding `rows`
already *is* the array.

**Every frontend resolves it**, but not all of them by holding the envelope.
The four JSX frontends and HEEx keep the whole object, so a metadata read is a
plain member access. The two that decode the wire into typed values carry the
metadata deliberately, through the `renderPagedEnvelopeMember` seam:

| Frontend | How the metadata survives the decode |
|---|---|
| react / vue / svelte / angular / HEEx | the binding holds the envelope; nothing to do |
| **feliz** | the Elmish decoder splits it — rows into the read's `Remote<'T list>` field, metadata into a sibling `PageMeta` record — so `rows.total` resolves to `model.<Read>PageMeta.Total`. The list field stays a plain `'T list` because `View.idOptions` (FK selects) and the realtime refetch both read it |
| **flutter** | the Riverpod provider yields `Paged<T>` rather than a bare `List<T>`, so `rows.total` is a field of the loaded value |

### A `Table` over a paged read declares its pager

A list read answers one page, 20 rows unless the caller asks otherwise. A
`Table` that binds those rows and declares no pager is refused
(`loom.table-paged-read`): it would show the first page and give no way to the
rest. The paged form declares page state, passes it to the read, and gives the
table the server's page count:

```ddd
page TaskList {
  route: "/tasks"
  state { pageNum: int = 1, sortKey: string = "", sortDir: string = "asc" }
  body: QueryView {
    of: TasksApi.listTasks(page: pageNum, pageSize: 20, sortKey: sortKey, sortDir: sortDir),
    paged: true,
    data: rows => Table {
      rows: rows.items,
      page: pageNum, sortKey: sortKey, sortDir: sortDir, serverPaged: true, totalPages: rows.totalPages,
      Column { "Title", o => Text { o.title }, sortable: true, field: "title" } } }
}
```

```tsx
const [pageNum, setPageNum] = useState<number>(1);
const tasks = useTaskList({ page: pageNum, pageSize: 20, sort: sortKey, dir: sortDir });
…
<button type="button" disabled={pageNum >= Math.max(1, tasks.data.totalPages)} onClick={() => setPageNum(pageNum + 1)}>Next</button>
```

A paged handler's read (`pagedHandler`, or a `queryHandler … paged`) pages the
same way, its page passed beside its own parameters:
`TasksApi.listTaskByAbove(least: 3, page: pageNum, pageSize: 20)`. The quick fix
leaves sorting out there, since a handler may keep the order of its read.

The editor's quick fix (the diagnostic's `fixHint`) writes this form over the
bare table, and `node scripts/codemod-paged-table.mjs <files…>` applies it to
whole files.

These tables are the author's own paging, and are not refused:

| You wrote | Why |
|---|---|
| `paged: true` on the `QueryView` | you bind the envelope and drive it yourself |
| arguments on the read (`listTasks(page: 2, pageSize: 5)`) | you choose the page |
| `page:` or `serverPaged:` on the `Table` | you own the pager |
| a table over a plain array read | one response is the whole set |

A column takes `sortable:` and `field:` only when its accessor is a **simple
member read** (`o => o.name`, `o => Text { o.name }`) of a field the server
orders by: a required scalar or enum field that the read shows to everyone. A
computed column has no field behind it, so it does not sort.

### The flags are opt-ins; the shape is derived

`paged:` and `single:` look like they *declare* what a read returns. They do
not — both are properties of the find, resolved once in
`_walker/paged-query.ts` (`queryShape`) and consumed by the JSX walker, the
HEEx renderer, and the Feliz and Flutter read collectors alike:

| Fact | Derived from | What the flag adds |
|---|---|---|
| **paged** | the find returns `paged<T>` | `paged: true` also binds the ENVELOPE instead of unwrapping to the rows — a binding-shape choice the fact can't make for you (the scaffold's list reads `rows.items` itself) |
| **single** | the read is `byId`, or the find returns `T` / `T?` | nothing the fact doesn't already say; kept as an override |

Writing neither flag works: a hand-written
`QueryView { of: SalesApi.listOrders(), data: rows => For { each: rows, … } }` iterates records,
reports the true `rows.total`, and asks emptiness of the rows rather than of the envelope.

### 9.3 What an `of:` read may name — and what happens if it names nothing

A read primitive's `of:` (`QueryView`, `Chart`) resolves against the operations the
api routes:

| `of:` | the read |
|---|---|
| `<Api>.list<Aggs>(page:, pageSize:, sortKey:, sortDir:)` | the list read — paged by default (§9.2) |
| `<Api>.get<Agg>ById(id: id)` | the by-id fetch |
| `<Api>.get<Agg>History(id: id)` | the derived entity trail, on a **change-audited** aggregate ([`audit.md`](audit.md)) |
| `<Api>.<operation>(args…)` | any other read the api routes, such as the one `pagedHandler` / `pagedRoute` give a criterion |
| `<Api>.get<Projection>()` / `<Api>.list<Projection>()` | a readable query-time projection ([`projections`](language.md)) |

An aggregate, workflow or projection named directly (`X.all`, `X.byId(id)`) is refused with the api call to write
(`loom.ui-read-api-shaped`, `loom.ui-call-api-shaped`).  Anything else names no declaration, and is refused with
**`loom.ui-read-unresolved`** — which lists what the aggregate does expose.

Left to codegen, an unresolved read would import a hook the api client never
wrote, a build error that names the wrong place.

---

## 10. `pages(of: …)` and `home` — the page macros

Page macros are applied through the universal `has` clause and expanded in AST
phase ②:

```ddd
ui SalesAdmin has pages(of: [SalesApi]), home { }
```

`pages(of: [...])` takes the apis the ui calls: every aggregate an api routes
gets `area Orders { page List, page New, page Detail }`, and every workflow the
form that starts it and the pages of its instances.  `home` writes the landing
page and the `WorkflowsIndex`.  A frozen ui renders no api call and refuses both
(`loom.target-frozen-unsupported`); its pages are the static ones you write.

Beside them, documented in [`scaffold-macros.md`](scaffold-macros.md#the-page-macros-pagesof-api-and-home):
`routes` / `handlers` / `pagedHandler` / `pagedRoute` (the api/context side), and
**`dashboard`** (target `context`), which emits one singleton query-time
`projection` per aggregate — a row count plus a sum per numeric/money field,
aggregated in SQL — while `home` shows a matching row of `Stat` tiles (a money
tile through `Money`).  Both halves derive the projection name in
`_dashboard-shared.ts`.

Read models are `projection`s.

### What each scaffolded page contains

The macros are sugar: they emit each page with a
walker-stdlib body (built by `src/macros/stdlib/scaffold/_body-builders.ts`)
identical to one the user could hand-write. The contract per page:

| Page | Body |
|---|---|
| `<Agg>List` | Breadcrumbs · Toolbar (heading + "New" button) · `QueryView { of: <Api>.list<Aggs>(page: …, pageSize: …, sortKey: …, sortDir: …), paged: true }` → server-paged `Table`.  The first column names the row and links to its Detail page — the aggregate's `derived display: string`, as `Anchor { row.display, to: <Aggs>.Detail(row.id) }` (an aggregate with no `display` keeps a raw-id `IdLink` column instead).  Then up to **six** non-collection scalar columns in declaration order (`IdLink` / `EnumBadge` / `DateDisplay` / text by type), leaving out the fields `display` already reads and `timestamped` / `attributed`'s `updatedAt` / `createdBy` / `updatedBy`; the rest are named in `columns(of: …, except: […])`, and Detail shows every field.  Per-row testid. |
| `<Agg>New` | `requires`: the create's own gate, when the session decides it (the `<Workflow>Workflow` page takes its start's the same way). A create only the system principal may run has no page and no "New" button. Breadcrumbs · heading · `Card { CreateForm { <Api>.create<Agg> } }` — RHF + Zod + `useCreate<Agg>`, one input per required field. A field's declared default (`field: T = <expr>`) seeds that input when it is client-evaluable (constant / enum member); a default the server would otherwise fill (`now()`, `currentUser.<claim>`) is computed when the form opens and sent as shown (D-FORM-PREFILL); otherwise the input starts at the type-zero placeholder. |
| `<Agg>Detail` | Breadcrumbs · heading · `QueryView { of: <Api>.get<Agg>ById(id: id), single: true }` whose data card holds **three** sections: ① `KeyValueRow` per scalar field, then one read-only `KeyValueRow` per scalar `derived` value; ② `actions(…)`: one **operation control** per `public operation` and per routed command of your own on the record — a button that opens a `Modal` hosting an auto-generated `OperationForm { <Api>.<operation><Agg> }` bound to the `use<Op><Agg>` mutation hook (params dispatched by the same type rules as `CreateForm`).  A `when` gate disables the button while the state forbids the op; on an `auth: ui` frontend a `requires` that reads only `currentUser` hides it for a principal it refuses (an instance- or param-reading gate leaves it visible — the backend still answers 403). React with `shadcn` also hides an operation that writes a caller's value to a required `mask unless` field where the loaded record answers that field `null`: this caller may not read it, so every submit would be a 403; ③ one **related-entity list** per `contains` collection — a titled `Card { Table }` over `data.<containment>` with a `Column` per part field. |
| `Home` | Welcome text, any dashboard KPI tiles, and one launcher card per aggregate whose List page is ungated — a gated List is reachable from the role-filtered sidebar, which Home (a static body) cannot mirror. |
| `<Workflow>Workflow` | Breadcrumbs · heading · `Card { WorkflowForm { <Api>.start<Wf> } }`.  A sent form of a workflow that has instance pages opens that instance's page (`/workflows/<wf>/instances/<key>`, the key being the field the form sends). |

The Detail page's operations + related-entity lists are the
platform-completeness proof for the modal/disclosure and nested-table
primitives: if the macro can emit them, an explicit `page` can too
(see `examples/acme-order-explicit.ddd`).

### Override-by-name

An explicit `page <Name>` replaces the generated page with the matching name in
the same scope (`area Orders { page List { … } }`), and only that one.  To leave
a whole aggregate out, unfold the macro and delete its area.

### Validator obligations

- Each api named in `of:` exists (`loom.macro-arg-unresolved-ref`).
- Every aggregate the scaffolded pages read must be served by the hosting
  frontend deployable's `targets:` backend (`loom.ui-aggregate-unserved` — the
  check is on the pages' reads after expansion, so it covers hand-written pages
  too; see §3).
- A macro clause that survives into lowering unexpanded is
  `loom.scaffold-unexpanded`.
- No two pages share a generated name; an explicit `page <Name>` overrides exactly
  one.

---

## 10b. `area { … }` — page grouping, and the identity it defines

An `area <Name> { … }` block groups pages (and nested areas) inside a `ui`.
The scaffold emits one per aggregate (`area Orders { page List, page New,
page Detail }`), and you can write them by hand and nest them freely.

The area path is not cosmetic — **it is half of a page's identity**:

- **File placement.**  A page inside `area Ops { area Billing { … } }` lands at
  `src/pages/ops/billing/<page>.tsx` (`.vue`, `.dart`, `_live.ex`, … per
  frontend).  Lowering resolves this into `PageIR.emitPath`.
- **Emitted identifiers.**  `page.name` is unique only WITHIN one area scope, so
  every emitted identifier is derived from the area path plus the name:
  `area Ops { page Dashboard }` emits the React component `OpsDashboard`, the
  Angular `OpsDashboardComponent`, the Feliz `Page` case `OpsDashboard`, the
  Phoenix `OpsDashboardLive`, the Flutter `OpsDashboardPage`, and the Playwright
  page object `e2e/pages/ops-dashboard.ts`.  A page with no area keeps its bare
  name.  Scaffold aggregate pages are the one exception: their role name
  (`List`) is replaced by the aggregate-qualified `OrderList`, which is already
  unique.  (`pageEmitName` / `pageFileBase`, `src/ir/util/page-kind.ts` +
  `src/generator/_frontend/page-identity.ts`.)

Because that identity has to be unique, three rules are enforced:

| Rule | Diagnostic |
|---|---|
| Page names are unique **within one scope** (the ui top level, or one area) | duplicate-page error in `checkPageScope` |
| Area names are unique **within one scope** — two `area Ops { … }` blocks compute the same directory | `loom.ui-duplicate-area` |
| No two pages may resolve to the same `emitPath`, or claim the same scaffold archetype slot | `loom.ui-page-path-collision` / `loom.ui-page-slot-collision` |

Left unchecked, the last two would keep whichever page was written last, so
one page's body would vanish from the build.

**Overriding a scaffold page** means declaring yours in the SAME scope as the
scaffold's area — `area Orders { page List { … } }` at ui top level.  The macro
expander merges same-named areas and drops the synthesised `page List`, leaving
exactly one page in the slot.  Declaring it in a DIFFERENT scope
(`area Sales { area Orders { page List } }`) does not override anything: it is
a second page claiming the same archetype, and `loom.ui-page-slot-collision`
rejects it.

---

## 11. Navigation — the default sidebar and `frame:`

A ui's navigation is its frame's `nav:`: `frame: Frame { nav: Nav { NavLink { Orders.List() } } }`
([`language-reference/15-ui-pages-structure.md`](language-reference/15-ui-pages-structure.md#frames)).
On React/`shadcn`, `pages(of: …)` writes that frame as source
([`scaffold-macros.md`](scaffold-macros.md#the-scaffolded-frame)).  A ui with
neither a `frame:` nor a scaffold that writes one renders the generated default
shell, whose sidebar is derived:

```
1. Run the scaffold macro → pages, each carrying section / label / order /
   hidden menu metadata (defaults: aggregates and workflows → their context's name,
   the index of workflows from several contexts → "Workflows")
2. Apply explicit `page X` overrides (by name)
3. sidebar = the scaffold defaults, MERGED with this ui's own pages:
     - a hand-written page with a parameterless route appends to a "Pages"
       section,
     - a default entry whose route a page already claims is dropped, so a
       page is never listed twice,
     - a page the scaffold marks `hidden` (`New` / `Detail`) stays out.
```

Per-link auth: on an `auth: ui` frontend the shell hides a link when the linked
page's `requires` gate fails (the nav-side mirror of the page guard's
`<Forbidden/>`); a `NavLink` in a frame's `nav:` does the same.

## 12. Wizard via composition

Wizard is **not** a language construct. It's a pattern that emerges from
state + match + block-body lambdas + navigation. Two shapes both work:

### Single-page wizard (in-memory, fastest)

```ddd
page PlaceOrderWizard {
  route: "/orders/new"
  state { step: int = 0  customerName: string = ""  note: string = "" }
  derived canContinue: bool = customerName != ""

  action toReview() { step := 1 }
  action back()     { step := 0 }
  action submit()   { toast("Draft saved")  navigate(Home) }

  body: Stack { match {
    step == 0 => Stack {
      Field         { "Customer", bind: customerName },
      MultilineField { "Note",    bind: note },
      Button { "Continue", onClick: toReview, disabled: not canContinue }
    }
    step == 1 => Stack {
      KeyValueRow { "Customer", customerName },
      KeyValueRow { "Note", note.toUpper() },
      Button { "Back", onClick: back },
      Button { "Place order", onClick: submit }
    }
    else => Empty { "Unknown step" }
  } }
}
```

Note the `Stack { match { … } }` wrapper — a bare top-level `match` body is
currently dropped by the React and Svelte emitters (§7).  A real remote submit
would go through `match await` (§8) on a page that has the route id, or through
`CreateForm { SalesApi.createOrder }`.

### Multi-page wizard (URL-encoded state, deep-linkable)

```ddd
page CustomerStep {
  route: "/orders/new/customer"
  state { customer: string = "" }
  action next() { navigate(NoteStep(customer)) }
  body: Stack {
    Field { "Customer", bind: customer },
    Button { "Next", onClick: next }
  }
}
page NoteStep(customerId: string) {
  route: "/orders/new/note/:customerId"
  state { note: string = "" }
  action next() { navigate(ReviewStep(customerId, note)) }
  body: Stack {
    MultilineField { "Note", bind: note },
    Button { "Next", onClick: next }
  }
}
page ReviewStep(customerId: string, note: string) {
  route: "/orders/new/review/:customerId/:note"
  body: Stack {
    KeyValueRow { "Customer", customerId },
    KeyValueRow { "Note", note },
    WorkflowForm { SalesApi.startPlaceOrder }
  }
}
```

Both fall out of existing primitives: each step carries what the earlier steps
collected as typed page parameters, and the last step submits through the
workflow's own form.

---

## 13. Migration *(historical — completed)*

This section records the one-time migration off the pre-metamodel React
generator.  It is done; kept for the rationale.

**Explicit `ui` is required for every UI-mounting deployable.** No implicit
defaults — every `.ddd` file with a frontend deployable declares a `ui` block.
The minimum is a one-liner that recovers the old behaviour:

```ddd
ui WebApp has pages(of: [CatalogApi, SalesApi]), home { }

deployable webApp {
    platform: web
    design: shadcn
    targets:  api
    ui: WebApp { CatalogApi: api, SalesApi: api }
    port:     3001
}
```

`examples/acme.ddd` uses this form.  The validator rejects a UI-mounting
deployable without `ui:` (HTTP analogue: the deployable is missing its mount
point).

**Generator changes** (all landed):

- The legacy archetype renderer (`pages-builder.ts`) is **removed**.  Page
  bodies — hand-written and scaffolded alike — route through the shared body
  walker (`src/generator/_walker/walker-core.ts`; `react/body-walker.ts` is now
  a thin re-export), which dispatches every walker primitive into the active
  design pack.
- `pages-emitter.ts` is the shell emitter that wraps the walker's body output
  with `useForm` / mutation hooks / `useParams` / imports.
- `page-objects-builder.ts` stays — driven by route + testid metadata.
- Workflow plumbing lives in the walker's form primitives, and the theme is
  emitted from the pack layer (`react/templating/preparers/theme.ts`).

---

## 14. Open questions / non-goals *(v0 list, re-dispositioned 2026-09-03)*

- **Per-page theming.** *Still open.*  `theme { … }` is system-wide; a page
  picks a frame, not a palette.
- **Internationalisation.** **Resolved.**  The string-catalog layer ships: user-visible
  literals extract to `contracts/messages.en.json`, emit as `t("<key>", "<default>")`
  on every frontend, backtick templates lower to ICU messages, and
  `ddd i18n {extract,init,sync,status,check,prune}` is the translator workflow
  (`check --strict` is the CI gate).  Concatenation in a user-visible slot is now
  an error (`loom.user-visible-concat`, §5).  Text that names a MODEL element
  is keyed by the element, not by the page: `plural(Task)`, `label(Task)`,
  `label(Task.title)`, `label(Task.complete)` and `label(Status.Draft)` emit
  `t("Projects.Task.name.other", "Tasks")` and friends (key shape
  `<Ctx>.<Type>.<facet>[.<member>]`, `_system` for a root-level type), so a fact
  shown on six pages is one catalog entry.  The scaffold emits these calls for
  every model-derived word (headings, breadcrumbs, column headers, key-value
  labels, nav labels, operation triggers); the React forms key their field
  labels, enum options and submit buttons the same way.  The calls are allowed
  only in page / component bodies (`loom.model-text-outside-ui`), never inside a
  template or `+` chain (`loom.model-text-in-template`); `plural()` takes a type,
  not a member (`loom.model-text-plural-member`).  Both words are soft
  keywords: a field, parameter, containment or derived value may still be
  called `label`, but a `function` or `operation` may not (`label(x)` would read
  as the intrinsic).

  ```ddd
  Heading { plural(Task) }                     // t("Projects.Task.name.other", "Tasks")
  Column  { label(Task.title), x => x.title }  // t("Projects.Task.field.title", "Title")
  ```
- **URL-synced state.** **Resolved.**  `store X persist: url` syncs scalar store
  fields to the query string (`loom.store-url-field-invalid` for non-scalars);
  `persist: local` / `session` cover the storage cases (§6).
- **Multi-step named flows.** *Still open, and still a non-goal.*  `state` +
  `match` + named `action`s cover the wizard cases (§12); no `flow` keyword.
- **User-extensible component library.** *Partly resolved.*  The walker
  primitives stay closed, but the extension points around them shipped: user
  `component`s, `component X(…) extern from "<path>"` for hand-written render
  code, `function … extern` for hand-written logic, and the macro-authoring API
  ([`macro-api.md`](macro-api.md)) for source-level expansion.
- **App-shell beyond the default.** **Resolved.**  A ui's `frame: Frame { banner, nav, footer, notFound }`
  declares the shell regions (bodies are ordinary walker expressions); an
  `area` can replace it with its own `frame:` or add a `subframe:`.

---

## 15. Grammar sketch (appendix)

A faithful (but abridged) transcription of the UI productions in
`src/language/ddd.langium` as of 2026-09-03 — cross-references, soft-keyword
unions and unrelated members elided.  The grammar file is the authority.

```langium
// 1. `ui` is BOTH a SystemMember and a root-level ModelMember
SystemMember:
    Subdomain | Deployable | BoundedContext | TestE2E | UserBlock | AuthBlock
  | ThemeBlock | Ui | Api | Storage | Resource | ChannelSource
  | TimerSource | Capability | FunctionDecl;

// 2. Deployable's ui binding, plus `hosts:`
UiSugarBinding:   'ui' ':' ref=[Ui:ID] ','?;
UiComposeBinding: 'ui' ':' ref=[Ui:ID] '{' (bindings+=UiApiBinding (',' …)*)? '}' ','?;
UiApiBinding:     api=[Api:ID] ':' source=[Deployable:LooseName];

// 3. Ui block
Ui:
    'ui' name=ID header=DeclHeader? '{'
        ('framework' ':' framework=Framework ','?)?
        members+=UiMember*
    '}';

Framework returns string:
    'react' | 'svelte' | 'vue' | 'angular' | 'feliz' | 'flutter' | 'phoenixLiveView';

UiMember:
    UiNotification | UiFunction
  | Page | Component | Store | Area | FrameClause | SubframeClause;

UiNotification: 'on' context=[BoundedContext:ID] '.' event=[EventDecl:ID]
                    '(' bind=ID ')' '{' body+=AssignOrCallStmt* '}';
UiFunction:     'function' name=ID '(' params? ')' ':' returnType=TypeRef
                    'extern' 'from' externPath=STRING;

// 4. Page
Page:
    'page' name=ID ('(' (params+=Parameter (',' params+=Parameter)*)? ')')? '{'
        props+=PageProp*
    '}';

PageProp:
      RouteProp | TitleProp | RequiresProp | StateBlock | DerivedProp | ActionDecl
    | BodyProp | DescriptionProp | OgImageProp | CanonicalProp;

RouteProp:  'route' ':' value=STRING;
TitleProp:  'title' ':' value=Expression;
BodyProp:   'body'  ':' expr=Expression;
RequiresProp: 'requires' expr=Expression;

// 5. Component — `extern from` replaces the body
Component:
    'component' name=ID '(' (params+=Parameter (',' …)*)? ')'
        (extern?='extern' 'from' externPath=STRING)?
        ('{' decls+=ComponentDecl* ('body' ':' body=Expression)? '}')?;

ComponentDecl: StateBlock | DerivedProp | ActionDecl;

// 6. State / derived / action — shared by page, component and store
StateBlock:  'state' '{' fields+=StateField* '}';
StateField:  name=Name ':' type=TypeRef ('=' init=Expression)?;
DerivedProp: 'derived' name=ID ':' type=TypeRef '=' expr=Expression;
ActionDecl:  'action' name=(ID | 'write') '(' (params+=Parameter (',' …)*)? ')'
                 '{' stmts+=Statement* '}';

// 7. Store — shared client state, referenced by dotted name
Store:     'store' name=ID ('persist' ':' lifetime=LooseName)? '{' decls+=StoreDecl* '}';
StoreDecl: StateBlock | ActionDecl;

// 8. Area — page grouping by containment
Area:       'area' name=ID '{' members+=AreaMember* '}';
AreaMember: Page | Area | FrameClause | SubframeClause;

// 9. Frame — the shell around the routed pages of a ui or an area
FrameClause:    'frame' ':' (extern?='extern' 'from' externPath=STRING | value=Expression);
SubframeClause: 'subframe' ':' value=Expression;

// 10. Scaffolding is a MACRO, not a production
DeclHeader: items+=WordedItem ((',' items+=BareItem) | (','? items+=WordedItem))*;   // `is <Cap>` / `has <Macro>(…)`
MacroCall:  name=ID ('(' (args+=MacroArg (',' args+=MacroArg)*)? ')')?;
MacroArg:   name=LooseName ':' value=MacroArgValue;     // e.g. aggregates: [Order]

// 11. `match` — predicate arms OR variant arms, expression AND statement
Expression: Lambda | MatchExpr | TernaryExpr;

MatchExpr:
    'match' (subject=MatchSubject '{' varArms+=VariantArm* ('else' '=>' elseExpr=Expression)? '}'
           | '{' arms+=MatchArm* ('else' '=>' elseExpr=Expression)? '}');

MatchArm:     cond=Expression '=>' value=Expression;
VariantArm:   varType=TypeAtom (binding=ID)? '=>' value=Expression;
MatchSubject: {infer AwaitExpr} 'await' inner=MatchScrutinee | MatchScrutinee;

MatchStmt:       'match' subject=MatchSubject '{' varArms+=VariantStmtArm* … '}';
VariantStmtArm:  varType=TypeAtom (binding=ID)? '=>' ('{' body+=Statement* '}' | body+=Statement);

// 13. Lambda — expression body or statement block
Lambda: param=ID '=>' (body=Expression | '{' stmts+=Statement* '}');

// 14. Primitive/component invocation — one brace-form builder call
BuilderCall:  type=ContextQualifiedName '{' (entries+=BuilderEntry (',' entries+=BuilderEntry)* ','?)? '}';
BuilderEntry: name=LooseName ':' value=Expression | value=Expression;

// 15. `slot` / `action` parameter types
SlotType:   name='slot';
ActionType: name='action' ('(' arg=TypeRef ')')?;
```

`navigate(<Page>, { params })` and `toast(<msg>)` (on React with `shadcn` shown by the pack's own toaster, like every other message) are ordinary calls — resolved
in the page-language standard library at lowering time and lowered to typed
router calls / notifications (the walker's `navigate` arm,
`src/generator/_walker/walker-core.ts`).  A primitive is
written with braces, `Action { order.confirm }`; the paren form `Action { order.confirm }`
is refused (`loom.page-element-parentheses`).

---

## 16. LiveView lowering (`platform: elixir`)

A deployable that picks `platform: elixir` consumes the same `ui { … }` source
every other platform consumes — the metamodel is framework-neutral by design.
The generator (`src/generator/elixir/`) lowers the IR onto Phoenix LiveView
semantics.  Per-construct mapping:

| Metamodel construct | LiveView lowering |
|---|---|
| `page X { route: "/path", body: … }` | `lib/<app>_web/live/<page_snake>_live.ex` — a `Phoenix.LiveView` module with `mount/3`, `handle_params/3`, `handle_event/3`, `render/1`. |
| `state { step: int = 0 }` | `socket.assigns.step`; `mount/3` initialises via `assign(socket, :step, …)`. |
| `step := 1` (inside an `action`) | `assign(socket, :step, 1)` inside the corresponding `handle_event/3` clause — every handler is a hoisted clause, never an inline closure. |
| `store Cart { … }` | its own `lib/<app>_web/stores/<store_snake>.ex` module — a server-side per-process struct, so `persist:` beyond `memory` is rejected (`loom.store-lifetime-liveview-invalid`). |
| `match { p1 => v1, … else => fallback }` | `cond do p1 -> v1; … true -> fallback end`; `<%= cond do … end %>` in template position. |
| `requires <expr>` (page-level) | a guard in `handle_params/3` / the read-side predicate, rendered as Elixir. |
| `navigate(<Page>, {…})` | `push_navigate(socket, to: ~p"/route?…")` with the target page's route + interpolated args. |
| `CreateForm { of: T }` / `OperationForm` / `WorkflowForm` | `<.simple_form for={@form} phx-submit="save">` over `to_form(changeset)`. |
| Scaffolded page bodies | the same macro-emitted walker body every other frontend gets, rendered by the shared walker into `render/1`. |
| `SalesApi.Customer.create(args)` | a direct context call `<App>.Sales.create_customer!(args)` — no hook hoisting, since LiveView reads in `mount/3` / `handle_event/3`. |
| `QueryView { of: <Agg>.<op>(…) }` | the context-module function that operation names — `list_<agg>s` (`all`), `get_<agg>` (`byId`), `<find>_<agg>` (a declared or synthesized find) — called in `handle_params/3`. Resolved from the OPERATION, never guessed from the read's shape (§9.3). |
| Page object emission | unchanged — Playwright drives any rendered HTML, including LiveView, via the same testid-keyed page objects. |

**HEEx rides the shared walker.**  All seven frontends (react, vue, svelte,
angular, feliz, flutter, phoenixLiveView) drive `walkBody` through the
`WalkerTarget` seam (`src/generator/_walker/target.ts`).  LiveView's output
topology differs — hoisted `handle_event` clauses instead of inline lambdas,
`for … do` comprehensions instead of `.map`, `if`-blocks instead of ternaries —
and each difference is a seam `heex-target.ts` fills: `renderForEach`,
`renderConditionalChild`, `renderMatchChild`, `bindEventHandler`, the walk
scopes (`scopeSink`).  Its expressions render as Elixir through its own
expression renderer (`heex-walker-core.ts`, reached through
`renderExprOverride` / `renderTextContentOverride`), and the primitives that
bind a changeset or load an assign (the forms, `Table`, `FileUpload`, `Modal`,
`Chart`, `IdLink`, `Timeline`, …) render whole through the target's overrides.
Every other primitive renders through its shared emitter and the procedural
HEEx pack (`heex-pack.ts`).

Coverage is the HEEx showcase gate (`test/generator/elixir/heex-coverage.test.ts`):
every registered primitive the capability table admits on LiveView must be
reached by `test/fixtures/heex-showcase.ddd`.  The one primitive LiveView
refuses is `DataGrid` — a TanStack client row model has no LiveView analogue
(`loom.target-unsupported#datagrid`; use `Table`, which is server-driven with
real sort + pagination on HEEx).

## 17. See also

**Chaptered reference (the normative surface):**

- [`language-reference/15-ui-pages-structure.md`](language-reference/15-ui-pages-structure.md)
  — `ui` / `page` / `component` / `state` / `derived` / `action` / `area` / `menu` /
  `has pages(of: …)`, each with generated output.
- [`language-reference/16-ui-walker-primitives.md`](language-reference/16-ui-walker-primitives.md)
  — the full primitive inventory (slots, named args, per-target coverage) and the
  arity / argument / placement gates.

**Feature docs:**

- [`actions.md`](actions.md) — named `action`s, lambda-vs-action, `match await`,
  the effect marker, error variants.
- [`scaffold-macros.md`](scaffold-macros.md) — the macro stdlib (`scaffold`
  family incl. `dashboard`, `crud`, `softDelete`) and what `unfold`
  writes back.
- [`customization-gradient.md`](customization-gradient.md) — the no-code →
  full-code override path.
- [`design-packs.md`](design-packs.md) — how a pack renders these primitives;
  [`generators.md`](generators.md) — the per-target feature matrix.
- [`auth.md`](auth.md) (page `requires`, `auth: ui`), [`channels.md`](channels.md)
  (the `channel` / `on` ui members), [`provenance.md`](provenance.md)
  (`ProvenanceInfo`), [`architecture.md`](architecture.md) (deployable binding).

**Examples:**

- [`examples/acme.ddd`](../examples/acme.ddd) and
  [`examples/acme-order-explicit.ddd`](../examples/acme-order-explicit.ddd) —
  scaffolded and hand-written spellings of the same pages.
- [`web/src/examples/action-showcase.ddd`](../web/src/examples/action-showcase.ddd)
  — aggregate-typed component params and `Action`.
- [`examples/sales-ui.ddd`](../examples/sales-ui.ddd) — the original prototype
  for this document.  **Historical: it does not parse** (it uses the withdrawn
  `Dashboard` / `Review` / `Stat { api … }` shapes); read it as the design
  sketch it is, not as working source.
- `experience_gathered.md` — page-object lessons the metamodel continues to
  honour (1:1 page ↔ route, chainable methods, testid-driven, no abstraction
  over pack quirks).
