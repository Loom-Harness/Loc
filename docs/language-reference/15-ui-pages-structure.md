# 15. UI: pages & structure

The frontend surface: a `ui` block bound to a frontend deployable, holding `page`s (route + body), `component`s (reusable region trees), `store`s (shared client state with a lifetime), reactive `state` / `derived` / `action` members, live-event handlers, page-grouping `area`s, and the `has pages(of: …)` macro that synthesises CRUD pages from the apis the ui calls. Reach for this chapter to learn exactly what a page or component emits — and where the frontends diverge.

> **Grammar:** `Ui`, `UiMember`, `UiNotification`, `UiFunction`, `Page`, `PageProp`, `Component`, `ComponentDecl`, `Store`, `StoreDecl`, `StateBlock`, `StateField`, `DerivedProp`, `ActionDecl`, `Area`, `FrameClause`, `SubframeClause` · **Validators:** `loom.web-deployable-missing-ui` (+ `feliz`/`flutter` siblings) · `loom.ui-framework-unhostable` · `loom.ui-binding-unmountable-platform` · `loom.ui-page-path-collision` · `loom.ui-page-slot-collision` · `loom.unresolved-page-ref` · `loom.page-navigate-unknown` · `loom.api-answer-out-of-place` · `loom.component-missing-body` · `loom.slot-out-of-position` · `loom.slot-outside-component` · `loom.component-prop-type` · `loom.user-component-deferred-target` · `loom.ui-duplicate-area` · `loom.state-persist-invalid` · `loom.state-url-field-invalid` · `loom.state-url-init-not-constant` · `loom.state-url-name-taken` · `loom.state-url-password` · `loom.store-lifetime-invalid` · `loom.store-url-field-invalid` · `loom.store-state-inline-write` · `loom.missing-effect-marker` · `loom.effect-in-lambda` · `loom.instance-effect-needs-route-id` · `loom.op-form-needs-route-id` · **Docs:** [`../page-metamodel.md`](../page-metamodel.md), [`../actions.md`](../actions.md), [`../scaffold-macros.md`](../scaffold-macros.md)

The page metamodel is **framework-neutral**: one `ui { … }` source lowers onto **six** frontends — React (`react`), Vue 3 (`vue`), SvelteKit (`svelte`), Angular (`angular`), Feliz F#/Fable/Elmish (`feliz`) and Flutter/Dart+Riverpod (`flutter`) — plus the server-rendered `phoenixLiveView` framework hosted by a `platform: elixir` deployable. You switch target by the bound deployable's `platform:` (or the ui's `framework:`). Every `frontend` tab below is **real generated output** from the same `.ddd` — only the host framework's idiom differs.

## `ui` block & deployable binding

A `ui` is a `SystemMember` (peer to `subdomain`, `deployable`, `theme`). A frontend deployable mounts it via `ui: <Name>` and binds each api the ui names to the backend that serves it (`ui: WebApp { SalesApi: api }`). `loom.ui-binding-unmountable-platform` rejects a `ui:`/`hosts:` binding on a platform that mounts no UI.

A ui declares no api: a page names the system's api where it calls it (`SalesApi.getOrderById(id: id)`). `api Sales: SalesApi` inside a ui is `loom.removed-ui-api-param`. The binding is checked both ways: an api the ui names and the deployable does not bind is `loom.ui-binding-missing`, whose message is the clause to write; a bound api the ui never names is `loom.ui-binding-unused`. A ui that names no api is mounted with the bare `ui: WebApp`.

`UiMember`s are: `on <Context>.<Event>(e) { … }` (live events, below), `function <n>(…): T extern from "…"` (a typed pure helper implemented by a hand-written module — see [21. Externs](21-externs.md)), plus `page`, `component`, `store`, `area`, `frame:` and `subframe:`.

Every frontend deployable **must** name a ui — its absence is a hard error (`loom.web-deployable-missing-ui` and the `feliz`/`flutter` siblings); a frontend deployable without a ui is a host with no mount point. The deployable side of the binding (`platform:`, `targets:`, `auth:`, `design:`) belongs to [2. Systems & topology](02-systems-and-topology.md), which also owns the system-level `theme { … }` block.

A frontend is generated against the ONE backend its `targets:` names, so every aggregate the ui's pages read must belong to a context that backend serves. A page reading any other — typically one of a `has pages(of: [AApi, BApi])` whose target serves only `A` — is `loom.ui-aggregate-unserved` (the error names the ui, the subdomain and the `targets:` deployable); binding an api to any other backend is `loom.ui-binding-source-not-target`.

```ddd
system Frontends {
  subdomain Sales {
    context Sales has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        customerId: string
        status: string
        operation confirm() { }
        operation cancel() { }
      }
    }
  }

  api SalesApi has routes(of: Sales)

  ui WebApp has pages(of: [SalesApi]), home {
    page Home { route: "/" title: "Action showcase" body: Heading { "Action showcase", level: 1 } }
  }

  storage primary { type: postgres }
  resource salesState { for: Sales, kind: state, use: primary }

  deployable api {
    platform: node
    contexts: [Sales]
    resources: [salesState]
    serves: SalesApi
    port: 3000
  }

  deployable webApp {
    platform: web design: shadcn
    targets: api
    ui: WebApp { SalesApi: api }
    port: 3001
  }
}
```

The `framework:` key on the ui block sets its framework independently of the host (`ui Ops { framework: vue }` on a `platform: web` host) — the four static-bundle frameworks (react/vue/svelte/angular) all run on any static-bundle host, and a `platform: elixir` deployable hosts `phoenixLiveView` *plus* all four static bundles under `/app`. `feliz` and `flutter` host only themselves (their builds are `dotnet fable`+vite and the Flutter SDK, not the shared vite pipeline). `loom.ui-framework-unhostable` rejects a host/ui contradiction. Two deployables may mount one ui only if both render it in the same framework (`loom.ui-several-frameworks`); for a second framework, declare a second ui and share file-level components.

## `page` — route, title, body

A page is a route + optional typed parameters + a single-expression `body:`. The body is one walker expression — a layout primitive, a component invocation, a `QueryView`, a `For`, a `match`, or a plain value (`body: count`). A page without a `body:` is `loom.page-missing-body`, and one without a `route:`, which nothing could open, is `loom.page-missing-route`.

```ddd
page Home {
  route: "/"
  title: "Action showcase"
  body: Heading { "Action showcase", level: 1 }
}
```

The page file lands at the framework's idiomatic route location, default-exported as the route component; `title:` lowers to a document-title effect. On React with `shadcn` a page without one names its tab by its main heading, which on a scaffolded record page is the record's `display`.

::: tabs frontend
== react
```tsx
// src/pages/home.tsx
import { useEffect } from "react";
import { t } from "../i18n";
import { Title } from "@mantine/core";

export default function Home() {
  useEffect(() => { document.title = "Action showcase"; }, []);
  return (
    <Title order={1}>{t("page.Home.heading.s74b08", "Action showcase")}</Title>
  );
}
```
== svelte
```svelte
<!-- src/routes/(app)/+page.svelte -->
<h1 class="text-3xl font-bold tracking-tight">{t("page.Home.heading.s74b08", "Action showcase")}</h1>
```
::: end

(User-visible strings route through the `t()` catalog — see [the i18n translator workflow](../tools.md#i18n-translator-workflow-ddd-i18n).)

Other `PageProp`s: `title:` (an expression, so it may interpolate), `requires <expr>` (auth gate — renders a client-side `<Forbidden/>` guard on `auth: ui` frontends, and `requires true` shows the page without sign-in; see [`../auth.md`](../auth.md#public-pages)), `state { … }` / `derived` / `action` (below), and the SEO props `description:` / `ogImage:` / `canonical:` (plain string literals).  The app is one `index.html`, so these three belong to its landing page, the one at `/` or else the first page; on another page they are `loom.page-metadata-misplaced`.

**Route parameters.** `route:` takes a `STRING` that starts with `/` and writes a parameter as a whole part, `/:id` (`loom.page-route-invalid`). Every declared parameter is in the route, and where a page calls its api (React with `shadcn`) every part of the route is declared (`loom.page-route-params`); declared parameters (`page OrderConsole(customerId: string)`) type the framework's route-param hook, and every declared name the body references is destructured from it. `id` is magic: a `/…/:id` route binds `id` (and instance-op effects and `OperationForm` resolve against it) even when the page declares no parameter list.


Two pages that resolve to the same emit path are rejected by `loom.ui-page-path-collision` (a page's identity is its area path plus its name), and two pages claiming the same scaffold archetype slot by `loom.ui-page-slot-collision` — only one of them would be reachable from the router. A bare name anywhere in a page, component, frame or store (a table cell, a `match` arm, a `derived`, an action body) that resolves to no route param, `state` field, `derived` binding, lambda parameter, `let`, store field or enum value raises `loom.unresolved-page-ref` (the walker would otherwise emit a comment and silently drop the content). `navigate(<Page>)` with a name that is no page is `loom.page-navigate-unknown`, unless the path of that name (`/order_rows` for `OrderRows`) is a page's.

## `component` — reusable region tree

A `component` is a typed function from parameters (and optional local `state` / `derived` / `action` declarations) to a `body:` expression. It never declares a route. Parameters may be primitives, **aggregate instances** (`order: Order` — `order.confirm` resolves to the operation and the walker hoists the matching mutation hook), `slot` markers (caller-supplied children, walked in the *caller's* scope) or `action` / `action(T)` markers (caller-supplied behaviour). Components live `ui`-scoped or top-level (a `.ddd` can be a pure component library).

A call names only the component's own parameters: `OrderActions { ordr: o }` is `loom.component-unknown-arg`.

A `slot?` parameter declares an optional slot: its props field is optional, and a call may leave it out.

Firing an `action(T)` parameter takes one `T`, and firing a bare `action` takes nothing (`loom.call-arg-type`, `loom.call-arg-count`). The action a caller passes for it accepts a `T`, or takes no parameter (`loom.component-prop-type`):

```ddd
component Pick(n: int, onPick: action(int)) { body: Button { "Pick", onClick: onPick(n) } }

page Home {
  route: "/"
  state { picked: int = 0  note: string = "" }
  action keep(v: int) { picked := v }
  action write(v: string) { note := v }
  body: Stack {
    Pick { n: 1, onPick: keep },
    Pick { n: 1, onPick: write }   // Prop 'onPick' of component 'Pick' expects 'action(int)' but got 'action(string)'.
  }
}
```

```tsx
// react — src/components/Pick.tsx
export interface PickProps {
  n: number;
  onPick: (arg: number) => void;
}
<Button onClick={() => onPick(n)}>{t("Web.component.Pick.button.rmyty0", "Pick")}</Button>
```

A `component` may not take the name of a walker primitive (`Alert`, `Card`, `Table`, …): the page would render the primitive and never your component (`loom.component-shadows-stdlib`). A `valueObject`, `enum` or `domainService` may.

```ddd
component OrderActions(order: Order) {
  body: Toolbar {
    Action { order.confirm, then: navigate(Home) },
    Action { order.cancel }
  }
}
```

Each `Action { order.<op> }` wires a `use<Op>Order(order.id)` mutation; `then: navigate(Home)` chains a router push after the mutation resolves.

::: tabs frontend
== react
```tsx
// src/components/OrderActions.tsx
import { useNavigate } from "react-router";
import { Button, Group } from "@mantine/core";
import { useCancelOrder, useConfirmOrder } from "../api/order";

export default function OrderActions({ order }: OrderActionsProps) {
  const navigate = useNavigate();
  const confirmOrder = useConfirmOrder(order?.id);
  const cancelOrder = useCancelOrder(order?.id);
  return (
    <Group justify="space-between">
      <Button onClick={() => void confirmOrder.mutateAsync({}).then(() => { navigate("/"); })} loading={confirmOrder.isPending}>Confirm</Button>
      <Button onClick={() => void cancelOrder.mutateAsync({})} loading={cancelOrder.isPending}>Cancel</Button>
    </Group>
  );
}
```
== vue
```vue
<!-- src/components/OrderActions.vue -->
<script setup lang="ts">
import { reactive } from "vue";
import { useRouter } from "vue-router";
import { useCancelOrder, useConfirmOrder } from "../api/order";
const props = defineProps<{ order: OrderResponse }>();
const router = useRouter();
const confirmOrder = reactive(useConfirmOrder(props.order?.id));
const cancelOrder = reactive(useCancelOrder(props.order?.id));
</script>
<template>
  <div class="d-flex align-center justify-space-between ga-3">
    <v-btn @click='() => void confirmOrder.mutateAsync({}).then(() => { router.push("/"); })' :loading='confirmOrder.isPending'>Confirm</v-btn>
    <v-btn @click='() => void cancelOrder.mutateAsync({})' :loading='cancelOrder.isPending'>Cancel</v-btn>
  </div>
</template>
```
== svelte
```svelte
<!-- src/lib/components/OrderActions.svelte -->
<script lang="ts">
  import { goto as navigate } from "$app/navigation";
  import { useCancelOrder, useConfirmOrder } from "$lib/api/order";
  let { order }: { order: OrderResponse } = $props();
  const confirmOrder = useConfirmOrder(() => order?.id);
  const cancelOrder = useCancelOrder(() => order?.id);
</script>

<div class="flex flex-row items-center justify-between gap-4">
  <button type="button" class="app-btn app-btn-primary" onclick={() => void confirmOrder.mutateAsync({}).then(() => { navigate("/"); })}>Confirm</button>
  <button type="button" class="app-btn app-btn-primary" onclick={() => void cancelOrder.mutateAsync({})}>Cancel</button>
</div>
```
== angular
```ts
// src/app/components/OrderActions.ts — a real standalone component with @Input()s
@Component({
  selector: "app-order-actions",
  imports: [MatButtonModule],
  template: `
      <div class="app-toolbar" role="toolbar" aria-label="Actions">
        <button mat-button (click)='onConfirmOrder()' [disabled]='confirmOrder.isPending()'>Confirm</button>
        <button mat-button (click)='onCancelOrder()' [disabled]='cancelOrder.isPending()'>Cancel</button>
      </div>`,
})
export class OrderActions {
  @Input() order!: OrderResponse;
  readonly router = inject(Router);
  readonly confirmOrder = useConfirmOrder();
  async onConfirmOrder(): Promise<void> {
    const id = this.order?.id;
    if (!id) return;
    await this.confirmOrder.mutateAsync({ id, input: {} });
    this.router.navigateByUrl("/");
  }
  // …
}
```
::: end

A `Slot {}` in the body renders the children the caller passed; the caller supplies them positionally (`Panel { "Basket", Stack { … } }`). `Slot {}` outside a component is rejected by `loom.slot-outside-component` (a page has no caller), and the `slot` / `action` param markers are valid only on a component parameter list (`loom.slot-out-of-position`, `loom.action-out-of-position`). A call site whose argument doesn't match the declared param type raises `loom.component-prop-type`. A slot value is opaque: reading a member of it (`s.title` on `s: slot`) is `loom.slot-member-access`.

An `extern` component takes no children on Angular: Loom does not know its selector, so the children are dropped with the warning `loom.component-children-unsupported`.

```ddd
component Panel(title: string) {
  body: Card { title, Slot {} }
}
```

```tsx
// src/components/Panel.tsx — `slot` children land as ReactNode
export interface PanelProps { title: string; children?: ReactNode }
export default function Panel({ title, children }: PanelProps) {
  return (
    <Card withBorder padding="md">
      <Title order={3}>{title}</Title>
      {children}
    </Card>
  );
}
```

A component with no `body:` (and no `extern from "…"`) is rejected by `loom.component-missing-body`; `extern from "path"` declares a hand-written component the generator references (emitting a `<Name>.props.ts` typed-props interface) but does not itself emit — declaring both is `loom.extern-component-has-body`.

> **Honest gaps — components that a target defers.** Angular and Feliz each **defer** component shapes their emitters can't render, and `loom.user-component-deferred-target` names the exact shape rather than letting the component vanish: on Angular, a body whose api read takes an `@Input()` as an argument (the hoisted read runs in the constructor, before Angular sets inputs); on Feliz, a body that needs a route id, reads a `store`, or issues a `<Agg>.byId(…)` read (whose fetch a *page* fires on route entry). Flutter drops a component carrying an async effect (`loom.flutter-async-effect-unsupported`). A Flutter component may issue reads, but it may not read the route `id`, a `store` or `currentUser`, or combine `state` with a read (`loom.user-component-deferred-target`); host that on the page and pass the value in. Phoenix/HEEx has no gap here: a component that renders a form, `QueryView`, `Table`, `FileUpload` or `Chart` needs the host page's LiveView process (assigns, uploads, `handle_event` clauses), so the walker inlines it into each caller — its params are the caller's argument expressions, its `Slot()` the call's children — and the bindings register on the host LiveView. Two instances on one page register identical bindings once and share the host assigns, so give them reads that do not depend on a differing param (two same-named reads on one page already collide the same way).

## `state` / `derived` / `action`

A `state { … }` block declares reactive local fields (`name: Type = init`); `derived name: Type = Expr` is a computed read; writes use `:=`. Each lowers to the framework's native reactivity primitive — and that mapping **is** the cross-framework divergence.

A page's state belongs to its path. When a parameter of the path changes (`/orders/1` to `/orders/2`), React with the `shadcn` pack opens the page anew: `state` is back at its initial values, forms are empty and dialogs are closed, so nothing typed for one record is saved on another. A changed query string keeps the state, and a [`store`](#store--shared-client-state-with-a-lifetime) outlives both. A `component` starts anew the same way when it is given another record: another value of an `X id` parameter, or an aggregate with another id. No other argument restarts it, since a text argument can change with every keystroke, where a path cannot. So a component told its record by a text key (`code: string`) keeps what was typed when that key changes: pass it the id.

```ddd
page Counter {
  route: "/counter"
  state { count: int = 0 }
  derived label: string = `Clicks: {count}`
  action bump() { count := count + 1 }
  body: Stack {
    Heading { label, level: 2 },
    Button { "Increment", onClick: bump }
  }
}
```

The write lives in a named `action`, referenced by name from the control. Writing it inline (`onClick: e => { count := count + 1 }`) is rejected by `loom.effect-in-lambda` — see [`../actions.md`](../actions.md) for the read-vs-write split that rule enforces.

::: tabs frontend
== react
```tsx
// useState + useMemo; the action hoists to a const, `:=` lowers to the setter
import { useState, useMemo } from "react";
export default function Counter() {
  const [count, setCount] = useState<number>(0);
  const label = useMemo(() => ("Clicks: " + String(count)), [count]);
  const bump = () => { setCount((count + 1)); };
  return (
    <Stack>
      <Title order={2}>{label}</Title>
      <Button onClick={bump}>{t("page.Counter.button.132vha", "Increment")}</Button>
    </Stack>
  );
}
```
== svelte
```svelte
<!-- Svelte 5 runes: $state + $derived; `:=` is an in-place assignment -->
<script lang="ts">
  let count = $state<number>(0);
  const label = $derived(("Clicks: " + String(count)));
  const bump = () => { count = (count + 1); };
</script>
<h2 class="text-2xl font-semibold tracking-tight">{label}</h2>
<button type="button" onclick={bump}>{t("page.Counter.button.132vha", "Increment")}</button>
```
::: end

`action name(params) { stmts }` names a handler so it can be referenced by identity instead of an inline lambda — positionally distinct from the `action(T)` param type and the `Action {}` render primitive (`loom.action-out-of-position` guards the slot). `+=` / `-=` are **type-driven**: arithmetic on a scalar target, append/remove on a collection target (`tags += newTag` → `[...tags, newTag]`). Nested writes (`draft.zip := v`) rebuild immutably on React, mutate in place on Vue/Svelte.

`signOut()` is a view effect like `navigate()` and `toast()`. Only a page or component `action` body may call it (`loom.action-sign-out`), and the deployable mounting the ui declares `auth: ui`. `signIn()` is its counterpart on a public page, under the same rules (`loom.action-sign-in`).

**What a ui body may hold.** A page, component or store body is checked against one vocabulary before any frontend sees it:

| Code | Rejects (on every frontend) |
|---|---|
| `loom.ui-this-unbound` | `this` — a ui body has no aggregate instance in scope |
| `loom.lambda-param-type-unknown` (warning) | a member read off a lambda parameter no source typed (`e => e.count` outside a `For` / `Table` / `Chart` / `QueryView` / collection op) — the member would type as a guessed `string` |
| `loom.ui-assign-not-state` | `:=` / `+=` / `-=` on a name that is not the host's own `state` field (a `let`, a param, another store's field) |
| `loom.intrinsic-unknown` / `loom.unknown-member` | a method the stdlib does not define on a `state` / action-param / store value or a row (`s.indexOf(…)`, `xs.reverse()`, `xs.filter(…)` — write `.where(…)`), or a value-object `function` |
| `loom.ui-find-call-arity` | a find read called with a different number of arguments than the find declares |
| `loom.unresolved-action-ref` | a bare call in a page, component **or store** action that names no sibling action, ui function or view effect |

A few shapes render on some frontends only; `loom.ui-body-feature-unsupported` refuses them where they don't, from one table (`UI_BODY_FEATURE_RENDERERS` in `src/ir/validate/checks/ui-body-vocabulary-checks.ts`). Feliz does not render a block lambda or an action named as a value inside an action, a `match await` nested in an arm or beside other statements. Flutter does not render a nested `match await`. No frontend renders a `match await` in a store action: await the operation in the page action and call the store action from its arm. The string regex `.matches(…)` renders on Phoenix LiveView only.

### State in the address

`state persist: url { … }` on a page keeps its fields in the page's address, so a list with its filters, sort and page number can be linked, and Back undoes a change. A page may have a plain `state { … }` beside it for what belongs to this visit only. It renders on React with the `shadcn` pack; a frozen frontend or pack refuses it (`loom.target-frozen-unsupported`).

```ddd
page Tasks {
  route: "/tasks"
  state persist: url { q: string = ""  status: Status[] = []  pageNum: int = 1 }
  action open() { status := [Status.Open]  pageNum := 1 }
  body: Stack { Field { "Title", bind: q }, Button { "Open", onClick: open } }
}
```

```tsx
// src/pages/tasks.tsx (excerpt)
const pageAddress = {
  q: urlValue<string>(anyText, ""),
  status: urlList<string>((text) => enumParam(text, ["Open", "Done"] as const), []),
  pageNum: urlValue<number>(intParam, 1),
};

export default function Tasks() {
  const address = useUrlState(pageAddress);
  const [q, setQ] = address.q;
  const [status, setStatus] = address.status;
  const [, setPageNum] = address.pageNum;
  const open = () => { setStatus(["Open"]); setPageNum(1); };
```

- **The address decides.** `/tasks?q=door&status=Open&status=Done` opens the page with those values: the parameter has the field's name, and a list repeats it. A link, a reload, Back, Forward and coming back from sign-in all read it.
- **A field at its start value is left out**, so `/tasks` is the page as it starts. Start values are therefore constants.
- **A wrong value counts as none.** Text that is not of the field's type (`?pageNum=x`), or a page number or sort key the called list does not take, gives the start value. So does an amount with more digits than its type holds. A page number past the end of the list keeps its place, and the view offers the last page.
- **One change is one step of the history**, however many fields an action sets. Typing into a `Field`, `NumberField` or `MultilineField` is one step per pause of 300 ms, or when the input is left.

A field holds text, a number, `money`, `bool`, `date`, `datetime`, an enum value or an `X id`: one, an optional one or a list.

| Code | Rejects |
|---|---|
| `loom.state-persist-invalid` | `persist:` with another value than `url`, or on the `state` of a component or a store |
| `loom.state-url-field-invalid` | a field of another type: a record, a value object, a `File`, `json` |
| `loom.state-url-init-not-constant` | a start value that is not a constant (`currentUser.id`, a route parameter) |
| `loom.state-url-name-taken` | a name the address already uses: `lang`, `tenant`, `returnTo`, `signInFailed`, or a field of a `persist: url` store of the ui |
| `loom.state-url-password` | a field a `PasswordField` binds |

### Effect markers and `match await`

A remote mutating command called from an action carries an invisible async boundary, so it must be **marked**: `match await <Api>.<operation>(…) { … }`, whose arms name what comes back. It sends any write an api routes: a create (`Order id o => …`), an operation, a `commandHandler`, a workflow start, or a write that answers nothing (`Ok => …`); [Actions](../actions.md#match-await--awaiting-a-remote-command) lists what each success arm binds. On React with the shadcn pack the call names the api's operation; the other frontends spell it `<Api>.<Agg>.<op>(…)`.

```ddd
page OrderDetail(id: Order id) {
  route: "/orders/:id"
  state { message: string = "" }
  action confirm() {
    match await SalesApi.confirmOrder(id: id) {
      Order o    => { message := o.code }
      Rejected r => { message := r.reason }
    }
  }
  body: Stack { Text { message }, Button { "Confirm", onClick: confirm } }
}
```

```tsx
// src/pages/order-detail.tsx — the marker lowers to await + a tagged-union switch
const confirmOrder = useConfirmOrder(id ?? "");
const confirm = async () => { {
  let result: ConfirmOrderResponse;
  try {
    result = await confirmOrder.mutateAsync({});
  } catch (e) {
    if (e instanceof ApiError) {
      result = { ...(e.body as Record<string, unknown>), type: "Rejected" } as ConfirmOrderResponse;
    } else {
      throw e;
    }
  }
  switch (result.type) {
    case "Order": { const o = result; setMessage(o.code); break; }
    case "Rejected": { const r = result; setMessage(r.reason); break; }
  }
} };
```

The gates around this shape:

| Code | Rejects |
|---|---|
| `loom.missing-effect-marker` | a remote mutating command called with no `match await` |
| `loom.variant-match-placement` | a statement `match` on an enum value (`match stage { New => { … } … }`): an action branches by value, so assign the value form, `label := match stage { New => "new", else => "open" }` |
| `loom.async-effect-subject-unsupported` | `match await` on a read, a plain value or an unknown name: there is nothing to send |
| `loom.match-unknown-variant` | an arm that names something the route does not answer |
| `loom.effect-in-lambda` | an effect (`#effect`) or remote mutation (`#remote-mutation`) inside a render-tree lambda |
| `loom.match-await-arg-mismatch` / `loom.match-await-arg-type` | awaited call whose arguments don't match the operation signature |
| `loom.instance-effect-needs-route-id` | an instance-op `match await` on a page whose route declares no `:id` |
| `loom.op-form-needs-route-id` | `OperationForm { of:, op: }` (no bound record) on a page whose route declares no `:id`; on React with `shadcn`, `id` read on a page whose route has no `:id`, or in a component without a parameter `id` |
| `loom.feliz-async-effect-unsupported` / `loom.flutter-async-effect-unsupported` | an async-effect shape those two frontends don't render |

## `store` — shared client state with a lifetime

A `store` is a `ui`-level container of `state` + named `action`s, reused verbatim from the page/component surface. There is **no** `use` clause: a page or component references it by dotted qualified name (`Cart.lines` reads, `Cart.clear()` calls), and the per-page store dependency is derived from the resolved refs at emit time. An optional `persist:` picks where the state lives — `memory` (default), `local`, `session` or `url`.

```ddd
store Cart persist: local {
  state { lines: string[] = []  count: int = 0 }
  action add(sku: string) { lines += sku  count += 1 }
  action clear() { lines := []  count := 0 }
}
```

::: tabs frontend
== react
```ts
// src/stores/cart.ts — zustand + the persist middleware for `persist: local`
export const useCart = create<CartState>()(
  persist(
    (set) => ({
      lines: [],
      count: 0,
      add: (sku) => { set((s) => ({ lines: [...s.lines, sku] })); set((s) => ({ count: s.count + 1 })); },
      clear: () => { set(() => ({ lines: [] })); set(() => ({ count: 0 })); },
    }),
    { name: "shop.store.Cart", storage: createJSONStorage(() => localStorage) },
  ),
);
```
== flutter
```dart
// lib/stores.dart — a Riverpod Notifier; `persist:` hydrates in build()
class CartNotifier extends Notifier<CartState> {
  @override
  CartState build() {
    ref.listenSelf((_, next) => _persist(next));
    final blob = StorePersist.read(_persistKey);
    return CartState(lines: _loadLines(blob), count: _loadCount(blob));
  }
  static const String _persistKey = 'shop.store.Cart';
  void add(String sku) {
    state = state.copyWith(lines: [...state.lines, sku]);
    state = state.copyWith(count: state.count + 1);
  }
  // …
}
```
::: end

On React with `auth: ui`, a `persist: local` or `persist: session` store belongs to the signed-in user: the storage key ends in that user, so the next one to sign in on the browser starts from the declared defaults. On a ui with public pages a visitor has a copy too, and signing in hands it over: a basket filled before the sign-in is the user's basket after it, in place of the one they had kept. A visitor's copy still at its defaults is dropped, and the user's own stands. The kept copy stays in the browser's storage, where whoever sits at it can read it with the browser's own tools, so keep nothing confidential there.

A page consuming it subscribes per field, and a bare `onClick: Cart.clear` resolves to the store action:

```tsx
// src/pages/basket.tsx (excerpt)
const clear = useCart((s) => s.clear);
const lines = useCart((s) => s.lines);
```

The store gates:

| Code | Rejects |
|---|---|
| `loom.store-lifetime-invalid` | a `persist:` value outside `memory \| local \| session \| url` |
| `loom.store-init-not-constant` | a store field default that is not a constant (React/Vue/Svelte/Angular): it may use literals, lists, operators, `? :`, enum values, `string(…)` and value objects of those — it is evaluated when the store is created |
| `loom.store-url-field-invalid` | a non-scalar field in a `persist: url` store (only string/number/bool/enum/id round-trip through the query string) |
| `loom.store-state-inline-write` | a page/component action writing store state directly (`Cart.count := …`) — mutate through a store action |
| `loom.store-current-user-unbound` | a store action reads `currentUser` on a react, vue, svelte, angular or flutter frontend — a store holds no session; the page passes the value as a parameter |
| `loom.store-action-view-effect` | a view-scoped effect (`navigate`, `signOut`, …) inside a store action — a store has no router |
| `loom.store-action-cycle` | store actions that call each other cyclically |
| `loom.ui-body-feature-unsupported` / `loom.target-frozen-unsupported` | `match await` in a store action on a frozen frontend; React with the shadcn pack runs it |
| `loom.store-lifetime-liveview-invalid` | any `persist:` tier but `memory` on `phoenixLiveView` (a server-side per-process struct has no browser storage) |
| `loom.store-cross-store-on-liveview-invalid` | a LiveView store action calling a *different* store's action |
| `loom.store-lifetime-target-unsupported` | a persisted field whose type the Feliz (`#field`) or Flutter (`#flutter-field`) codec cannot round-trip |

## `QueryView` & page parameters

`QueryView { of:, loading:, error:, empty:, data:, single?: }` branches on the four async states of a repository find. A `data: o => …` lambda binds the loaded record; the `o` parameter resolves in the lambda's scope (so an aggregate-param component can consume it). A `/…/:id` route binds `id` for the read.

```ddd
page OrderConsole(id: Order id) {
  route: "/console/:id"
  body: QueryView {
    of: SalesApi.getOrderById(id: id),
    single: true,
    loading: Loader {},
    empty: Empty { "Order not found" },
    data: o => OrderActions(order: o) }
}
```

::: tabs frontend
== react
```tsx
// src/pages/order-console.tsx (React, shadcn)
export default function OrderConsole() {
  const { id } = useParams<{ id: string }>();
  const order = useOrderById(id);
  return (
    <>
      { order.isLoading && (
        <Loader2 className="h-4 w-4 animate-spin" role="status" aria-label={t("chrome.loading", "Loading")} />
      ) }
      { order.isError && ( null ) }
      { !order.isLoading && !order.isError && !order.data && (
        <div className="flex min-h-[200px] items-center justify-center"><p className="text-sm text-muted-foreground">{t("Web.page.OrderConsole.empty.r9m7fu", "Order not found")}</p></div>
      ) }
      { order.data && ( <OrderActions order={order.data} /> ) }
    </>
  );
}
```
== angular
```ts
// src/app/pages/order-console.component.ts (the read is spelled SalesApi.Order.byId(id) here) — a WALKED component mounts by its own selector
@Component({ imports: [MatProgressSpinnerModule, OrderActions], template: `
  <div>
    @if (orderById.isLoading()) { <mat-progress-spinner mode="indeterminate" diameter="32"></mat-progress-spinner> }
    @if (!orderById.isLoading() && !orderById.isError() && !orderById.data()) {
      <div class="app-empty">{{ t("page.OrderConsole.empty.r9m7fu", "Order not found") }}</div>
    }
    @if (orderById.data()) {
      <app-order-actions [order]='orderById.data()!'></app-order-actions>
    }
  </div>
`})
export class OrderConsoleComponent {
  private readonly route = inject(ActivatedRoute);
  readonly id = this.route.snapshot.paramMap.get("id") ?? "";
  readonly orderById = useOrderById(this.id);
}
```
::: end

**Calling the api.** On React with the shadcn pack a page reads and writes through the api declaration, and naming an aggregate, workflow or projection is refused (`loom.ui-read-api-shaped`, `loom.ui-call-api-shaped`). `use order = SalesApi.getOrderById(id: id)` names a read once, in a page or component; `can SalesApi.shipOrder(id: id)` asks the permission probe; `OperationForm { SalesApi.shipOrder(id: id), onResult: … }` submits a write, and a write on a listed row is an `action` with declared parameters. A write whose error case is dropped is `loom.unhandled-result`. See [page-metamodel.md § Calling an api operation](../page-metamodel.md#calling-an-api-operation).

On the React, Vue and Svelte targets reads are cached with TanStack Query: a result goes stale after 5 s, and a failed read is retried once. A form or button submit that never reaches the server shows "Could not reach the server. Try again."

**Projection reads.** A page may read a `projection` ([10. Repositories & queries](10-repositories-and-queries.md) § `projection`) only when it is an **unkeyed query-time** projection — a whole-table singleton or a `group by` list. A keyed or folded projection has no frontend client, so reading one raises `loom.ui-projection-read-unsupported#not-ui-consumable`; hosting a projection-reading ui on a frontend that generates no projection client raises `#frontend-has-no-client`.

## Live events — `on <Context>.<Event>`

A ui listens to published events directly and renders them as they arrive; it declares no channel, and the wire (SSE) is derived. The event is `published` (`loom.ui-listener-internal-event`) and carried by a `delivery: broadcast` channel (`loom.ui-listener-uncarried`), which puts it on the browser stream. A handler body supports `toast(<expr>)` and `refetch(<Aggregate>[, …])` — anything else is `loom.ui-handler-statement-unknown`, and an unknown refetch target is `loom.ui-handler-refetch-target`. An event with a `sensitive(…)` field cannot be listened to (`loom.ui-listener-tagged-field`): a push is no audited read, so leave the field out of the event and `refetch` the row.

**Without sign-in.** On a backend that requires sign-in, a visitor's stream carries only what is public: an event or completion notice whose every source reads under `requires true` (`policy { read X requires true }`), holds no tenant's rows and has no row rule. It arrives as a notice, the event's name and the ids of those sources, never its payload, so a handler that a visitor runs can `refetch` but a `toast` reads no field (`loom.ui-listener-visitor-field`). A signed-in caller's stream is unchanged.

`on <Name>.updated(k)` listens to a folded projection or a workflow with state instead: it runs when a row has finished folding, or an instance has moved, with `k` bound to its key ([channels.md](../channels.md) → "Completion notices"). The target finishes a key: a folded projection or a workflow with state (`loom.ui-listener-not-read-model`).

```ddd
context Orders {
  published event OrderConfirmed { order: Order id }
  channel Lifecycle { carries: OrderConfirmed  delivery: broadcast  retention: ephemeral }
}
ui WebApp {
  on Orders.OrderConfirmed(e) { toast(`Order {e.order} confirmed`) }
}
```

```svelte
<!-- src/lib/components/RealtimeHandlers.svelte — renderless, mounted once in the root layout -->
<script lang="ts">
  import { subscribeRealtime } from "$lib/api/realtime";
  import { toast } from "$lib/toast.svelte";
  $effect(() => {
    return subscribeRealtime((event) => {
      switch (event.type) {
        case "OrderConfirmed":
          toast.success("Order " + String(event.order ?? "") + " confirmed");
          break;
      }
    });
  });
</script>
```

A handler that would be silently dropped is warned about rather than lost: `loom.ui-realtime-unsupported`, when the frontend framework has no realtime consumption. (Every shipping frontend has one, so the warning is the seam the next framework trips until it ports; the sibling arm for a *backend* that serves no wire was deleted in wave C2 — every shipping backend serves it, and a frontend deployable with no `targets:` or with a frontend target is already a phase-④ error.) The channel declaration itself is [14. APIs, storage, resources & channels](14-apis-storage-resources-channels.md) / [`../channels.md`](../channels.md).

## `area`

`area Name { … }` groups pages into a named functional division: a contained page's file lands under `src/pages/<area-path>/<page>`, the path joining down the nesting (`area Ops { page Dashboard { … } }` → `src/pages/ops/dashboard.tsx`). Duplicate area names in one scope are rejected by `loom.ui-duplicate-area` — the area path *is* the on-disk identity, so two same-named blocks would overwrite each other. The `scaffold` macro names each aggregate's pages by **role** (`List`/`New`/`Detail`) inside a per-aggregate `area`, so a page is linked area-qualified: `Orders.List()`.

A ui's navigation is its frame's `nav:` ([Frames](#frames)); the generated default shell derives its sidebar from the pages when a ui declares no `frame:`.

## Typed page links

A link names the page it goes to, and the compiler checks it. `Board()` is a page declared directly in the `ui`; `Admin.Users()` is a page inside `area Admin` (the path from the ui, through nested areas). A page whose `route:` has `:placeholders` declares them as parameters, and a link passes them in order: `Detail(t.id)`. A link goes where a link target goes — the `to:` of an `Anchor` or `Button`, the page of a `NavLink`, or the first argument of `navigate(…)` — and lowers to the page's route as a string, each placeholder filled by its argument. On React `navigate(…)` also takes a path computed at run time (`navigate("/orders/" + code)`).

```ddd
ui WebApp {
  page Detail(id: Thing id) { route: "/things/:id"  body: Text { "…" } }
  area Admin { page Users { route: "/admin/users"  body: Text { "…" } } }
  page Board(id: Thing id) {
    route: "/board/:id"
    body: Stack { Anchor { "Open", to: Detail(id) }, Button { "Users", to: Admin.Users() } }
    action back() { navigate(Admin.Users()) }
  }
}
```

```tsx
// src/pages/board.tsx
<Anchor component={RouterLink} to={("/things/" + String(id))}>{t("WebApp.page.Board.anchor.…", "Open")}</Anchor>
<Button onClick={() => navigate("/admin/users")}>{t("WebApp.page.Board.button.…", "Users")}</Button>
```

| Code | When |
|---|---|
| `loom.link-unknown-page` | `Admin.Nope()` — the area exists, the page does not; or a link to a primitive or component name that no page has |
| `loom.link-args` | the link does not pass exactly the page's declared parameters, unnamed and in order |
| `loom.link-arg-type` | an argument does not fit the parameter's declared type |
| `loom.link-params-undeclared` | the page's route has placeholders but the page declares no parameters |
| `loom.link-no-route` | the page has no `route:` |
| `loom.link-path-string` | a `to:` written as a path of the app (`"/orders"`) in a ui on the reference pair; an in-page `#anchor` or an absolute URL is allowed |
| `loom.link-position` | a page link written anywhere but a link target |

A walker primitive, component or ui function keeps its name over a top-level page of the same name, and a store, api or channel parameter over an area of the same name. Where a link target is written a primitive or component cannot be meant, so `navigate(Button())` and `to: Card()` name the pages `Button` and `Card` (and are `loom.link-unknown-page` when no such page exists).

## Frames

`frame:` is the markup around every routed page below its scope. On a `ui` it frames all the ui's pages, the scaffolded ones included; on an `area` it frames the pages inside that area, replacing the inherited frame, and `frame: none` renders them bare. Pages never name a frame. The routed page fills the frame's main region, inside the generated crash boundary, so a crashing page leaves the frame standing. The crash panel it shows names this page load's correlation id and offers Reload. The generated api client mints that id once per page load and sends it as `X-Correlation-Id` on every request, so the backend's log lines for the load carry it. The panel cannot be restyled or removed.

A frame stays mounted across navigation, so a region holds no local state: a component it renders, directly or through another component, that declares `state { … }` is `loom.frame-local-state`. State that outlives navigation is a `store`.

A routed page that no menu entry or link points to still builds, with a warning naming it (`loom.page-unlinked`). A page is reached by the default sidebar when the ui has no frame of its own, by a `NavLink`, by a string link equal to its route (a typed page link lowers to one), by a link that starts a route with parameters (`"/orders/" + o.id`), or by an `IdLink { …, of: Order }`. The landing page `/` is always reached. There is no mark to silence the warning for a page reached only from outside.

`Frame { … }` is the value of a `frame:` and appears nowhere else. Its regions, each optional: `banner: { start, center, end }`, `nav`, `aside`, `footer`, `loading` (shown in the main region while a page's code loads) and `notFound` (the page for an unknown address — on the ui's frame only, since an area adds no route prefix). Menus are ordinary markup: `Nav { … }` is a navigation landmark (named by `label:`, "Primary navigation" by default) that the design pack collapses behind a toggle on narrow screens; `NavSection { "Label", … }` groups links under a heading; `NavLink { Page() }` links to a page without parameters, labelled by its `label:` or the page's constant `title:`, and marks itself the current page on that page and the pages below its route. The macro [`menu()`](22-macros.md#menu--inside-a-frames-nav) in a `Nav` writes a section and link per page of the ui.

```ddd
ui Shop {
  frame: Frame {
    banner: { start: Anchor { "Shop", to: Home() }, end: LocaleSwitcher {} },
    nav: MainNav {},
    notFound: Empty { "Page not found" }
  }
  component MainNav() {
    body: Nav { NavLink { Home() }, NavSection { "Reports", NavLink { Reports.Revenue() } } }
  }
  page Home { route: "/" title: "Home" body: Text { "…" } }
  area Reports { page Revenue { route: "/reports/revenue" title: "Revenue" body: Text { "…" } } }
  area Kiosk { frame: none  page Scan { route: "/kiosk" title: "Scan" body: Text { "…" } } }
}
```

```tsx
// src/App.tsx — the ui's frame is the layout route every framed page renders in
function AppShellLayout() {
  return (
    <Frame hasBanner={ true } bannerStart={<><RouterLink to="/" …>Shop</RouterLink></>} nav={<><MainNav /></>} …>
      <AppErrorBoundary>
        <React.Suspense fallback={ <RouteLoading /> }>
          <Outlet />
        </React.Suspense>
      </AppErrorBoundary>
    </Frame>
  );
}
// src/components/MainNav.tsx
<nav aria-label={ "Primary navigation" }>
  <div className="flex flex-col gap-1">
    <NavLink to="/" exact>{ "Home" }</NavLink>
    <NavSection label={<>Reports</>}><NavLink to="/reports/revenue">{ "Revenue" }</NavLink></NavSection>
  </div>
</nav>
```

A ui built by `pages(of: …)` gets its frame from the macro: a menu of its pages, and a banner with the brand, the tenant and locale switches and sign-out ([Scaffold macros](../scaffold-macros.md#the-scaffolded-frame)). A `frame:` you write replaces it whole.

A `NavLink` is the current one on its page and on the pages below its route, except where another link of the same `Nav` lies below it: beside `/workflows/ship`, a link to `/workflows` is current on `/workflows` alone. A `NavSection` whose links are all gated renders its heading only while one of those gates passes.

### Hand-written frames

A frame may be hand-written code: `frame: extern from "<path>"`, on a ui or an area, the same hatch a component has. The module at the path (relative to `src/`) receives the routed page as `children`, plus the session, the locale and the current path, typed by a generated `FrameProps`. The routed page still sits inside the generated crash boundary, so a crash leaves the hand-written frame standing. Loom writes a typed contract and a wrapper; the module is yours: `ddd scaffold` writes a stub once, and `generate system` refuses while the file is missing.

```ddd
ui Web {
  frame: Frame { banner: { start: Text { "Shop" } } }
  area Field {
    frame: extern from "./frames/BottomTabs"
    page Today { route: "/field" title: "Today" body: Text { "Today" } }
  }
}
```

```tsx
// src/App.tsx — the area's pages render in a layout route around the wrapper
function FieldFrameLayout() {
  return (
    <FieldExternFrame>
      <AppErrorBoundary>
        <React.Suspense fallback={<RouteLoading />}>
          <Outlet />
        </React.Suspense>
      </AppErrorBoundary>
    </FieldExternFrame>
  );
}
// src/frames/_extern/FieldExternFrame.tsx — generated: supplies the props
<UserFrame session={null} locale={locale} path={pathname}>{children}</UserFrame>
// src/frames/_extern/frame.props.ts — generated
export interface FrameProps { children: ReactNode; session: null; locale: string; path: string }
// src/frames/BottomTabs.tsx — yours
export default function BottomTabs({ children, path }: FrameProps) { … }
```

`session` is `null` when the ui has no sign-in; with `auth: ui` it is `FrameSession | null` (`{ user, signOut }`), null for a visitor on a [public page](../auth.md#public-pages). `locale` is the active locale tag (the source locale when the ui has no catalog).

A `NavLink` to a page that declares `requires` renders only while the signed-in user passes that gate, so a menu does not advertise a page the user is refused. It applies under `auth: ui`, where the page's own guard runs, and the link reads the same `currentUser`; until the session is known nothing of the frame renders, so a gated link never flashes. A visitor on a public page passes no gate that reads `currentUser`.

```ddd
page Console { route: "/console" title: "Console" requires currentUser.role == admin body: Text { "…" } }
component MainNav() { body: Nav { NavLink { Home() }, NavLink { Console() } } }
```

```tsx
const currentUser = useSession().user as Record<string, any>;
// …
<NavLink to="/" exact>{ "Home" }</NavLink>
{currentUser.role === "admin" ? (
  <NavLink to="/console">{ "Console" }</NavLink>
) : (
  null
)}
```

`frame:`, `subframe:` and the frame primitives render on React with the `shadcn` pack; every frozen target refuses them (`loom.target-frozen-unsupported`) and keeps its generated shell.

| Code | When |
|---|---|
| `loom.frame-duplicate` | a ui or an area declares more than one `frame:`, or an area more than one `subframe:` |
| `loom.frame-value` | a `frame:` value that is neither `Frame { … }`, `none` nor `extern from "…"` |
| `loom.frame-misplaced` | `Frame { … }` anywhere but a `frame:` value, `Subframe { … }` anywhere but a `subframe:` value |
| `loom.frame-banner-field` | a `banner:` region other than `start`, `center`, `end` |
| `loom.frame-not-found-area` | `notFound:` on an area's frame |
| `loom.frame-subframe-ui` | a `subframe:` on a ui |
| `loom.frame-subframe-value` | a `subframe:` value that is not `Subframe { … }` (there is no `subframe: none`) |
| `loom.frame-subframe-with-frame` | an area with both `frame:` and `subframe:` |
| `loom.frame-subframe-region` | `notFound:` or `error:` on a `Subframe` |
| `loom.link-navlink-target` | a `NavLink` without exactly one page link |
| `loom.link-navlink-params` | a `NavLink` to a page that takes parameters |
| `loom.link-navlink-label` | a `NavLink` with no `label:` to a page without a constant title |
| `loom.removed-layout` | a `layout Name { … }` declaration or a `layout:` page property — the shell is the `frame:` |
| `loom.removed-menu` | a `menu { … }` block on a ui or a page — navigation is the frame's `nav:` |

### Sub-frames

`subframe:` on an `area` adds a sub-frame inside the frame the area's pages inherit — the ui's frame, an enclosing area's frame, the default shell, or none (`frame: none`). `Subframe { side, top, loading }` is its value and appears nowhere else: `side` is a column beside the page (a section menu), `top` a bar above it, `loading` what the page region shows while a page's code loads. The routed page fills the sub-frame, inside the crash boundary, and the sub-frame adds no landmark of its own. Sub-frames stack down the area chain, outermost first: a page in `area A.B` renders frame, then `A`'s sub-frame, then `B`'s. A `frame:` or `frame: none` on an area replaces everything inherited above it, the sub-frames included. An area declares one shell clause — `frame:` or `subframe:`, not both — and a ui declares only `frame:`.

```ddd
ui Web {
  frame: Frame { banner: { start: Text { "Shop" } }, nav: Nav { NavLink { Settings.Profile() } } }
  area Settings {
    subframe: Subframe {
      side: Nav { NavLink { Settings.Profile() }, NavLink { Settings.Team() } },
      top: Text { "Settings" }
    }
    page Profile { route: "/settings/profile" title: "Profile" body: Text { "…" } }
    page Team { route: "/settings/team" title: "Team" body: Text { "…" } }
  }
}
```

```tsx
// src/App.tsx — the sub-frame is a layout route nested inside the frame's
<Route element={<AppShellLayout />}>
  <Route element={<SettingsSubframeLayout />}>
    <Route path="/settings/profile" element={<SettingsProfile />} />
    <Route path="/settings/team" element={<SettingsTeam />} />
  </Route>
  <Route path="*" element={…} />
</Route>
```

## The tenant switcher

`OrgSwitch { }` lists the tenants the caller can work in and switches the tab
between them. It reads two routes of the api, each named as
`<Api>.<handler>` with no parentheses:

| Argument | Route | Gives |
|---|---|---|
| `mine:` | the caller's own memberships, each row `{ tenant, name, role }` (the tenancy block writes `MyMemberships`; `has routes` mounts it at `GET /me/memberships`) | "Your tenants" |
| `others:` | a paged registry search with a query parameter (the tenancy block writes `SearchOrgs`; `has routes` mounts it at `GET /tenants/search`) | "Support access" |

```ddd
api PeopleApi has routes(of: Core)
ui Web {
  frame: Frame {
    banner: {
      end: OrgSwitch {
        mine: PeopleApi.myMemberships,
        others: PeopleApi.searchOrgs
      }
    }
  }
}
```

```ts
// react: src/lib/tenant.ts — added to every request of the tab's api client
return {
  "x-tenant-context": current.tenant,
  ...(current.reason ? { "x-access-reason": current.reason } : {}),
};
```

"Support access" appears only when `others` answers more tenants than the
caller has memberships in. Entering one asks for a reason, which the tab sends
with every request until it leaves that tenant, and the frame shows it. The
choice lasts per browser tab, and every live view is re-read on a switch. The
`mine:` and `others:` requests carry no tenant header. A caller with one tenant
and nothing to support sees nothing. A tenant is named by the registry's
`display`, else `name`.

The deployable behind the ui needs `tenant: user.<claim>` or `tenant: header`;
a `path` source is refused (`loom.ui-tenant-switch-path-tenant`). A switcher whose
argument names the wrong route is `loom.ui-tenant-switch-source`, and two that
disagree are `loom.ui-tenant-switch-conflict`.

The live-event stream (`/realtime/events`) carries no choice from the switcher. On node the server closes a stream after 15 minutes; the browser reconnects, which checks the token and the tenant membership again.

**Links.** A link sends no header, so a link to a link-only route (one that
answers a raw body or a redirect) carries the tab's tenant as the `tenant`
query parameter, and the node backend reads it on those routes in place of
`x-tenant-context`. Membership still decides entry; a tenant entered without one
needs a reason, which a link cannot send, so the request answers 400. Every
other route refuses the parameter with a 422. A route may not bind its own `tenant` query
parameter (`loom.route-tenant-param-reserved`), and a frozen backend refuses the
link.

```ddd
Anchor { "Export", href: SalesApi.exportOrders(since: d) }
```

```tsx
<a href={tenantHref(`${API_BASE_URL}/orders.csv?${new URLSearchParams({ "since": String(d) })}`)}>Export</a>
```

## `has pages(of: [Api])` and `has home`

`ui WebApp has pages(of: [SalesApi]), home { … }` is compile-time sugar that synthesises full pages from the apis the ui calls: a list, a new and a detail page per aggregate an api routes, the form that starts each workflow, and the list and detail of its instances. `home` writes the landing page. The pages call the api's operations (`SalesApi.listOrders(…)`), and `unfold` prints them as source. See [22. Macros](22-macros.md#pagesof-api-and-home--ui).

`has scaffold(…)` is `loom.removed-scaffold`, which prints the line to write instead. Per aggregate `pages` writes three pages with bodies like hand-written ones:

| Page | Body |
|---|---|
| `<Agg>List` | Breadcrumbs · Toolbar (heading + "New") · `QueryView { of: <Api>.list<Aggs>(…) }` → `Table`, one `Column` per non-collection scalar field. |
| `<Agg>New` | Breadcrumbs · heading · `Card { CreateForm { <Api>.create<Agg> } }` — one input per writable field, client-side validation. |
| `<Agg>Detail` | Breadcrumbs · heading · `QueryView { of: <Api>.get<Agg>ById(id: id), single: true }` → field rows + one operation control per `public operation` + a related-entity list per `contains`. |

**Override by name:** a `page <Name>` you write in the same scope replaces the generated page of that name, and only that one. Two pages may not take the same generated name or slot (`loom.ui-page-path-collision` / `loom.ui-page-slot-collision`). Beside a context that `has dashboard`, `home` shows a row of `Stat` tiles from that context's projection. The macros are documented in [22. Macros](22-macros.md) and [`../scaffold-macros.md`](../scaffold-macros.md); the primitives each body is built from in [16. UI: walker primitives](16-ui-walker-primitives.md).
