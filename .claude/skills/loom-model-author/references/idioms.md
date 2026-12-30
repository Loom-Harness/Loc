# Coming from X: what Loom says instead

Each row came from a real miss in a porting spike. Every Loom spelling here was
compiled against the CLI when written; re-check with `ddd parse` if one is refused.

## Rules and behaviour

| You bring | Loom |
| --- | --- |
| Validation attributes, FluentValidation, guard clauses | `invariant name: expr` (always true; an operation body that breaks it is a bug, 500), `precondition name: expr` (a refusal the caller should expect, 422, in the body), `when expr` (state gate, header), `requires expr` (who may, header) |
| An `if (status != X) throw` at the top of a method | `operation submit() when status == Draft { … }` — one `when` per transition |
| Domain-service check against another aggregate | `operation commit(sprint: Sprint id) requires exists Sprint as s where s.id == sprint and s.product == this.product { … }` |
| A method on a child entity | Parts declare no operations. Put the operation on the aggregate and take the part's key: `operation completeTask(name: string)`. Assigning through `let t = parts.where(…).first` is refused (#5179); rebuild the list or remove + add |
| Appending to a child list | `tasks += Task { name: name, done: false, hours: hours }` (`lines + more` on lists is refused); replace a whole list with `lines := items.map(i => Line { … })` |
| A loop in a method | No `for` in operation bodies (#3380). Use `map`/`where`/`sum`/`all`, or move the loop to a workflow |
| A constructor that builds children | `create` cannot take a list or assign (#5809). Create the root, then an operation that sets the list; or a workflow that does both |
| Calling a factory as a statement: `Tenant.create(…)` | `let t = Tenant.create(…)` |
| Domain events published by hand | `emit OrderSubmitted { order: id, … }` inside the operation; `event OrderSubmitted { … }` in the context |
| Hangfire / Quartz / `setInterval` | `timerSource name { for: TickEvent, cron: "*/5 * * * *" }` at system scope plus a workflow reacting to the tick (`examples/timers.ddd`). There is no `every:` |
| A nightly job that commits per row, or per tenant, so one failure does not stop the rest | The tick's listener only raises an event per row (`for o in Order.all(Open) { emit OrderDue { order: o.id } }`), and that event's listener does the work (`on(d: OrderDue) { send ExpireOrder { id: d.order } }`). With the `send` in the loop itself, all rows are one transaction. Per tenant: `with currentTenant = o.id { emit … }` with an event that `is tenantOwned`. See `docs/language-reference/13-workflows.md`, "One transaction per row" |
| `[PersonalData]`, a PII annotation | `notes: string sensitive(phi) mask unless currentUser.role == medic`, with the tag in the subdomain's `sensitivity { phi }`. The tag does not say whose data it is; who saw it is asked of the row |
| Optimistic concurrency (`rowversion`, `@Version`) | `is optimisticallyConcurrent` on the aggregate: a write checks the version it read and a stale one answers 409. Without it the last write wins and nothing warns you, so decide it for every aggregate, also when the source system has no version column (SKILL.md, "Two writers at once") |
| A service that sets the price from the catalog before saving the line | A `commandHandler` that sends a query to the other context and passes the answer to the operation; the handler's route takes the operation's place (SKILL.md, "A value the caller must not choose") |

## Reading data

| You bring | Loom |
| --- | --- |
| `IOrderRepository.FindByBuyer(…)`, Spring Data finders | `criterion ForBuyer(b: string) of Order = this.buyer == b` + `Order.all(ForBuyer(x))`. Reads: `get(id)`, `find(Criterion)` (optional), `all(Criterion)`. The `{ find … }` body in `docs/language.md` is stale |
| "Only the caller's own rows" | `aggregate Order is attributed` + `policy { allow own on Order when currentUser.role == buyer  allow local on Order when currentUser.role == admin }`, with or without a tenancy (node). Another owner column: `allow local on Order as o where o.buyer == currentUser.id` |
| LINQ `First(pred)`, JS `find(pred)` | `xs.where(x => …).first` (or `.firstOrNull`). `first(pred)` is accepted and drops the predicate (#7426) |
| `Any(pred)` over child rows in a query | Not queryable over parts yet (#7424); fine in an in-memory body |
| An optional filter parameter (`p == null \|\| col == p`) | Not queryable yet (#4160); write two criteria |
| `tags.Contains(x)` in a query | Not queryable on scalar arrays yet (#5246) |
| A reporting view / GROUP BY | `projection … group by` |
| Counts and sums on a home page | `dashboard` |

## Values and stdlib

| You bring | Loom |
| --- | --- |
| `"Hello ${name}"`, `$"Hello {name}"` | `` `Hello {name}` `` (backticks). A `"${x}"` string is emitted literally (#7443) |
| `DateTime.AddMonths`, `plusMonths` | `date.addMonths(n)` (on `date`; not on `datetime`). Do not approximate with `days(30)` |
| `decimal` price | `money` |
| `numeric(28, 10)`: an exchange rate, a unit price, a token amount | `decimal(28, 10)`: exact, any two sizes combine (`price * rate`); a string on the wire above 15 digits |
| A shared value type in a namespace | `valueobject` at file top level or in a context, never directly in `system { }` |
| A pure helper | `function f(x: int): int = …` (aggregate, workflow, context or top level) |
| A computed property | `derived total: money = lines.sum(l => l.units * l.unitPrice)` |

## Storage and wiring

| You bring | Loom |
| --- | --- |
| MongoDB / Redis / Cosmos document (a basket, a cart, a profile blob) | `aggregate Basket { … }` with `shape: { Basket: document }` on the context's `kind: state` `resource` (the layout lives on the binding, not the header): one JSONB document per aggregate in Postgres, transactional with the outbox. A primary store on Redis is the wrong design, not a missing feature. An `X id` into another context inside it is refused until #5565; same-context ids are fine |
| A unique index | `unique (sku)` on the aggregate (not yet on `shape: document`, #7451) |
| An index for a filter | `index: [Order.buyer]` on the context's `resource … kind: state`; the parser suggests it |
| `[Authorize(Roles = "Admin")]` | `permissions { ordersAdmin }` in the subdomain + `policy IsAdmin(): bool = currentUser.permissions.contains(permissions.ordersAdmin)` + `requires IsAdmin()` |
| `has crud` on an aggregate with its own operations (`confirm`, `debit`) | Write its `create` and operations; `has crud` is for simple records (SKILL.md, "The fields of `has crud`") |
| `crud(requires: currentUser.role == admin)` | Name it: `policy CatalogAdmin(): bool = …` then `has crud(requires: CatalogAdmin)` |
| Reading the `Authorization` header | The deployable's `auth: required` and the system's `auth { oidc { … } }`. Header bindings for auth are not the model's job (#7445) |
| An internal-only command a job or reaction calls | `requires currentUser.isSystem`. The route still exists and answers 403 (#3844, #4053) |
| A message broker between services | `channel` + `channelSource` (`docs/channels.md`) |
| Calling an outside HTTP API, sending mail | `resource … kind: api` / `kind: email` (`docs/resources.md`) |
| Code the language cannot say | `extern` operation or handler (`docs/extern.md`) — last resort; record which gap it stands in for |
