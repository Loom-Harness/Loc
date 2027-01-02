# 22. Macros & the `has` clause

A macro is a compile-time `has <Macro>(...)` clause that splices AST into its host declaration **before** lowering — it expands to ordinary `.ddd` you could have written by hand. The most instructive "output" of a macro is therefore the **expanded source**, not the target language: every macro has a source-equivalent, and the `unfold` refactor ejects it verbatim. This chapter covers the `has` invocation and its argument forms, the stdlib macros, the built-in *capabilities* they compose with, the `defineMacro` authoring surface, the macro validation gates, and `unfold`.

> **Grammar:** `DeclHeader`, `MacroCall`, `MacroArg`, `MacroArgName`, `MacroArgValue` · **Pipeline:** macro expansion is phase ② (AST→AST), before scope/link · **Validators:** `loom.unknown-macro`, `loom.macro-word-mismatch`, `loom.removed-with-header`, `loom.macro-target-mismatch`, `loom.macro-arg-*`, `loom.macro-threw`, `loom.macro-escapes-host`, `loom.macro-non-ast-result`, `loom.capability-host-invalid` · **Source:** [`src/macros/`](../../src/macros/) · **Docs:** [`../scaffold-macros.md`](../scaffold-macros.md), [`../macro-api.md`](../macro-api.md)

Macros expand at AST phase ②, so a synthesised member is indistinguishable from a hand-written one by the time scope resolution, validation, lowering, and codegen run. That is why the examples below pair the **written** `.ddd` with its **expanded** `.ddd` (a `macro` tab group) — and, where the macro feeds backend output, one `backend` tab showing what the expansion ultimately emits.

## The declaration header

The header after a declaration's name carries two words: `is` names capabilities, `has` attaches macro calls. A macro is admitted on exactly four hosts — `aggregate`, `context`, `ui`, and `api` — matching the four macro target kinds (`MacroTarget` in [`src/macros/api/define.ts`](../../src/macros/api/define.ts)). Items are comma-separated and applied left to right, so they compose; either word may repeat, and a bare name after a comma continues the previous word:

```ddd
aggregate Order is softDeletable, optimisticallyConcurrent has softDelete {   // capability, then macro
  reference: string
}
```

```ebnf
DeclHeader: parts+=HeaderPart (','? parts+=HeaderPart)*;
HeaderPart: ('is' | 'has') calls+=MacroCall (',' calls+=MacroCall)*;
MacroCall:  name=ID ('(' (args+=MacroArg (',' args+=MacroArg)*)? ')')?;
```

A bare name (`has crud`) is the zero-arg form; the parentheses are optional. `has` resolves each name against the macro registry; `is` resolves it against the capability inventory (the built-in prelude plus any `capability` declared in the workspace; see [Capabilities](11-capabilities-filters-stamps.md)), and the wrong word is `loom.macro-word-mismatch`. A capability is a pure *domain-state* mixin, so it is rejected on a `ui` or `api` host (`loom.capability-host-invalid`). A `has` item never changes a declaration outside its host, and a macro that needs a capability on its host adds the `is` item itself, visible in `unfold`. The formatter prints the `is` items first, then the `has` items, each word once. The old `with` header is `loom.removed-with-header`.

## Argument forms

A macro arg is `name: value`. The grammar admits five value shapes (`MacroArgValue`); the arg *name* is a `MacroArgName` — `LooseName` plus `requires` — so soft keywords like `aggregates:` / `contexts:` work as parameter names, and so does the gate parameter `crud` / `softDelete` take (`has crud(requires: <Policy>)`). `requires` is admissible in this position ONLY; it stays a hard keyword everywhere a statement or a header gate clause can start.

| Form | Syntax | Example | Used by |
|---|---|---|---|
| string | `"…"` | `of: "Order"` | project-local macros |
| bool | `true` / `false` | `updateOnly: true` | `crud` |
| int | `42` | `depth: 2` | project-local macros |
| ref | bare `ID` | `of: Sales` | `routes(of:)` |
| ref-list | `[ID, ID, …]` | `of: [SalesApi]` | `pages(of:)` |

Ref / ref-list values are **bare identifiers**, not Langium cross-references — macro expansion runs before linking, so the expander resolves them against a document-wide inventory it builds itself (`MacroArgValue` in [`ddd.langium`](../../src/language/ddd.langium)). A macro declares each param's `kind` and, optionally, a `default`. A param is **optional** when it has a `default`, is a `refList` (it defaults to `[]`), or is a `ref` marked `optional`; anything else is required and its absence raises `loom.macro-arg-missing`. The stdlib only exercises bool / ref / ref-list; string and int are grammar-supported for project-local macros.

```ddd
ui WebApp has pages(of: [SalesApi, CatalogApi]), home { }
//                      └─ ref-list ───────┘  └─ ref-list ───────┘
aggregate Order has crud(updateOnly: true) { reference: string }
//                           └─ bool ────────┘
```

## The stdlib

The macros ship in [`src/macros/stdlib/`](../../src/macros/stdlib/), registered at toolchain boot by `loadStdlibMacros()`. Grouped by target:

| Macro | Target | Params | Emits |
|---|---|---|---|
| `crud` | `aggregate` | `updateOnly: bool = false` | `update(...)` + canonical `create(...)` + `destroy {}` |
| `softDelete` | `aggregate` | — | `softDelete()` / `restore()` operations, and `is softDeletable` when missing |
| `softDelete` | `context` | — | `is softDeletable` + `has softDelete` on every child aggregate |
| `dashboard` | `context` | — | one singleton query-time `projection` per aggregate (row count + a sum per numeric/money field, and a per-day series when a date field exists) |
| `handlers` | `context` | `of: Aggregate \| Workflow \| Projection`, `search:` and `filters:` (fields, or `searchFields()` / `filterFields()`; all optional) | the contract records (`command`/`query`/`response`) + a `commandHandler`/`queryHandler` per operation, create, find and get-by-id read, a `can<Op><Agg>` permission query per operation whose gates read no parameter, and an unrouted `List<Aggs>` paged handler per single-table relational aggregate |
| `pagedHandler` | `context` | `of: Criterion \| Retrieval`, `requires?: Policy` | a paged `queryHandler` over the read-only port (`Agg.all(<read>)`), optionally gated |
| `getHandler` | `context` | `of: Criterion \| Aggregate`, `key?: string`, `requires?: Policy` | a single-row `queryHandler` answering a criterion's first match or a unique key's row, 404 on a miss, optionally gated |
| `routes` | `api` | `of: Subdomain` | one `route` per handler `handlers` emits for the subdomain |
| `pagedRoute` | `api` | `of: Criterion \| Retrieval` | the `GET …/projections/<read>` route binding to `pagedHandler`'s handler |
| `getRoute` | `api` | `of: Criterion \| Aggregate`, `key?: string` | the `GET /<aggs>/<read>` route binding to `getHandler`'s handler — the URL a declared find of that name had |
| `pages` | `ui` | `of:` (a list of apis) | List / New / Detail pages per routed aggregate (one `area` each), the start form and instance pages per workflow, the ui's `frame:` |
| `home` | `ui` | (none) | the Home page at `/`, and WorkflowsIndex when a page starts a workflow |
| `sharing` | `aggregate` | `partners?: Aggregate` | the share aggregate, its events and policies (needs a tenancy) |

`scaffoldView` is **gone** — it was removed with the `view` declaration (replaced by `projection`; see [Projections](10-repositories-and-queries.md#projection--the-read-model)).

## Macros vs. capabilities

They share the declaration header and are easy to conflate, but they are different mechanisms:

| | Macro | Capability |
|---|---|---|
| Defined in | TypeScript (`defineMacro`) | `.ddd` (`capability X { … }`) or the built-in prelude |
| Can emit | any AST member | fields, `filter`, `stamp` — a pure mixin |
| Hosts | aggregate / context / ui / api | aggregate / context only |
| Takes args | yes | no |

A capability takes no arguments, so `is timestamped(by: x)` is `loom.macro-arg-unknown`. A macro wins a name it shares with a capability, so a `capability` named like a built-in macro (`capability crud { … }`) would never apply and is `loom.capability-shadowed-by-macro`.

Five capabilities ship built in ([`src/macros/prelude.ts`](../../src/macros/prelude.ts)); a workspace `capability` of the same name shadows the prelude one:

| Capability | Adds |
|---|---|
| `timestamped` | `createdAt` / `updatedAt` (`stamped`) + the `onCreate` / `onUpdate` stamp rules |
| `attributed` | `createdBy` / `updatedBy` (`stamped`) + the principal stamp rules |
| `softDeletable` | `isDeleted` (`internal`) + `deletedAt?` (`protected`) + `filter not this.isDeleted` |
| `tenantOwned` | `tenant` (`internal`) + the principal-claim stamp + the tenant read filter ([Tenancy](../tenancy.md)) |
| `tenantRegistry` | none — marks the flat tenant registry aggregate |
| `optimisticallyConcurrent` | `token rowVersion: int = 1` — the optimistic-concurrency marker |

## `crud`

`has crud` is for a simple record. It is not the usual way to write an aggregate: its `update` changes every plain field, so it goes around any rule an operation keeps.

| The aggregate | Write |
|---|---|
| A simple record: plain fields, nothing to protect (a product, a category) | `has crud` |
| A simple record with one field that only an operation changes | `has crud`, and `protected` on that field |
| It has a lifecycle (`confirm()`, `debit()`) | no `has crud`: its own `create` and operations |

`has crud` on an aggregate inspects the host's field list and emits a generated `update(...)` operation (one parameter per **writable update field**, body patching them), plus a canonical `create(...)` factory and a `destroy {}` terminator. "Writable update field" = a property whose access modifier admits external writes — `protected` / `stamped` / `token` / `internal` are dropped, `immutable` is dropped from `update` but kept by `create` (settable once, at creation), `secret` stays on both. Fields contributed by another capability/macro (e.g. `createdAt` from `timestamped`) are skipped regardless of access.

Pass `updateOnly: true` to suppress `create`/`destroy` — for composing with a macro or capability that owns the create/delete lifecycle.

::: tabs macro
== written
```ddd
aggregate Product is optimisticallyConcurrent, has crud {
  name: string
  price: decimal
  immutable sku: string        // create-only: dropped from update
  protected sold: int = 0      // an operation changes it: dropped from both
}
```
== expanded
```ddd
aggregate Product is optimisticallyConcurrent {
  name: string
  price: decimal
  immutable sku: string
  protected sold: int = 0

  operation update(name: string, price: decimal) {   // sku, sold absent
    patch(name, price)
  }

  create(name: string, price: decimal, sku: string) {  // immutable sku kept
    name := name
    price := price
    sku := sku
  }

  destroy {}
}
```
::: end

> The `name := name` RHS resolves to the *parameter*, not the field — Loom name resolution prefers params over fields when shadowed (the right semantics here). The expanded source above is the literal output of the `unfold` refactor.

The generated `update` operation lowers exactly like a hand-written one: a domain method plus a `POST /{id}/update` route whose request body is the writable-field set.

::: tabs backend
== node
```ts
// <context>/product.ts — operation update lowered to a method
public update(name: string, price: number): void {
  this._name = name;
  this._price = price;
  this._assertInvariants();
}
```
```ts
// <api>/product.schemas.ts — request schema is the writable update fields
const UpdateProductRequest = z.object({
  name: z.string(),
  price: z.number(),
}).openapi("UpdateProductRequest");
// … POST /{id}/update → repo.findById → aggregate.update(body.name, body.price) → repo.save
```
::: end

## `softDelete` / `softDeletable`

Soft delete is split deliberately: the **state + read filter** ship as the built-in `capability softDeletable` (`isDeleted: bool`, `deletedAt: datetime?`, and `filter not this.isDeleted`); the `softDelete` **macro** adds the two **operations**, and applies the capability when the aggregate, its context or its base does not have it. `is softDeletable has softDelete` writes the pair out and generates the same.

::: tabs macro
== written
```ddd
context Sales {
  aggregate Order is optimisticallyConcurrent has softDelete { reference: string }
}
```
== expanded (unfolding `softDelete` only)
```ddd
context Sales {
  aggregate Order is optimisticallyConcurrent, softDeletable {   // the macro wrote the missing capability
    reference: string

    operation softDelete() {
      isDeleted := true
      deletedAt := now()
    }

    operation restore() {
      isDeleted := false
      deletedAt := null
    }
  }
}
```
::: end

`restore()` is for a row the filter hides, so the handler [`handlers`](#handler-and-route-macros) writes for it loads the row past that one filter; the tenant, the write rules and the version are checked as for any write. The same load is yours in a handler or workflow body. No generated page offers `restore`, since none of them shows a deleted row; list the deleted rows with a read of your own (`Order.all(…) ignoring softDeletable`). A frozen backend keeps the plain load, and its `restore` answers 404 for a deleted row.

```ddd
command RestoreOrder { id: Order id }
commandHandler RestoreOrder(cmd: RestoreOrder) {
  let order = Order.get(cmd.id) ignoring softDeletable
  order.restore()
}
```
```ts
// node, <context>/dispatch.ts
const order = await orders.getByIdIgnoringSoftDeletable(cmd.id);
const changedOrder = await restoreOrder(work, order);
await orders.save(changedOrder);
```

The capability's `isDeleted` / `deletedAt` fields and its `not this.isDeleted` read filter are woven in at lowering, so every generated read path — `findById`, `findManyByIds`, the paged `all` — gains the predicate and soft-deleted rows never surface:

::: tabs backend
== node
```ts
// <context>/order.repository.ts — every read carries the capability filter
const orderRows = await conn.select().from(schema.orders)
  .where(not(eq(schema.orders.isDeleted, true)))
  .orderBy(orderBy).limit(pageSize).offset(offset);
```
```ts
// <context>/order.ts — the two operations
public softDelete(): void { this._isDeleted = true; this._deletedAt = new Date(); }
public restore(): void   { this._isDeleted = false; this._deletedAt = null; }
```
```sql
-- migrations/…_initial.sql — the capability fields are real columns
"is_deleted" BOOLEAN NOT NULL,
"deleted_at" TIMESTAMP WITH TIME ZONE NULL,
```
::: end

### `softDelete` on a context

A macro is looked up by its name and the kind of declaration it is written on. `has softDelete` on a context applies `is softDeletable` to the context (fanning the state + filter to every aggregate) and invokes `softDelete` on each child aggregate. Unfolding it one level shows that fan-out as explicit per-aggregate clauses:

::: tabs macro
== written
```ddd
context Billing has softDelete {
  aggregate Invoice is optimisticallyConcurrent { number: string }
}
```
== expanded (one unfold level)
```ddd
context Billing is softDeletable {   // ← fans the capability to every aggregate
  aggregate Invoice is optimisticallyConcurrent, has softDelete { number: string }   // ← ops added per child
}
```
::: end

## `pages(of: [Api])` and `home` — UI

`has pages(of: [SalesApi]), home` builds a ui's pages from the apis it calls: every aggregate an api routes gets its `area` with List, New and Detail, and every workflow the form that starts it and the pages of its instances, where the api routes them. The pages read and write through the api's operations.

```ddd
ui WebApp has pages(of: [SalesApi]), home { }
```
```tsx
// src/pages/orders/list.tsx (excerpt)
const orders = useOrderList({ page: pageNum, pageSize: 10, sort: sortKey, dir: sortDir });
```

An api with explicit routes gives only the workflow pages it lists. A command you route to one record (`route POST "/orders/{id}/add_line" send Orders.AddOrderLine`, with `id: Order id` in the command) gets its form on that record's Detail page; the New page sends the one at the create's route, and the delete's place takes the one at the destroy's ([scaffold-macros.md](../scaffold-macros.md) lists the commands that get no form). An aggregate whose create route only a header or a raw body can feed has no New page, and `loom.pages-no-new-page` warns. `home` reads the pages the ui has, so it stays the same when `pages` is unfolded. `has scaffold(…)` is `loom.removed-scaffold`, and its quick fix writes the new line. A frozen ui renders no api call and refuses both macros (`loom.target-frozen-unsupported`).

The WorkflowsIndex page appears only when the ui has a page that starts a workflow, and Home gets a `Stat` tile per total of each aggregate whose context also carries `dashboard`. An `abstract aggregate` base gets no pages (it owns no table or routes; its concrete subtypes do), and a workflow only an event starts gets no form.

The pages carry their bodies as source, so `unfold` ejects real, editable `.ddd`. The lists of fields in them stay macros of their own ([below](#columns-fields-and-cards--inside-a-page-body)), so an unfolded page keeps following the model. A page you write under the same name replaces the generated one, Home included. See [UI pages](15-ui-pages-structure.md) for the page DSL.

## `columns`, `fields` and `cards` — inside a page body

A page body takes three small macros, written as plain calls. Each writes entries of the element it stands in, at its own place, read from the aggregate, workflow or entity part `of:` names.

```ddd
Table {
  Column { "Task", row => Anchor { row.display, to: Tasks.Detail(row.id) } },
  columns(of: Task, except: [title, notes]),
  rows: rows.items
}
Stack { fields(of: Task, from: data) }
Stack { cards(of: Task, from: data) }
```
```ddd
// columns(…), unfolded
Column { label(Task.done), row => Text { row.done ? "Yes" : "No" } },
Column { label(Task.dueOn), row => DateDisplay { row.dueOn } }

// fields(…), unfolded
KeyValueRow { label(Task.title), Text { data.title }, testid: "tasks-detail-title" },
KeyValueRow { label(Task.notes), Text { data.notes }, testid: "tasks-detail-notes" }

// cards(…), unfolded: a part shows through the other two
Card {
  Stack { Heading { label(Task.steps), level: 4 }, Table { columns(of: Step), rows: data.steps, striped: true, highlight: true } },
  testid: "tasks-detail-steps"
}
```

| Macro | Stands in | Writes |
|---|---|---|
| `columns(of:, except:)` | `Table`, `DataGrid` | a column per single value of the record; an aggregate's value objects, lists and derived values have none. They sort when the table has a `sortKey:`. Over a workflow: a column per state field its instances answer, which do not sort |
| `fields(of:, from:, except:)` | `Stack` | a line per value of the record: single values, the members of a value object, a `string[]`, derived values |
| `cards(of:, from:, except:)` | `Stack` | a card per part the record contains and per other list |

- Every field a Detail page shows belongs to exactly one of `fields` and `cards`. An entity part has no `cards`: its columns and lines show all of it.
- A field the api never sends (`secret`, `internal`) is not shown, and one that becomes so later leaves the page by itself. `except:` never needs it, and naming it there is an error: hiding a field asks you to delete it from the `except:` that names it.
- `of:` names an aggregate, or else an entity part; `columns` takes a workflow that keeps instances too (`columns(of: Checkout, except: [order])`). An instance has no `id`, so its table names the row's key: `key: row => row.order`. Where two contexts declare the name it is `Sales.Order`; a part takes its aggregate's name in front (`Order.Line`).
- `from:` takes any expression that reads the record. Where it may be absent (`data.lead` of `contains lead: Step?`), each line then says "—". An expression whose type is no record (`data.title`) is refused, whether what the macro writes reads it or not.
- `columns` leaves nothing out by itself. What `has pages(…)` does not show in a list it names there: what the label column shows already, the bookkeeping of `timestamped` / `attributed`, and every column past the sixth. A field you delete is an error in the `except:` that names it.

They expand after every `has` macro, since `pages` writes them, and so do [`actions`](#actions--inside-a-page-body), [`stats`](#stats--inside-a-group) and [`menu`](#menu--inside-a-frames-nav). The rules they check are `loom.page-macro-*` ([gates](#validation-gates)). Where a list of fields is a contract (parameters, records, routes), a new field is a change you make on purpose, so no macro stands for one, with one exception you write yourself: [`searchFields` and `filterFields`](#search-and-filters-on-a-list) on a list.

## `actions` — inside a page body

`actions` stands in a `Stack` and writes what a reader may do with one record: a button with its form per operation, and the delete.

```ddd
data: data => Stack {
  Card { Stack { fields(of: Task, from: data) } },
  actions(of: Task, via: [CoreApi], id: id, from: data)
}
```
```ddd
// actions(…), unfolded
Group {
  Modal {
    OperationForm { CoreApi.finishTask(id: id), testid: "tasks-op-finish" },
    title: label(Task.finish),
    trigger: Button { label(Task.finish), emphasis: "primary", testid: "tasks-op-finish", disabled: not can CoreApi.finishTask(id: id) }
  }
},
DestroyForm { CoreApi.destroyTask(id: id), testid: "tasks-destroy" }
```

| Argument | Takes |
|---|---|
| `of:` | the aggregate |
| `via:` | the apis the writes go through, as a list. Each goes through the first that routes it, and one that none routes is not offered |
| `id:` | the record's id, as the page has it when it opens: its parameter. `data.id` comes too late there for the question whether a gated operation is allowed. A component that is given the record writes `id: t.id`, so that its forms open on the record's values; another id is refused there |
| `from:` | the record, which a soft delete reads |
| `except:` | operations and commands by name, and `destroy`. Naming one that is not offered is an error, also one that is `internal` or `private`: a page never offers those |

- A command of your own that one of the apis routes to the record (`route POST "/tasks/{id}/rename" send Ordering.Rename`) is offered too.
- A soft delete is an `Action` that leaves for the list, and it takes the place of the hard delete.
- After a delete the page leaves for the list of the aggregate. A ui without that page is refused (`loom.page-macro-no-list`), unless `except:` names the delete.

## `stats` — inside a `Group`

`stats` stands in a `Group` and writes a `Stat` per figure of a projection's row. `home` writes it for the totals of `has dashboard`.

```ddd
QueryView { of: CoreApi.getTaskTotals(), data: t => Group { stats(of: TaskTotals, from: t) } }
```
```ddd
// stats(…), unfolded
Stat { plural(Task), t.rowCount },
Stat { "Total cost", Money { t.costSum } }
```
```tsx
<Stat label={"Total cost"} value={<MoneyValue value={ getTaskTotals.data.costSum } />} />
```

- `of:` names a projection (`Sales.OrderTotals` where two contexts have the name), and `from:` reads its row.
- A figure is a single value of the row and shows as it does in `columns`: a date, a badge, Yes or No, a link. A value that may be absent or is masked shows "—" then.
- A figure that the projection selects as a `sum` or a `count`, or that is named `…Sum`, is headed "Total cost", any other by its own name, and `rowCount` by the plural of the aggregate it counts.
- Lists and value objects other than `Money` have none, and neither has a field the api never sends.
- `except:` leaves figures out by name; naming one it does not show is an error.

## `menu` — inside a frame's `Nav`

`menu()` stands in a `Nav` and links the pages of the ui around it, the ones you write included. `has pages(…)` writes it in the ui's `frame:`, so a page added after an unfold gets its link by itself.

```ddd
frame: Frame { nav: Nav { menu(), testid: "nav-sidebar" } }
```
```ddd
// menu(), unfolded
NavSection { "Ordering", NavLink { Tasks.List(), label: plural(Task), testid: "nav-tasks" } },
NavSection { "Pages", NavLink { About(), testid: "nav-about" } }
```
```tsx
// src/App.tsx
<NavSection label={<>Ordering</>}><NavLink to="/tasks" data-testid="nav-tasks">{ "Tasks" }</NavLink></NavSection>
<NavSection label={<>Pages</>}><NavLink to="/about" data-testid="nav-about">{ "About us" }</NavLink></NavSection>
```

- A section per context holds its aggregates' lists and its workflows; every other page stands under "Pages".
- It does not link the landing page, a page that takes parameters, or the New and Detail pages of an aggregate, which its list leads to. A page whose name something else in the ui has gets no link either, and `loom.page-unlinked` names it.
- `except:` leaves pages out, by the name a link gives them: `menu(except: [About, Reports.Weekly])`. That is for a page you link by hand beside it. Naming a page that `menu()` does not link anyway is an error.
- A link to a page that declares `requires` shows only to a reader who passes it, as every `NavLink` does.

## Handler and route macros

The same "one macro emits, its pair binds to it" split covers the handler and route layers, so a route can never target a handler the macro didn't emit.

`handlers` (target `context`) emits the API contract records first, then the handlers that realise it:

::: tabs macro
== written
```ddd
context Catalog has handlers {
  aggregate Product is optimisticallyConcurrent {
    name: string
    price: money
    operation rename(newName: string) { name := newName }
  }
}
```
== expanded
```ddd
response ProductResponse {
  name: string,
  price: money,
  version: int
}

query GetProductById {
  id: Product id
}

command RenameProduct {
  id: Product id,
  newName: string
}

queryHandler GetProductById(query: GetProductById): ProductResponse {
  let product = Product.get(query.id)
  return product
}

commandHandler RenameProduct(cmd: RenameProduct) {
  let product = Product.get(cmd.id)
  product.rename(cmd.newName)
}
```
::: end

`has handlers` is for every declaration of the context, and `has handlers(of: …)` for one aggregate, workflow (its instance reads) or projection. An aggregate's history, event-stream and permission reads belong to the aggregate. Unfolding `has handlers` writes one such call each, and unfolding a call writes that one's records and handlers, so you can write out the handlers of `Order` and leave the rest to the macro:

```ddd
// has handlers, unfolded once
context Ordering has handlers(of: Order), handlers(of: Memo), handlers(of: Ship), handlers(of: OrderTotals) { … }
```

A header that names its declarations gives a new one nothing until it names it too. A hosted context is told which aggregate is left out (`loom.hosted-context-without-records`), and `has routes(of: …)` which aggregate, workflow or projection it routes for nothing (`loom.route-send-record`). `handlers` beside `handlers(of: …)`, the same declaration twice, one of another context, and one with nothing to write are refused (`loom.scaffold-handlers-of`).

#### Search and filters on a list

`search:` and `filters:` put a search and filters on the list handler. Each takes the names of fields, or the macro that lists them: `searchFields()` the text fields, `filterFields()` the enum, bool, date, number, money and reference fields. Without the arguments a list has neither.

```ddd
// every list of the context
context Tasks has handlers(search: searchFields(), filters: filterFields()) { … }

// unfold `handlers`: one call per declaration, and the lists still follow the model
context Tasks has
  handlers(of: Task, search: searchFields(of: Task), filters: filterFields(of: Task, except: [assignee])),
  handlers(of: Person, search: searchFields(of: Person), filters: filterFields(of: Person)) { … }

// unfold a list: it is fixed
handlers(of: Task, search: searchFields(of: Task), filters: [status, due])
```

The list page `pages` writes follows the record of the list, whoever wrote it: each of its optional fields gets a control of a [`FilterBar`](16-ui-walker-primitives.md#filterbar--the-filters-of-a-list), and the page's [address holds](15-ui-pages-structure.md#state-in-the-address) what they say, beside the order and the page number that every generated list keeps there.

```ddd
page List {
  route: "/tasks"
  state persist: url {
    q: string?  status: Tasks.Status[]?  dueFrom: datetime?  dueBefore: datetime?
    sortKey: string = ""  sortDir: string = ""  pageNum: int = 1
  }
  body: Stack {
    FilterBar { page: pageNum,
      Field { "Search", bind: q },
      SelectField { label(Task.status), bind: status, multiple: true },
      DateRangeField { label(Task.due), from: dueFrom, before: dueBefore } },
    QueryView { of: CoreApi.listTasks(q: q, status: status, dueFrom: dueFrom, dueBefore: dueBefore, page: pageNum, pageSize: 10, sortKey: sortKey, sortDir: sortDir), … }
  }
}
```

```tsx
const listTasks = useListTasks(q, status, dueFrom, dueBefore, pageNum, 10, sortKey, sortDir);
```

A field without a control stays out of the page's call: a value object, a list of texts, a `datetime` that is no end of a `…From` / `…Before` pair, and a field that says something about a masked, classified or unserved field of the aggregate. A field named like a parameter the app reads from the address itself (`lang`) filters, and its state stays with the page.

Unfolding that call writes ordinary source:

```ddd
query ListTasks { q: string?, status: Status[]?, dueFrom: datetime?, dueBefore: datetime? }

criterion ListTasksFilter(q: string?, status: Status[]?, dueFrom: datetime?, dueBefore: datetime?) of Task =
  matches(q, this.title) and (status == null or status.contains(this.status))
  and (dueFrom == null or this.due >= dueFrom) and (dueBefore == null or this.due < dueBefore)

queryHandler ListTasks(query: ListTasks): Task paged {
  let result = Task.all(ListTasksFilter(query.q, query.status, query.dueFrom, query.dueBefore))
  return result
}
```

```http
GET /api/tasks?q=door&status=Open&status=Done&dueFrom=2027-01-01T00:00:00Z&sort=title&dir=asc&page=2
```

| Field | Parameters |
|---|---|
| `search:` a `string` | `q`, one for all of them ([word search](10-repositories-and-queries.md#word-search--matches)) |
| `filters:` an enum | `status`, once per value; any of them matches |
| a `bool`, an `X id` | `done`, `assignee` |
| a `datetime` | `dueFrom` (included) and `dueBefore` (not included) |
| a `date`, a number, `money` | `costFrom` and `costTo`, both included |

Parameters that are left out filter nothing, and those that are given all hold. A value of another type answers 422. A row whose field is empty is in no range and has no value to match.

The filters are joined with the rows the caller may see (tenancy, row rules, soft delete) in the rows, in the total count and on every page. A condition on a field tells the caller about its value. So a field that some readers of the list are not shown is refused in a written list, and is never in a macro's: one with a `mask unless`, a `sensitive` one, an `internal` or a `secret` one (`loom.scaffold-list-field`). The macros also pass over a `token` and the time of a soft delete.

A type is found by its name in the whole project, as elsewhere: in the aggregate's own context first, or in the context it is written with. Where the name does not say what the type is, `filterFields()` refuses the field and does not pass over it (`loom.scaffold-list-field`).

`except:` leaves fields out of a macro's list; a name it would not hold is an error. Unfolding a macro that stands for no field takes the argument away. In `handlers(of: Task, …)` the macro says `of: Task` too, and in a `handlers` for the whole context it says no `of:`. A written list needs `of:`, and is for an aggregate that is not abstract (`loom.scaffold-list-of`): the list of an abstract base answers every row. These two arguments are the only ones that take a macro.

A macro's list follows the model: a new field adds a parameter, and a field that goes takes its parameter away, which `ddd diff` reports as breaking.

The list of an aggregate kept as documents or as an event stream is not paged, and is searched and filtered in the app. Indexes are yours to add; `loom.index-suggestion` names them. Node only: a frozen backend refuses the conditions (`loom.target-frozen-unsupported`).
<!-- gate: `test/fixtures/corpus/list-filters.ddd`, `test/macro/list-filters.test.ts` -->

Every handler takes one record. A record that addresses one existing aggregate (an operation, `destroy`, the get-by-id read, a permission query) carries its `id`, which the route's `{id}` binds; a create record carries the create inputs. The record has the name of its handler, starting with a capital: `CanCloseTicket` for `canCloseTicket`.

An operation whose result is an expected failure (`T or E`, a union with an `error` variant) gets a handler that answers that result: the handler declares it and answers each variant from its own arm (`return` the success, `fail` the error), so the error answers its mapped status and rolls the command back (see [Expected failures](13-workflows.md#expected-failures)). An operation whose result is any other `or` union (`int or string`) is answered bare, on the tagged `type` wire; a handler answering a union with more than one non-`error` variant is refused on the frozen backends (`loom.target-frozen-unsupported`, `result:multiSuccess@handler`).

::: tabs macro
== written
```ddd
context Sales has handlers {
  error Unsettled { code: string }
  aggregate Order is optimisticallyConcurrent, has crud {
    code: string
    paid: int
    operation close(): Order or Unsettled {
      if paid == 0 { fail Unsettled { code: code } }
      code := "closed"
      return this
    }
  }
}
```
== expanded
```ddd
commandHandler CloseOrder(cmd: CloseOrder): Order or Unsettled {
  let order = Order.get(cmd.id)
  let r = order.close()
  match r {
    Order v => { return v }
    Unsettled v => { fail v }
  }
}
```
== generated (node)
```ts
// <context>/dispatch.ts — dispatchCloseOrder, which POST /orders/{id}/close calls
switch (r.type) {
  case "Order": {
    const v = r;
    return wireArm("Order", orderWire(await orders.getById(Ids.OrderId(String(v.id)))));
  }
  case "Unsettled": {
    const v = r;
    refused = { ...v, type: "Unsettled" };
    throw rollback;                       // 409 problem+json, nothing written
  }
}
```
::: end

An operation with a `when` guard whose gates read no parameter gets a **permission query**: a `queryHandler can<Op><Agg>` that answers whether the operation would run now, through [`can`](05-expressions.md#can--the-permission-query), as the built-in record `CanResult { allowed: bool }`. The record is one declaration however many contexts answer it, and its name is reserved. `routes` sends its record `Can<Op><Agg> { id }` at `GET /<aggs>/{id}/can_<op>`, the slot a UI asks before it enables the operation's button. An operation whose gate reads a parameter has no permission query, since there is nothing to ask before its arguments exist: its button stays enabled and its submit answers 403 or 409 itself. So does one whose gate looks up other rows with `exists`, because the query answers from the row alone.

::: tabs macro
== written
```ddd
context Support has handlers {
  aggregate Ticket is optimisticallyConcurrent {
    owner: string
    protected closed: bool = false
    operation close() when not closed { closed := true }
    operation reassign(to: string) requires to != owner when not closed { owner := to }
  }
}
```
== expanded
```ddd
query CanCloseTicket { id: Ticket id }

queryHandler canCloseTicket(query: CanCloseTicket): CanResult {
  let ticket = Ticket.get(query.id)
  return CanResult { allowed: can ticket.close() }
}
// on the api, from routes:
route GET "/tickets/{id}/can_close" send Support.CanCloseTicket
// `reassign` reads `to` in a gate: no permission query
```
== generated (node)
```ts
// http/deskApi-routes.ts — GET /tickets/{id}/can_close
const tickets = new TicketRepository(work);
const ticket = await tickets.getById(id);
return c.json(({ allowed: ((!ticket.closed)) }) as unknown, 200);
```
::: end

`pagedHandler(of: <Criterion | Retrieval>)` (target `context`) is the ergonomic paged read — one `queryHandler` over the read-only port, and the way a named read reaches the wire (a `criterion` / `retrieval` has no route of its own). The macro reads its argument's kind:

::: tabs macro
== written
```ddd
context Catalog has pagedHandler(of: Named) {
  aggregate Product is optimisticallyConcurrent { name: string  price: money }
  criterion Named(needle: string) of Product = this.name == needle
}
```
== expanded
```ddd
query ListProductByNamed { needle: string }
queryHandler ListProductByNamed(query: ListProductByNamed): Product paged {
  let r = Product.all(Named(query.needle))
  return r
}
```
::: end

Over a `retrieval`, the retrieval's `where` filters the page and its `sort:` is the page's default order. `requires: <Policy>` names a parameterless function-form `policy` and becomes the handler's first statement (a handler has no header gate), the same rule as `crud(requires:)`. Under `denyByDefault` the route needs a `requires` unless a `policy { read X requires … }` line gates the aggregate it pages, like any other handler (`loom.default-deny-ungated`):

::: tabs macro
== written
```ddd
context Catalog has pagedHandler(of: Cheapest, requires: Staff) {
  aggregate Product is optimisticallyConcurrent { name: string  price: money }
  policy Staff(): bool = currentUser.role == staff
  criterion Named(needle: string) of Product = this.name == needle
  retrieval Cheapest(needle: string) of Product { where Named(needle)  sort: [price asc] }
}
api CatalogApi has routes(of: Sales), pagedRoute(of: Cheapest) { }
```
== expanded
```ddd
query ListProductByCheapest { needle: string }
queryHandler ListProductByCheapest(query: ListProductByCheapest): Product paged requires Staff() {
  let r = Product.all(Cheapest(query.needle))
  return r
}
// on CatalogApi:
route GET "/products/projections/cheapest" send Catalog.ListProductByCheapest
```
== node
```ts
// http/catalogApi-routes.ts — the record's fields ride the query string beside the paging
// controls; the route's `sort` defaults to "", i.e. the declared order
request: { query: z.object({ needle: z.string(), page: …, pageSize: …, sort: z.string().default(""), dir: z.string().default("asc") }) },
…
const queryParams = c.req.valid("query");
const query = { needle: queryParams.needle };
if (!(currentUser.role === "staff")) throw new ForbiddenError("Forbidden: Staff()");
const products = new ProductRepository(work);
const result = await products.pageCheapest(query.needle, queryParams.page, queryParams.pageSize, queryParams.sort, queryParams.dir);

// <context>/product.repository.ts — a whitelisted `sort` wins, else the declared terms + `id`
const orderBy = Object.hasOwn(sortColumns, sort)
  ? [dir === "desc" ? desc(sortColumns[sort]!) : asc(sortColumns[sort]!)]
  : [asc(schema.products.price), asc(schema.products.id)];
```
::: end

`routes(of: <Subdomain>)` and `pagedRoute(of: <Criterion | Retrieval>)` are the matching **`api`-target** macros — they emit the `route`s (POST for writes, GET for reads; `/projections/<read>` for the paged one) that bind to those handlers. Both `send` each handler's record (`route POST "/products/{id}/rename" send Catalog.RenameProduct`, `route GET "/products/projections/cheapest" send Catalog.ListProductByCheapest`):

```ddd
subdomain Sales {
  context Catalog has handlers {      // emits the handlers …
    aggregate Product is optimisticallyConcurrent { name: string }
  }
}
api SalesApi has routes(of: Sales)   // … and this emits the routes onto them
```

The routes spell the derived surface's contract: the path parameter is `{id}` (`GET /products/{id}`, `POST /products/{id}/rename`, `GET /products/{id}/can_<op>`) and the get-by-id read is `GetProductById`, so its operationId is `getProductById`, the same as under `api SalesApi has routes(of: Sales)`. Each handler declares that `id` parameter, which shadows the implicit entity id inside its body.

Both macros serve exactly the same aggregates (one shared predicate) and both expand after every aggregate-level header, so members spliced by `has crud` (`create` / `update` / canonical `destroy`) get handlers and routes. Every concrete aggregate is served.

`dashboard` (target `context`) emits one singleton query-time `projection` per aggregate — `<Agg>Totals` (a row count plus a sum per numeric/money field, aggregated in SQL) and, when the aggregate carries a date field, a per-day `<Agg>Series`. Aggregates it cannot aggregate over a real table (abstract bases, `persistedAs: eventLog` streams, `shape: document` blobs) are skipped. The ui-side `scaffold` derives the same projection names from [`_dashboard-shared.ts`](../../src/macros/stdlib/scaffold/_dashboard-shared.ts), so a Home `Stat` tile can only bind a projection this macro emitted:

::: tabs backend
== node
```ts
// http/query-projections.ts — the emitted singleton projection's wire row
const ProductTotalsRow = z.object({
  rowCount: z.number().int(),
  priceSum: z.string(),
}).openapi("ProductTotalsRow");
const ProductTotalsResponse = ProductTotalsRow.openapi("ProductTotalsResponse");
```
::: end

## Audit columns — `timestamped` and `attributed`

> **Not macros.** The audit columns ship as built-in capabilities — apply them with `is`, not a `has` item.

`timestamped` adds `createdAt` / `updatedAt`, `attributed` adds `createdBy: User id` / `updatedBy: User id` (all `stamped`), each with its `onCreate` / `onUpdate` stamping rules (`createdAt := now()`, `createdBy := currentUser`, etc.). See [Capabilities](11-capabilities-filters-stamps.md).

## Validation gates

Every macro diagnostic is raised by the expander in phase ②, so it points at your header item, not at synthesised source:

| Code | Fires when |
|---|---|
| `loom.unknown-macro` | the name is neither a registered macro nor a capability (the message lists the available macros); a second form covers a macro that `invokeMacro`s an unknown child |
| `loom.macro-target-mismatch` | `has handlers` on an aggregate — the macro's `target` ≠ the host kind |
| `loom.macro-arg-unknown` | an arg name the macro doesn't declare (the message lists the declared params) |
| `loom.macro-arg-duplicate` | the same arg name twice in one call |
| `loom.macro-arg-missing` | a required param omitted (no `default`, not a `refList`, not an `optional` ref) |
| `loom.macro-arg-kind-mismatch` | `crud(updateOnly: "yes")` — value shape ≠ declared `kind` |
| `loom.macro-arg-unresolved-ref` | a ref / ref-list element naming a declaration that doesn't exist |
| `loom.macro-threw` | the `expand` function threw (two forms: direct, and invoked-from-parent) |
| `loom.macro-non-ast-result` | `expand` returned something that isn't an AST member or capability node |
| `loom.macro-escapes-host` | an emitted node targets a destination outside the host's subtree — a macro may only modify its host or its descendants |
| `loom.capability-host-invalid` | a capability name in an `is` item on a `ui` or `api` host |
| `loom.hosted-context-without-records` | error — a deployable hosts the context, and an aggregate or part of it has no `response` record; write `has handlers`, or `has handlers(of: X)` beside the ones the header names, or the records |
| `loom.scaffold-name-taken` | error — an authored declaration (a `command` / `query` / `payload` record or a handler) holds a name `handlers` would generate (`ShipOrder`, `OrderResponse`, `ListOrders`, `canShipOrder`, …); the message names both declarations. The scaffold emits nothing under that name and `routes` emits no route to it, so rename the authored declaration |
| `loom.scaffold-list-of` | error — `search: […]` or `filters: […]` without `of:`, for a declaration that is not an aggregate or is abstract, or a `searchFields` / `filterFields` whose `of:` is not the one of its `handlers` |
| `loom.scaffold-list-field` | error — a field named in `search:`, `filters:` or their `except:` does not exist, is not shown to every reader of the list, or has a type the argument does not take |
| `loom.scaffold-handlers-of` | error — `handlers(of: X)` stands beside `handlers` or another one for `X`, names a declaration of another context, or has nothing to write |
| `loom.page-macro-place` | `columns`, `fields`, `cards` or `actions` stands anywhere but directly among the entries of its element |
| `loom.page-macro-argument` | one of them has an argument it does not take, lacks one it needs, a `from:` that is no record, an `except:` that is no list of names, or a `via:` that is no list of apis |
| `loom.page-macro-of-unknown` | its `of:` names no aggregate or entity part, or `cards` or `actions` is given a part (`loom.ambiguous-name` when several declarations have the name) |
| `loom.page-macro-except` | its `except:` names a field or an action that does not exist, or one it would not write anyway |
| `loom.page-macro-no-list` | `actions` offers a delete, and the ui has no page that lists the aggregate |
| `loom.page-macro-name-taken` | a function, component or action of a ui is called `columns`, `fields`, `cards` or `actions` |
| `loom.scaffold-unexpanded` | an unresolved scaffold primitive survives into IR validation |

```ddd
aggregate A has pages { name: string }
// error: Macro 'pages' targets 'ui' but was invoked on a 'aggregate'.  [loom.macro-target-mismatch]

aggregate A has crud(foo: true) { name: string }
// error: Unknown argument 'foo' for macro 'crud'.  Declared parameters: updateOnly.
//                                                          [loom.macro-arg-unknown]

ui W has pages(of: [NopeApi]) { }
// error: Argument 'of' to macro 'pages' references unknown Api 'NopeApi'.
//                                                          [loom.macro-arg-unresolved-ref]
```

### Errors inside synthesised code

Code a macro synthesises is checked like code you wrote. A check that fails inside it has no source text of its own to point at, so it is reported on the macro's name in the header item that produced it, keeps its own code, and names the macro (`loom.macro-synthesised` is the attribution's wording, not a separate diagnostic):

```ddd
aggregate Lease is optimisticallyConcurrent, has crud, withLateFees(ratePct: 7) {   // withLateFees assigns a string to a money field
  monthlyRent: money
}
// 4:37 error: Cannot assign 'string' to 'money' (in code synthesised by 'withLateFees')
//                                                          [loom.assign-type-mismatch]
```

### `ignoring` placement

`ignoring <Capability>` bypasses a capability read filter (the `softDeletable` case above). It rides `PostfixExpr`, which is admissible anywhere an expression is — so it parses cleanly in positions where nothing reads it back and the filter silently stays applied. `loom.ignoring-clause-placement` refuses those: the clause has exactly three homes — a query-time projection's `where` slot (**before** `join` / `group by` / `select`), and an inline read bound by a `let` (`get(id)` in a body included).

```ddd
projection Counts { status: string  n: int
  from Order as o
  group by o.status ignoring softDeletable        // ← DROPPED
  select status = o.status, n = count() }
// error: 'ignoring softDeletable' sits in a position that DROPS it.  [loom.ignoring-clause-placement]
```

## Authoring a macro (`defineMacro`)

A macro is a TypeScript module that default-exports a `defineMacro({ … })` call. It declares a `name`, a `target` host kind, optional typed `params`, and an `expand({ target, args, invokeMacro })` function returning the AST fragments to splice in. The host AST node is `target`; inspect it (its field list, members) and return members built **only** from the factories in [`src/macros/api/`](../../src/macros/api/) — those tag each node with origin metadata so validator diagnostics on synthesised members resolve back to the user's header item.

```ts
// the shape every stdlib + project-local macro follows
export default defineMacro({
  name: "crud",
  target: "aggregate",                       // "aggregate" | "context" | "ui" | "api"
  apiVersion: 1,
  params: { updateOnly: { kind: "bool", default: false } },
  expand({ target, args }) {
    const fields = writableUpdateFields(target).filter((f) => f.type != null);
    const params = fields.map((f) => param(f.name, cloneType(f.type)));
    const body = fields.map((f) => assignStmt(f.name, nameRef(f.name)));
    return [operation("update", params, body), /* … */];
  },
});
```

The API exposes typed AST factories (`operation`, `param`, `primType`, `boolLit`, `assignStmt`, `nameRef`, `commandHandler`, `route`, `singletonProjection`, `page`, `area`, …) and host-inspection helpers (`writableUpdateFields`, `writableCreateFields`, `aggregatesIn`, `workflowsIn`, `apiReadFields`). A context-, ui-, or api-level macro fans work outward with `invokeMacro(childName, { target })` — the composition pattern `scaffold` and a context `softDelete` use. Inside-out invocation (an aggregate macro reaching up to a context) is refused by the expander's splice-time descendant check (`loom.macro-escapes-host`). The full factory catalogue is [`../macro-api.md`](../macro-api.md).

> **Honest gap — project-local discovery.** The `defineMacro` surface and the registry are built for project-local `.loom/macros/*.ts` modules (the registry doc-comment describes the intended `.ts → .js → load` path), but `bootMacros` only loads the **stdlib** — there is no wired filesystem-discovery loader for `.loom/macros/` in the CLI/LSP boot path today. A new macro must be registered in code (`registerMacro` / the stdlib barrel). Treat custom-macro authoring as the stdlib-extension path, not a drop-in plugin directory, until discovery lands.

## `unfold` — eject the expanded source

`unfold` rewrites a `has X(...)` item into its expanded `.ddd` in place, proving macros are demonstrably sugar. It is reachable as the LSP code action (VS Code "Unfold macro 'X'") and as the transport-neutral toolkit call `unfoldMacro(source, macro, on)` ([`src/api/refactor.ts`](../../src/api/refactor.ts), exposed as the `loom_unfold_macro` agent tool) — it **returns** edits, it does not apply them. There is no dedicated `ddd unfold` CLI subcommand.

It is **one level only**: a composer's `invokeMacro(child, { target })` calls are *not* executed — each becomes a `has <child>(...)` item on its target (the explicit fan-out you saw under `scaffold` and a context `softDelete`), and you drill further by unfolding those children. The macro's directly-returned nodes are printed through the structural printer ([`src/language/print/`](../../src/language/print/)) and inserted before the host's closing `}`, and the host's header is rewritten atomically (the unfolded call removed, any new `has child` or `is capability` items spliced in, the whole header stripped if it ends up empty). The printer's round-trip guarantee means unfolded output re-parses to a working program.

A macro inside a page body unfolds where it stands: the entries it writes take the place of the call. `unfoldMacro(source, "columns", "Orders.List")` does it for each `columns(…)` of that page.

A `ui`-target macro also offers **per-page** unfolds — "Unfold page 'Orders / Detail'" ejects one scaffolded page as source and leaves its siblings generated, relying on the same override-by-name merge an explicit `page <Name>` uses. That variant is insert-only: the header is not rewritten.

```ddd
// before — cursor on `crud`, run "Unfold macro 'crud'"
aggregate Product is optimisticallyConcurrent, has crud { name: string  price: decimal }
```
↓
```ddd
// after — the header is gone, the operations are now plain source
aggregate Product is optimisticallyConcurrent {
  name: string
  price: decimal

  operation update(name: string, price: decimal) {
    patch(name, price)
  }

  create(name: string, price: decimal) {
    name := name
    price := price
  }

  destroy {}
}
```

> **It changes no meaning.** The unfolded source parses, validates and generates the same tree; only the order inside a file can differ, because unfold writes at the end of the body. `routes(of: …)` and the scaffolded pages reach a handler by its name, whoever wrote it. Unfold runs the macro on the project as it was when the macro first ran, so nothing written later changes the result. `attributed` writes the `user { id }` type for `createdBy`. `test/macro/unfold-same-meaning-*.test.ts` holds this for every macro.
>
> **Limits.** `routes(of: S)` offers no unfold: it also says that the api covers the subdomain `S`, and no list of routes says that. The other `api` macros (`getRoute`, `pagedRoute`, `disclosuresRoute`) unfold into their route. `multitenancy(<Registry>)` offers no unfold: its registry is one `is tenantOwned` cannot name. A capability Loom knows by name does not unfold either ([Capabilities](../capabilities.md#relationship-to-macros)).

## Cross-references

- [Capabilities](11-capabilities-filters-stamps.md) — the `filter` / `stamp` / `is` surface the built-in `timestamped` / `softDeletable` capabilities and the `softDelete` macro build on.
- [UI pages](15-ui-pages-structure.md) — the page DSL the scaffold macros emit.
- [Repositories & queries](10-repositories-and-queries.md) — the `projection` read model `dashboard` emits, the `criterion` the paged scaffolds take, and the `ignoring` bypass.
- [`../scaffold-macros.md`](../scaffold-macros.md) — the authoritative stdlib reference.
- [`../macro-api.md`](../macro-api.md) — the `defineMacro` authoring surface and full factory catalogue.
- [`../technical.md`](../technical.md) — phase ② macro expansion relative to scope/link and lowering.
