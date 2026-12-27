# Upgrading a model to version 1

For a model written before `version 1`. Each entry shows the old form and what to write instead.
A removed form is not accepted with a warning: it is refused, most with a `loom.removed-*` code that
names the replacement, so `ddd parse` on your model lists what to change. After `version 1` there is
no deprecation period and no `ddd upgrade` command; see the
[release notes](release-notes-v1.md#what-version-1-promises).

Upgrade in this order:

1. Add the version line.
2. Run `node bin/cli.js parse main.ddd`, fix each error from this page, repeat.
3. Run `node bin/cli.js generate system main.ddd -o <out>` and build the result.
4. If you have a database to keep, record the changes with `ddd migrate add`
   ([migrations](migrations.md)).

## The version line

Every root file (a file no other file imports) starts with it, before any `import`. An imported file
must not carry it.

```text
version 1

import "catalog.ddd"
system Shop { … }
```

A toolchain older than the 1.0 release compiles `version 0`. A wrong number is the only diagnostic
(`loom.version-mismatch`).

## Declaration headers and names

| Before | After | Code |
| --- | --- | --- |
| `aggregate Note with crudish` | `aggregate Note has crud` | `loom.removed-with-header` |
| `aggregate Order implements tenantOwned` | `aggregate Order is tenantOwned` | `loom.removed-implements` |
| `valueobject Address { … }` | `valueObject Address { … }` | `loom.removed-valueobject` |
| `is versioned` | `is optimisticallyConcurrent` | `loom.removed-versioned` |
| `is auditable` | `is timestamped, attributed` (or only the one the row needs) | `loom.removed-auditable` |
| `operation ship() audited { … }` | `aggregate Order is changeAudited { operation ship() { … } }` | `loom.removed-audited` |
| `workflow Settle eventSourced { … }` | `workflow Settle persistedAs: eventLog { … }` | `loom.removed-event-sourced` |

A header names capabilities after `is` and macros after `has`. The renamed macros:

| Before | After |
| --- | --- |
| `crudish` | `crud` |
| `scaffoldHandlers`, `scaffoldGet`, `scaffoldPaged` | `handlers`, `getHandler`, `pagedHandler` |
| `scaffoldApi`, `scaffoldGetApi`, `scaffoldPagedApi` | `routes`, `getRoute`, `pagedRoute` |
| `scaffoldDashboard` | `dashboard` |
| `scaffoldDisclosures`, `scaffoldDisclosuresApi` | `disclosuresHandler`, `disclosuresRoute` |
| `shareable` | `sharing` |
| `softDeleteByDefault` | `softDelete` |

## Apis, handlers and reads

An api is its `route` lines. Nothing is served that no line names, and a context's handlers come
from `has handlers` or are written by hand.

```text
// before
context Orders { aggregate Order { … } }
api SalesApi from Sales

// after
context Orders has handlers { aggregate Order has crud { … } }
api SalesApi has routes(of: Sales)
```

A deployable names what it serves (`serves: SalesApi`, or `serves: none`) and its bindings
(`dataSources: [...]`).

A route names the command or query record it carries:

```text
// before
route POST "/orders/{id}/ship" -> Orders.ShipOrder

// after
route POST "/orders/{id}/ship" send Orders.ShipOrder
```

There is no `repository` declaration and no list-returning `find`. An aggregate is read through its
own name, and a list read is a `criterion` with a `retrieval`, always paged.

```text
// before
repository Orders for Order { find byCustomer(c: Customer id): Order[] }

// after
criterion OfCustomer(c: Customer id) of Order = customerId == c
retrieval OrdersOfCustomer(c: Customer id) of Order { where OfCustomer(c)  sort: [placedAt desc] }
// single reads: Order.get(id), Order.getBy(code: c), Order.findBy(code: c)
```

| Before | After | Code |
| --- | --- | --- |
| `retrieval R of T { where: expr }` | `retrieval R of T { where expr }` | `loom.removed-retrieval-where-colon` |
| `payload Result = Ok \| Failed` | `payload Result = Ok or Failed` | `loom.removed-union-bar` |
| `return NotFound { … }` for an error | `fail NotFound { … }` | `loom.return-error` |

## Pages

A ui names the apis it calls; a page calls operations through them.

```text
// before
ui Web has scaffold(subdomains: [Sales]) { }
ui Web { api Sales: SalesApi  menu { … } }

// after
ui Web has pages(of: [SalesApi]), home { }
```

| Before | After | Code |
| --- | --- | --- |
| `scaffold(…)`, `scaffoldSubdomain/Context/Aggregate/Workflow(…)` | `has pages(of: [Api]), home` | `loom.removed-scaffold` |
| `layout Shell { … }`, a page's `layout: Shell` | the ui's `frame: Frame { banner: …, nav: …, footer: … }`, or `frame: none` | `loom.removed-layout` |
| `menu { … }` | `frame: Frame { nav: Nav { NavLink { Orders(), label: "Orders" } } }` | `loom.removed-menu` |
| `api Sales: SalesApi` in a ui | name `SalesApi` where the page calls; bind it on the deployable (`ui: Web { SalesApi: api }`) | `loom.removed-ui-api-param` |
| `channel events: Orders` in a ui | `on Orders.OrderPlaced(e) { … }` | `loom.removed-ui-channel` |

A built-in page element is written with braces only; the spelling with parentheses is refused:

```text
// before
Button("Save", disabled: busy)

// after
Button { "Save", disabled: busy }
```

## Values and parts

A value object is immutable. Replace it; the invariant runs on the new value.

```text
// before
addr.street := s
addr.tags += t

// after
addr := Addr { street: s, tags: addr.tags }
addr := Addr { street: addr.street, tags: addr.tags + t }
addr := addr with { street: s }
```

`list + item` adds exactly one item; to remove, use `.where(x => x != t)`. Writing a contained
part's own field (`bill.city := t`) is refused in `version 1`; replace the part
(`bill := Bill { city: t }`, which gives it a new id).

## Tenancy and identity

```text
// before
tenancy by user.tenantId of Org

// after
subdomain Sales { tenancy using Org  … }        // in the subdomain that declares Org
deployable api { …  tenant: user.tenantId }     // on each backend that serves tenant data
```

| Before | After | Code |
| --- | --- | --- |
| `organizationContext.org` | `currentTenant` | `loom.removed-organization-context` |
| `as tenant o { … }` | `with currentTenant = o.tenantId { … }` (`o.id` for a registry row) | `loom.removed-as-tenant` |
| `aggregate Plan crossTenant` | drop the word; shared data sits outside a `has multitenancy` context | `loom.removed-cross-tenant` |
| `allow crossTenant … on X` | a share record, or a registry rung on the registry | `loom.removed-cross-tenant` |
| `"admin"` as a role, `"orders.read"` as a permission | the bare catalogue name (`admin`, declared in `roles { }` or `permissions { }`) | `loom.removed-string-role`, `loom.removed-string-permission` |

The registry is flat: there is no `parent` and no organisation tree.

## Storage, resources and migrations

| Before | After | Code |
| --- | --- | --- |
| `aggregate Order shape: document` | on the resource: `shape: { Order: document }` | `loom.removed-aggregate-layout-header` |
| `aggregate Card inheritanceUsing: sharedTable` | on the resource: `inheritanceUsing: { Card: sharedTable }` | `loom.removed-aggregate-layout-header` |
| `shape: document` on a resource | `shape: { Order: document }` | `loom.removed-binding-shape-scalar` |
| `kind: snapshot`, `kind: replica` | `kind: state` or `kind: eventLog` | `loom.removed-resource-kind` |
| `every: 100`, `retain: 3`, `ttl: 60` | drop the knob; `ttl: 60s` | `loom.removed-resource-knob` |
| `in:` or `overlap:` on a `timerSource` | remove it (`cron:`, read in UTC, or `every:`) | `loom.removed-timer-clause` |
| `Order.status = "new"` in a migration | `Order.status := "new"` | `loom.removed-backfill-equals` |

`node scripts/codemod-binding-layout.mjs <files…>` moves the header clauses onto their bindings.

## Hand-written code

| Before | After | Code |
| --- | --- | --- |
| `commandHandler Pay(…): T requires … extern;` | `commandHandler Pay(…): T extern requires …;` | `loom.removed-extern-last` |

## Behaviour that changes under an unchanged model

- A broken aggregate `invariant` in an operation answers 500 (it is a bug in the model or code);
  `precondition` and request validation stay 422.
- In a system with a tenant registry, `with currentTenant = x { … }` answers 403 when `x` names no
  registry row. In a deployable that does not host the registry the block is refused.
- A predicate that picks rows reads a masked field only through `exposed(…)`.
- A workflow has no `step`, `undo` or `final` blocks in `version 1`; react to events instead
  (`loom.workflow-steps-later-version`).
- Comparing an absent number with `<`, `<=`, `>` or `>=` is false, for `int?` and `long?` as for
  `money?` and `decimal?`, in the backend and on React pages. An invariant changes with it:
  `invariant n <= 10` on an `int?` refuses a row without `n` (422). To let the field stay empty,
  write `invariant n == null || n <= 10`.
- A precondition's public code names its operation: `precondition someQty: q > 0` in `reprice`
  answers `Catalog.Product.reprice.rule.someQty` in `errors[].code`, not
  `Catalog.Product.rule.someQty`; an unnamed `create` goes by its keyword
  (`Catalog.Product.create.rule.<name>`). A workflow's named `create` carries its name too
  (`Catalog.Restock.nightly.rule.someQty`). Invariants, field checks, and the rules of value objects,
  handlers and workflows' unnamed `create` and `on` bodies keep their codes. Run `ddd i18n sync`: it moves the translations, your
  wording in `locales/en` and the review marks to the new keys, and until then a precondition shows
  its default text. A client that compares these codes needs the new ones.
- On React with `shadcn`, texts in conditionals, `error:`, `toast(…)` and displayed state are in the
  message catalog. An app with translations gets new untranslated keys, and `ddd i18n check --strict`
  fails until they are translated.
- The `operationId` of a workflow's own route (`POST /workflows/<w>`) is the name a page or test
  calls, which breaks generated clients: `placeOrderWorkflow` becomes `startPlaceOrder`; where the
  create takes a declared command, that command's name (`settlingWorkflow` becomes `settle`); a named
  create, `<name><W>` (`fillRestockWorkflow` becomes `fillRestock`). Paths and bodies are unchanged.
  A routed handler with the same name as such a route is refused
  (`loom.route-operation-duplicate`).
- Sorting a page has one pair of names, `sortKey` and `sortDir`: on every call in a model
  (`SalesApi.listOrders(sortKey: "code", sortDir: "desc")`) and in a paged handler's `query` record.
  A record or hand-written handler that declares `sort` / `dir` is refused with the name to write
  (`loom.paged-param-reserved`), and a parameter of a paged read may not be called `sortKey` or
  `sortDir`. In hand-written code, the request of a `T paged extern` handler carries
  `request.sortKey` and `request.sortDir`: rename them in existing bodies. The HTTP request is
  unchanged (`?sort=…&dir=…`).
- An `ignoring tenantOwned` read sees only committed rows, not rows the same request has written and
  not yet committed. Code that writes a row and then reads it back that way no longer finds it.

## An existing database

**Pending: this schema change is not in a build yet, and the steps for moving a database across it
are not written yet.** Do not upgrade a database you need to keep until they are.

What changes:

- The tenant field is `tenant: <Registry> id`, and the column `tenant_id` has the type of the
  registry's id.
- Every column that holds the id of another row is named `<name>_id` (`invoice: Invoice id` is the
  column `invoice_id`), in every model, with or without tenancy. The wire does not change.
- "No tenant" is `NULL` everywhere.

SQL that you wrote yourself against these tables (reports, views, `migration` blocks with raw SQL)
needs the new column names.

