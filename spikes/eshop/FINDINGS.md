# eShop in Loom: modelling spike findings

Upstream: `dotnet/eshop` (read-only clone at `/home/user/dotnet/eshop`, paths below are relative to its `src/`).
Loom: the `/home/user/Loc` checkout of this session. There are two models: `faithful.ddd`, a translation of the upstream behaviour, and `model.ddd`, the idiomatic redesign.

## Summary

- **Fit:** good for the Ordering lifecycle, outbox and eventing, and Catalog CRUD. Poor wherever upstream loops over a message's item list, mutates a collection part in place, filters on optional parameters, or keys a document store by user (the Basket). Those places become hatches or restructured workarounds.
- **Counts (faithful model, 44 behaviours):** 25 FITS / 5 EXTERN / 13 WORKAROUND / 1 MISSING. Two of the EXTERN rows are also forced by missing constructs (vector search, outbound HTTP), and two WORKAROUND rows are hand-written TS hatches. A simplification always counts as WORKAROUND.
- **Parse:** `faithful.ddd` (880 lines) and `model.ddd` (562 lines) both parse with 0 errors and 0 warnings, after about 20 refusals that are recorded below.
- **Generate:** both generate after `ddd scaffold` writes the hatches. The faithful model gives 452 files and 7 hatches; the redesign gives 366 files and 6 hatches.
- **Typecheck:** `tsc --noEmit` is not clean on any of the three generated trees. In the redesign, `ordering` has 0 errors, `catalog` 6, `webhooks` 1 and `webapp` 22. Every error is a Loom codegen bug or a model-versus-hatch drift (listed under "Codegen bugs found by typecheck"). None is a model error.

## Mapping table

Classes: **F** = FITS, **E** = EXTERN, **W** = WORKAROUND, **M** = MISSING. This table classifies the faithful model; the redesign's changes are listed in their own section.

| # | Upstream element (file) | Loom construct / gap | Class | Note |
|---|---|---|---|---|
| 1 | CatalogBrand / CatalogType tables and list endpoints (`Catalog.API/Apis/CatalogApi.cs:84,91`) | `aggregate … with crudish` | F | |
| 2 | CatalogItem create / update / delete (`CatalogApi.cs:105-114`, `Catalog.API/Model/CatalogItem.cs`) | aggregate with `create`, `operation update`, `destroy` | F | |
| 3 | Item picture: `PictureFileName` served from the web root (`CatalogApi.cs:47` GetItemPictureById) | `picture: File?` on an `objectStore` resource | W | **Upstream:** a file name, with the bytes read from disk. **Modelled:** an object-store `File`. **Lost:** the on-disk layout and the `/pic` URL shape. |
| 4 | `CatalogItem.RemoveStock` / `AddStock` (throws on empty stock or a quantity ≤ 0; AddStock caps at MaxStockThreshold and clears OnReorder) | `operation removeStock(q): int`, `operation addStock(q): int` with preconditions and `if` | F | |
| 5 | ProductPriceChanged integration event when the price changes (`CatalogApi.cs` UpdateItem, via `CatalogIntegrationEventService` and the outbox) | `if price != old { emit … }` in `update`, published on the `CatalogEvents` channel | F | |
| 6 | Filtered paged lists: by name prefix, by type and optional brand, by brand (`CatalogApi.cs:22-79`) | one `criterion` and one paged `queryHandler` per filter combination | W | **Upstream:** one handler with optional `brandId?` / `typeId`. **Modelled:** four handlers. **Lost:** a single endpoint with optional filters. `p == null \|\| …` is refused ("a comparison with no column on either side ('==')"). |
| 7 | `GET /items/by?ids=` (`CatalogApi.cs:32`, a SQL IN) | extern `queryHandler GetItemsByIds` | W | `ids.contains(this.id)` is refused (`loom.retrieval-where-not-queryable`). A trivial query became a hatch. The array query parameter also breaks the generated TS (`routes.ts:43 __query.ids.map` on a string). The redesign drops this row. |
| 8 | Semantic search with embeddings and pgvector (`Catalog.API/Services/CatalogAI.cs`, `CatalogApi.cs:60-67`) | extern `queryHandler` | E | Loom has no vector type or index (MISSING underneath). |
| 9 | Stock check: OrderStatusChangedToAwaitingValidation → OrderStockConfirmed / Rejected (`Catalog.API/IntegrationEvents/EventHandling/OrderStatusChangedToAwaitingValidationIntegrationEventHandler.cs`) | workflow `on` → `send` to an extern `commandHandler`, plus a hand-written TS hatch | W | **Upstream:** loops over `OrderStockItems` and checks each item's stock. **Modelled:** the same loop, in TS (`hatches/check-order-stock-handler-handler-impl.ts`). **Lost:** the logic is no longer in the model. Cause: `for s in e.items` is refused (`loom.workflow-foreach-source`). |
| 10 | Remove stock on OrderStatusChangedToPaid (`…/OrderStatusChangedToPaidIntegrationEventHandler.cs`) | same pattern (`hatches/remove-order-stock-handler-handler-impl.ts`) | W | As row 9. |
| 11 | Catalog outbox (`IntegrationEventLogEF`, `CatalogIntegrationEventService`) | generated transactional outbox (`recordDurable` in the save transaction) | F | |
| 12 | Order, Address and OrderItem state (`Ordering.Domain/AggregatesModel/OrderAggregate/*.cs`) | aggregate, `valueobject Address`, `contains orderItems` with `entity OrderItem` | F | |
| 13 | `Order.AddOrderItem` merge: sum the units, keep the larger discount (`Order.cs:68-88`) | `operation addOrderItem` rebuilds `orderItems` with `map` and a ternary | W | **Upstream:** mutates the existing line. **Modelled:** rebuilds the whole collection. **Lost:** part identity, because the merged line gets a fresh id. Mutating a part held in a `let` is refused ("Cannot assign 'existing.units': 'existing' is a `let` binding holding a 'OrderItem', not a member… not supported yet."). |
| 14 | CreateOrderCommandHandler: the constructor adds the lines and raises OrderStartedDomainEvent (`Ordering.API/Application/Commands/CreateOrderCommandHandler.cs`, `Order.cs` ctor) | `create(address, orderDate)`, then `operation addOrderItems(items: OrderItemDto[])` from the PlaceOrder workflow, which emits OrderStarted | W | A contained collection cannot be a `create` parameter (`loom.create-param-not-a-field`), and a workflow cannot construct a part (`loom.cross-aggregate-entity-part`). **Lost:** atomic "an order is born with its lines". It is now two calls in one workflow transaction. |
| 15 | SetAwaitingValidation / SetStockConfirmed / SetPaid: a silent no-op in the wrong state, otherwise set the status and description and raise a domain event (`Order.cs:97-126`) | operations whose body is `if orderStatus == X { … emit … }` | F | |
| 16 | SetShipped / SetCancelled throw OrderingDomainException in the wrong state (`Order.cs:128-151`) | `operation … when …`, which gives 409 | F | Upstream cancel allows an already-cancelled order; the faithful model keeps that. |
| 17 | SetCancelledStatusWhenStockIsRejected, with the rejected product names in the description (`Order.cs:153-173`) | operation with `where` / `map` / `join` and a backtick interpolation | F | Upstream raises no event here; the model raises none either. |
| 18 | Domain events dispatched by MediatR inside `SaveEntitiesAsync`, in the same transaction (`Ordering.Infrastructure/OrderingContext.cs`, `MediatorExtension`) | internal events plus workflow `on(...)` reactions | W | **Upstream:** the Buyer upsert and the Order update commit atomically with the order. **Modelled:** in-process listeners run after commit, through the outbox. **Lost:** atomicity, which becomes eventual consistency. |
| 19 | ValidateOrAddBuyer: find or create the buyer, verify or add the payment method, publish OrderStatusChangedToSubmitted (`…/DomainEventHandlers/ValidateOrAddBuyerAggregateWhenOrderStartedDomainEventHandler.cs`) | workflow `on(OrderStarted)` with `if let b = Buyers.findBy(identityGuid:)` and `Buyer.verifyOrAddPaymentMethod` | F | |
| 20 | UpdateOrderWhenBuyerAndPaymentMethodVerified (`…/UpdateOrderWhenBuyerAndPaymentMethodVerifiedDomainEventHandler.cs`) | workflow `on` → `o.setPaymentMethodVerified` | F | |
| 21 | Five OrderStatusChangedTo*DomainEventHandlers republish integration events enriched with the buyer's name and identity (`…/DomainEventHandlers/OrderStatusChangedTo*.cs`, `OrderCancelled…`, `OrderShipped…`) | five workflow reactions using `if let b = Buyers.find(o.buyer)` | F | The model fits, but the generated TS fails `tsc` (`BuyerId \| null` passed to `findById`; see the codegen bugs). |
| 22 | IdentifiedCommand / ClientRequest dedupe on `x-requestid` for create, cancel and ship (`Commands/IdentifiedCommandHandler.cs`, `Ordering.Infrastructure/Idempotency/RequestManager.cs`) | a hand-modelled `ClientRequest` aggregate with `unique (requestId)`, and `if let seen = ClientRequests.findBy(…) {} else {…}` in each workflow | W | **Lost:** the generic decorator. Each workflow repeats the check, and a duplicate returns nothing instead of the upstream default result. |
| 23 | `PUT /cancel`, `PUT /ship`, `POST /` with the `x-requestid` header (`Ordering.API/Apis/OrdersApi.cs:10-15`) | `api` routes: `route PUT "/orders/cancel" send Ordering.CancelOrder { requestId: header "x-requestid" }` | F | |
| 24 | GetOrdersByUser: the caller's order summaries with totals (`OrdersApi.cs:13`, `Queries/OrderQueries.cs`) | `projection OrderSummaries(buyer: Buyer id)`, plus a `GetMyBuyer` query the client calls first | W | **Upstream:** one SQL join from the user's identity to buyer to orders. **Modelled:** two requests. **Lost:** the single call. `where` after `join` does not parse, and `o.buyer.identityGuid` is refused as a nullable dereference. |
| 25 | GetOrder by id (`OrdersApi.cs:12`) | generated `GET /{id}` | F | |
| 26 | CreateOrderDraft: merge the basket lines and compute the total (`Commands/CreateOrderDraftCommandHandler.cs`) | `queryHandler CreateOrderDraft(...)`: `response OrderDraft` using the root `function mergeLines` | F | |
| 27 | GracePeriodManagerService: poll every `CheckUpdateTime` and publish GracePeriodConfirmed for orders that have been Submitted for longer than `GracePeriodTime` (`OrderProcessor/Services/GracePeriodManagerService.cs`, `GracePeriodOrdersRepository.cs:25-27`) | `timerSource` with cron `* * * * *`, a workflow over `Orders.all(DueForValidation(t.at - minutes(1)), page: {limit: 500})`, emitting GracePeriodConfirmed per order | W | **Lost:** both config values (they are hard-coded, because Loom has no model-level config), sub-minute polling, and orders beyond 500 per tick (they wait for the next tick). |
| 28 | GracePeriodConfirmed handler → SetAwaitingValidation (`IntegrationEvents/EventHandling/GracePeriodConfirmedIntegrationEventHandler.cs`) | workflow `on` | F | |
| 29 | OrderStockConfirmed / Rejected handlers (`…/OrderStockConfirmedIntegrationEventHandler.cs`, `…Rejected…`) | workflow `on` reactions | F | |
| 30 | PaymentProcessor: on StockConfirmed, publish succeeded or failed depending on the `PaymentSucceeded` config (`PaymentProcessor/IntegrationEvents/…`) | extern `commandHandler ProcessPaymentHandler` | E | A simulator, as the brief expected. |
| 31 | OrderPaymentSucceeded / Failed handlers (`…/OrderPayment*IntegrationEventHandler.cs`) | workflow `on` reactions | F | |
| 32 | TransactionBehavior plus the Ordering outbox (`Behaviors/TransactionBehavior.cs`, `OrderingIntegrationEventService.cs`) | generated: one transaction per command, outbox, dispatch after commit | F | |
| 33 | EF migrations, including the Outbox and enum-status migrations (`Ordering.Infrastructure/Migrations/`) | generated migration chain (`migrations/contexts/Ordering/*_initial.sql`) | F | |
| 34 | API versioning: v1 and v2 item routes (`CatalogApi.cs:22-27`, `HasApiVersion`) | none | M | Not addressed in the target language. |
| 35 | Basket: a gRPC service over Redis, keyed by user, with Get / Update(upsert) / Delete (`Basket.API/Grpc/BasketService.cs`, `Repositories/RedisBasketRepository.cs`) | `CustomerBasket` aggregate on Postgres with `unique (buyerId)`; `GetBasket` uses a `findBy` ternary; `UpdateBasket` is an upsert `commandHandler`; REST, not gRPC | W | **Lost:** the gRPC transport, Redis (`kind: state` on `redis` is refused), and document shape (`unique` on a document or embedded aggregate is refused). Remove without `destroy` is accepted but does not compile (see the codegen bugs). |
| 36 | Basket deleted on OrderStarted (`Basket.API/IntegrationEvents/EventHandling/OrderStartedIntegrationEventHandler.cs`) | workflow `on(OrderStartedIntegration)` → `Baskets.remove` | F | |
| 37 | Webhook subscriptions: list, get and delete per user (`Webhooks.API/Apis/WebHooksApi.cs:13-66`) | aggregate plus criteria on `currentUser.id` | F | |
| 38 | Subscribe tests the grant URL with OPTIONS, a token echo and a same-origin check (`Webhooks.API/Services/GrantUrlTesterService.cs`) | extern `commandHandler SubscribeHandler` | E | Outbound HTTP has no model construct. |
| 39 | Webhook delivery: POST JSON to each subscription's URL with the token header (`Webhooks.API/Services/WebhooksSender.cs`) | `for s in subs { send DeliverWebhook }` → extern handler | E | The fan-out is in the model; the HTTP call is a hatch. |
| 40 | Webhook token stored and compared | `token: string secret` (write-only on the wire) | F | |
| 41 | Event bus (RabbitMQ) plus the IntegrationEventLog (`EventBusRabbitMQ/`, `IntegrationEventLogEF/`) | `channel` / `channelSource`, outbox, inbox | F | The model uses kafka. Rabbitmq is also offered; it was not compared. |
| 42 | Identity.API: Duende identity server and login UI | `auth { oidc }` against an external IdP (keycloak in compose) | E | `RequireAuthorization()` itself maps to `auth: required` (F). |
| 43 | Status-change commands reachable only from integration-event handlers, never over HTTP (`Commands/Set*OrderStatusCommand*.cs`) | every public operation gets a route (`POST /orders/{id}/set_paid_status` …), so each one is gated with `requires currentUser.isSystem` | W | **Lost:** the routes are not hidden, only guarded. "An api serves only the routes it lists" is still *coming*. |
| 44 | Aspire AppHost: Postgres, Redis, RabbitMQ, service wiring (`eShop.AppHost/Program.cs`) | `deployable`s plus the generated `docker-compose.yml` | F | |

Counted as F but outside the table's numbering: the catalog facets (`CatalogApi.cs:53`), modelled as the `ItemsPerBrand` / `ItemsPerType` projections. Not modelled (outside the brief's scope): WebApp / HybridApp / ClientApp (only a `CatalogAdmin` scaffold ui), WebhookClient, and the Mobile BFF.

Count: F 25 (rows 1, 2, 4, 5, 11, 12, 15, 16, 17, 19, 20, 21, 23, 25, 26, 28, 29, 31, 32, 33, 36, 37, 40, 41, 44), E 5 (8, 30, 38, 39, 42), W 13 (3, 6, 7, 9, 10, 13, 14, 18, 22, 24, 27, 35, 43), M 1 (34).

## Gaps vs target language

Checked against `/home/user/Loc/docs/target-language.md`.

| Gap (rows) | Target language | When |
|---|---|---|
| Loops over a message's list (9, 10) | Not addressed. The doc's hand-writable units exclude workflow blocks and reactions, so the only route today is a hatch commandHandler. | — |
| Optional-parameter filters, `p == null \|\| col == p` (6) | Not addressed. | — |
| `ids.contains(col)` → SQL IN (7) | Listed under §6 Decided. | coming |
| Mutating a part bound to a local (13) | Not addressed. | — |
| Parts as `create` parameters / constructing parts in a workflow (14) | Not addressed. The doc's "workflows change aggregates only through commands" is the opposite direction. | coming (commands) |
| Same-transaction domain-event handlers (18) | Not addressed. The doc keeps after-commit listeners. | — |
| Request dedupe, Idempotency-Key (22) | Request dedupe. | coming |
| Join-then-filter projections / reading through a nullable reference (24) | Not addressed. | — |
| Model-level config values: grace period, check interval, payment switch (27, 30) | Only adapter settings from environment variables ("no config block"). | coming |
| timerSource (27) | timerSource. | today, changing |
| API versioning (34) | Not addressed (also absent from `boundaries.md`). | — |
| gRPC transport (35) | Not addressed. | — |
| Redis `state` resource (35) | Not addressed. | — |
| `unique` on document or embedded aggregates (35) | Not addressed. | — |
| Outbound HTTP / webhooks (38, 39) | "A hand-written adapter behind a port". | coming |
| Internal operations routed by default (43) | "No built-in domain endpoints… an api serves only the routes it lists". | coming |
| Vector type and semantic search (8) | Not addressed. | — |
| Row-aware masks (needed for the webhook token: owner-visible) | Not addressed. §8 shows only a currentUser mask. | — |
| Masks on event fields (the payment token on OrderStarted) | Masks on event fields. | coming |
| `transactional` / `isolation` (18) | `transactional` / isolation. | coming |
| Model-versus-hatch drift (the catalog hatch breaks after `auth: required`) | "Drift between model and hand-written file caught by a generated contract". | Decided / coming |
| Multi-backend ui (admin ui for catalog and ordering) | Only behind a gateway. | after v1 |
| Read verbs `Order.get` / `all`, no repository declaration | Read verbs. | coming (both are already accepted in `model.ddd`) |

## Loom papercuts

These are exact diagnostics; "…" marks text I abbreviated.

1. A `find` inside a repository gives `Expecting token of type '}' but found 'find'`. Finds were removed, but the parse error gives no hint of what replaced them.
2. A payload nested in a command: `'OrderItemDto' is a payload, a transport record — it may be named as a type only as …, not as a payload field.` A nested list of lines needs a `valueobject`, so a transport record has to be modelled as domain.
3. `loom.retrieval-where-not-queryable … retrieval 'findAllByItemsIn': where-clause is not queryable (collection op '.contains')`. The message has no source location and names a synthesized retrieval I never wrote. The generated repositories already have `findManyByIds`, so the capability exists but cannot be reached from the model.
4. `loom.workflow-foreach-source … 'for s in ...' must iterate a 'let xs = Repo.all(...)' result (the only aggregate array in v1).` This one diagnostic causes two hatches.
5. `Cannot assign 'existing.units': 'existing' is a `let` binding holding a 'OrderItem', not a member… not supported yet.`
6. `loom.create-param-not-a-field … create parameter 'orderItems' names no field`. This is misleading: `orderItems` is a `contains` field. The same code is used for an `internal` field (`names a internal field`).
7. `resource 'st' kind 'state' is incompatible with storage 'rd' of type 'redis'…`
8. `Buyer.PaymentMethod id` gives `Unknown type`, while the bare `PaymentMethod id` works from another aggregate in the same context.
9. `` `unique (...)` on document-shaped aggregate 'CustomerBasket' is not supported… `` (the same for embedded).
10. `loom.guard-principal-without-auth` fires until the deployable has `auth: required`. The diagnostic is clear, but adding auth changes the generated hatch ctx (see the codegen bugs).
11. The optional filter gives `a comparison with no column on either side ('==')` (`loom.find-where-not-queryable`), again naming a synthesized `pageItemsByName`.
12. `loom.sensitive-tag-unknown … Add it to the subdomain's catalogue: sensitivity { cred }`. This is a good message. `loom.sensitive-served-unmasked` follows once the tag is known.
13. `loom.field-mask-not-current-user`, "`userId` is not available here". Row-aware masks cannot be written, so `secret` is used instead.
14. `'function' declarations belong at the top level… inside system { … } or inside aggregate { … }`. Inside `system`, a qualified VO literal (`Ordering.OrderItemDto { }`) gives `Expecting end of file but found ')'`. A `valueobject` inside `system` is refused (`belong at the top level of the file or inside context { … }`). In practice, the shared VO and function had to go above `system`.
15. `'return' must be the last top-level statement…` when both branches of an `if let` return. The workaround is a ternary over `findBy`.
16. `Rule name 'validUnits' is already used in 'Order'…`. Rule names share one namespace across an aggregate and its parts.
17. **No diagnostic where there should be one:** `invariant hasLines: orderItems.count > 0` on Order validates, but `Order.create` cannot take parts (papercut 6). The generated constructor asserts invariants on the empty order, so every checkout would fail with 422 at runtime. The checkout path itself makes the invariant unsatisfiable, which is statically knowable. It was fixed in `model.ddd` by turning it into a precondition of `addLines`.
18. `loom.iflet-bad-source … must bind 'Repo.find(<Criterion>)', 'Repo.find(id)' or 'Repo.findBy(…)'` for `if let x = <nullable let>`. The docs say `if let x = y` narrows an optional binding. `Buyers.find(o.buyer)` with a *nullable* id is accepted instead, and that emits code that does not typecheck.
19. A projection with `where` after `join` gives `Expecting token of type '}' but found 'where'`. An unused projection parameter gets no warning.
20. `loom.ui-multi-backend-unsupported` / `loom.ui-aggregate-unserved` are clear and correct.
21. `loom.datasource-unused` fired for a storage in `model.ddd` but not for the same shape in `faithful.ddd`.
22. **Silent bug:** I wrote `"${names}"` (JS habit). It parses, and the generated TS emits the literal text `"${names}"`. Loom's interpolation is the backtick form `` `{names}` ``; a `"${…}"` string could reasonably warn. A `datetime` hole also needs `.format(...)`.
23. `crudish(requires: currentUser.role == "admin")` is a parse error. It needs a named `policy CatalogAdmin(): bool`.
24. The hatch file is named `check-order-stock-handler-handler-impl.ts` (doubled "handler"). The stub says "fill in src/catalog/…", but the file is at `catalog/catalog/…` with no `src`.
25. A declared `create` and every public operation become routes (`POST /orders/{id}/set_paid_status` plus a `GET …/can_set_paid_status` companion). Upstream-internal transitions must be guarded with `requires currentUser.isSystem` rather than kept off the api.
26. A model bug that Loom let through until runtime reasoning caught it: `requires currentUser.isSystem` on `addOrderItems` would 403 when the PlaceOrder workflow runs as the user. Nothing flags a `requires` that a workflow's own call path can never satisfy.

## Codegen bugs found by typecheck

`npx tsc --noEmit` per generated project; generated node_modules were shared via symlinks.

| Bug | Where | Trigger |
|---|---|---|
| `Cannot find name 'currentUser'` | `webhooks-api/routes.ts` (and the first model's `ordering-api/routes.ts:46`) | A paged `queryHandler` that uses `currentUser` in `Repo.all` arguments. Masked in `model.ddd`'s ordering only because the `policy read Order` gate happens to emit the binding. |
| `has no exported member 'CatalogItemId'` (×4) | `catalog/kernel/value-objects.ts` | A published VO of another context (`Ordering.OrderStockItem`) carrying a `Catalog.CatalogItem id`. |
| `BuyerId \| null` passed to `findById` (several) | faithful `ordering/host/workflows.ts:473…` | `if let b = Buyers.find(o.buyer)` where `buyer` is nullable. The validator accepts it (papercut 18). |
| TS7006 implicit `any` in the zod refine | faithful `order.routes.ts:47`, `customerBasket.routes` | A precondition `items.all(i => …)` over a list parameter. |
| `Property 'delete' does not exist on type 'CustomerBasketRepository'` | faithful basket / webhooks | `Repo.remove(x)` on an aggregate with no `destroy`. The validator accepts it. |
| `__query.ids.map` on `string` | faithful `catalog-api/routes.ts:43` | An array (`T id[]`) query parameter on a GET. |
| `'currentUser' does not exist in type 'CheckOrderStockHandlerCtx'` (×2) | `model.ddd` `catalog/dispatch.ts:34,64` | The ctx interface lives in the *user-owned* hatch file. Adding `auth: required` changed the generated dispatcher, but not the hatch, and `generate` stays silent. This is model-versus-hatch drift. |
| Duplicate `AllQuery`, `useRetryDeadLetter`… (22–33 errors) | `webapp/src/api/deadLetter.ts` | Any system with more than one backend's dead-letter API feeding the scaffold ui. |

## Idiomatic redesign

`model.ddd` is a redesign written after reading `principles.md`, `how-do-i.md`, `scaffold-macros.md`, `capabilities.md` and the examples. It is **562 lines, against 880** for the faithful model (-36%). Deployables went from 5 to 3 backends plus the webapp, and hatches from 7 to 6.

**What changed and why**

- **Status lifecycle:** every transition is a `when` gate. In upstream, three transitions are silent no-ops in the wrong state; here they become 409 on HTTP, and a parked dead letter when a reaction hits one. Cancel now also refuses an already-cancelled order, which upstream allows. This is a **behaviour change** (row 15 becomes W if judged against upstream). It is also safer, but see "Where Loom adds quality" for the idempotency trade-off.
- **Published events are emitted from the operations** (`emit OrderPaid { …, buyerIdentity }`). Order stores `buyerIdentity` / `buyerName` as `immutable` fields, set from `currentUser` in `Checkout`. That deleted the five republish reactions (row 21), the internal domain events, and the `Buyers.find(nullable)` code that broke `tsc`. It also removed upstream's trust in a `userId` sent in the request body.
- The **GracePeriodConfirmed hop is gone**: the timer reaction calls `setAwaitingValidationStatus()` directly. Lost: the integration event other services could observe.
- **Authorization:** `policy CatalogAdmin()` plus `with crudish(requires: CatalogAdmin)`, `requires` on every CatalogItem write, admin-only ship, and cancel allowed for the system, the owner or an admin. Also `policy { read Order requires currentUser.id != "" }`.
- **Capabilities:** `with auditable, versioned` on CatalogItem, Order and CustomerBasket. Money fields use `money`. `check stockNotNegative` and `invariant stockWithinMax` were added.
- **One workflow per process:** `Checkout` (create plus the buyer and payment-method reactions), `OrderProcess` (timer, stock and payment), and `StockForOrders` (catalog).
- **Basket and Payment are contexts in the ordering deployable**, on one database. This needs only one kafka channel pair, and the basket clear becomes in-process. Upstream has these as separate services (separate failure domain, separate store); that separation is lost.
- `GetItemsByIds` was dropped. It was only a hatch.

**Shorter or clearer:** the Order aggregate is 86 lines, the full lifecycle visible in one block with its guards and authz beside each transition. The faithful model needed the aggregate plus five reactions plus internal events to say the same. Removing the republish fan-out was the largest win.

**Classification changes (redesign vs faithful):** row 21 changes from F with a codegen bug to F with clean `tsc`. Row 7 is dropped. Row 43 is unchanged (still W). Rows 9, 10, 13 and 14 are unchanged (still W), because no idiom removes the list-loop or part-mutation limits. Row 35 (Basket) is still W.

**Idioms that felt wrong or limiting**

- The rule "workflows touch aggregates only through operations" combines with routed-by-default operations, so every internal transition is a public endpoint guarded only by `requires currentUser.isSystem`.
- `crudish(requires:)` accepts only a named policy function, not an expression.
- The shared VO and `function` must sit above `system` (papercut 14).
- `hasLines` cannot be an invariant (papercut 17). The natural DDD rule had to be weakened to a precondition, so an order with no lines is now representable through `POST /api/orders` (create without addLines).
- The timer batch reaction runs in **one transaction** over up to 500 orders. One concurrency conflict parks the whole tick, where upstream publishes one event per order.

## Where Loom adds quality

Every claim below was checked against the eShop source. Things eShop already has do **not** count: the outbox (`IntegrationEventLogEF`), request idempotency (`IdentifiedCommandHandler`, `RequestManager`), EF migrations, OpenAPI (`UseDefaultOpenApi`), API versioning, and a unique buyer identity (`BuyerEntityTypeConfiguration.cs:18`, `HasIndex("IdentityGuid").IsUnique(true)`).

**(a) Guarantees eShop lacks that Loom gives in one line**

1. **Optimistic concurrency.** `with versioned` gives a `row_version` column, an `If-Match` header and a `ConcurrencyError`, which maps to a conflict response (`ordering/order.repository.ts:81-82`, the update `where rowVersion = expected`). eShop has no concurrency token in Ordering or Catalog: a grep for `IsConcurrencyToken` / `RowVersion` / `[Timestamp]` matches only `Identity.API` migrations. So two concurrent status changes, or a catalog edit racing a stock removal, are last-write-wins upstream.
2. **No lost messages on handler failure.** In eShop, `EventBusRabbitMQ/RabbitMQEventBus.cs` (around L170-180) logs a handler exception and then calls `BasicAckAsync`, with the comment "Even on exception we take the message off the queue… should be handled with a Dead Letter Exchange". The message is gone. Loom parks it (`host/channels.ts:213-224`) and serves `/api/dead_letters` with retry and discard (`host/app.ts:250`). Caveat: Loom parks immediately, with no automatic retry.
3. **Inbox dedupe in the same transaction as the reaction.** `host/workflows.ts:261` runs `insert into __inbox … on conflict do nothing` inside the reaction's transaction. eShop has no consumer-side dedupe: `IdentifiedCommand` covers only HTTP create, cancel and ship, while integration-event handlers call `Set*OrderStatusCommand` directly. eShop relies on the silent-no-op transitions to absorb redelivery. *Trade-off:* the redesign's `when` gates would park a redelivered duplicate if the inbox missed it; the inbox is what makes that safe.
4. **Domain rules enforced on every write path.** `check stockNotNegative` runs in the domain class for every mutation, including generic update. In eShop, `CatalogItem` has public setters (`Catalog.API/Model/CatalogItem.cs`), and `CatalogApi.UpdateItem` copies the body with `SetValues`. The only validation is `[Required] Name`, so `AvailableStock` can be set negative and `Price` to any value through the API.
5. **Authorization in one line per operation.** `requires` checks run before the load-and-mutate, return 403 with a documented response, and also appear as `can_*` endpoints. In eShop, `Catalog.API` calls no `RequireAuthorization()` at all, so item create, update and delete are anonymous (`CatalogApi.cs:105-114`). In Ordering (`Ordering.API/Program.cs:22`), any authenticated user can ship or cancel any order. `ShipOrderCommandHandler.cs` comments "administrator executes ship order", but nothing checks a role. This is a missing policy in a sample app, not something .NET cannot do; Loom makes the omission visible because there is a natural place to write the rule.
6. **The domain guard runs on every path.** The `when` gate is compiled into the domain method (`ordering/order.ts:167-173`), so the route, the reactions and the timer all hit it. eShop's guard is also in the domain (`Order.cs`), so this is **parity, not an advantage**. It is listed so nobody claims otherwise.

Not claimed: destructive-migration gating (EF scaffolding also warns about data loss), OpenAPI, outbox and idempotent create (eShop has all three), and read authorization. `policy { read Order requires currentUser.id != "" }` is exactly as weak as eShop's `GetOrderAsync`, which has no ownership check: any signed-in user reads any order. Loom made it no easier to write the row rule I did not write.

**(b) eShop defects that modelling exposed**

No Loom diagnostic pointed directly at an eShop defect. Each item below came from having to *write the model down*: writing a `requires` or field source forced the question.

1. **The order owner comes from the request body.** `CreateOrderRequest` (`Ordering.API/Apis/OrdersApi.cs:161`) carries `UserId` / `UserName`, and `CreateOrderAsync` builds the command from them, not from the token. Writing `buyerIdentity: currentUser.id` made the question unavoidable.
2. **Item prices are trusted from the client.** `BasketItem` → `OrderItemDTO` (`Ordering.API/Extensions/BasketItemExtensions.cs`) carries `UnitPrice` from the basket the client sent, and the discount is never set. The model has the same flaw: `OrderLine.unitPrice` still comes from the request. Exposed, not fixed.
3. **Ship and cancel have no role or ownership check** (a.5).
4. **Negative stock through UpdateItem** (a.4).
5. **Create failures are swallowed.** `IdentifiedCommandHandler.cs` catches every exception and returns `default` (false), and `CreateOrderAsync` returns 200 whatever the result. Cancel and ship map false to a 500 problem. Loom's routes return the domain error's own status (403, 404, 409 or 422 problem+json).
6. **The buyer-id race noted upstream** (`ValidateOrAddBuyerAggregateWhenOrderStartedDomainEventHandler.cs:30`, "REVIEW: … only works by coincidence… HiLo"). In Loom the reaction publishes `PaymentMethodVerified` with the generated id and the outbox dispatches after commit, so the event cannot run ahead of the id. That is a real structural difference. The unique-index part of the race is already handled upstream.

## Code review: original vs generated

Slice: the Order aggregate end to end. The path is cancel (and ship) from the API, through the handler and domain, to persistence, the raised event, and the schema/migration. The generated side is `model.ddd` → `/tmp/claude-0/s/396253037709/scratchpad/spikes/eshop-out2/ordering`.

**LOC**

| | Hand-written | Generated |
|---|---|---|
| eShop | 960 lines across 22 files: `Order.cs` 181, `OrderItem` 63, `Address` 33, `OrderStatus` 14, `IOrderRepository` 13, the cancel and ship commands, handlers and validators ~130, `IdentifiedCommand` + handler 118, two domain events and handlers ~89, two integration events 36, EF configurations 53, `OrderRepository` 38, `TransactionBehavior` 64, `OrderingContext` 113. Plus the `OrdersApi` cancel/ship/get handlers (~60) and 5 EF migrations. | — |
| Loom | ~165 `.ddd` lines: the Order aggregate 86, plus `Checkout` / `OrderProcess` ~60, plus the enum, events and `ClientRequest` ~20 | 1,423 lines: `order.ts` 219, `order.repository.ts` 207, `order.routes.ts` 683, `schema.ts` 85, `ordering/events.ts` 61, `host/events.ts` 90, the initial migration SQL ~78. Plus the reaction code in `host/workflows.ts`. |

**Readability.** A Node/TS developer would accept `order.ts`. It has private fields, getters, one method per operation with its guard first, and `_assertInvariants()` at the end; it reads like a hand-written aggregate. They would push back on the rest:

- `order.repository.ts` repeats one rehydrate expression of about 600 characters five times on single lines (L43, 67, 129, 154, 176, 198 — six counting the wire mapper at L204). It is unreadable and has no shared helper.
- `order.routes.ts` is 683 lines for 18 routes. Each route spells out its full `createRoute` OpenAPI object and re-checks `requires` / `when` inline. Fetching `currentUser` uses a double cast: `(c as unknown as { get(k: "currentUser"): … }).get("currentUser")`.
- Nullable ids are written with `as string`: `buyer: aggregate.buyer as string` (L78, 81). This hides `null` from the type checker, so it compiles only because the column is nullable.

**Correctness and safety**

| Concern | eShop | Generated |
|---|---|---|
| Transition guard on every path | In the domain (`Order.cs`). Three transitions are silent no-ops. | In the domain (`order.ts:167`), and checked again in the route (`order.routes.ts:582`, duplicated but consistent). |
| Transaction | `TransactionBehavior` opens one per command. | `repo.save` runs in one `db.transaction` (`order.repository.ts:74`). The workflow reactions run inside the inbox transaction. |
| Concurrency | none | `rowVersion` check plus If-Match (`order.routes.ts:579-580`, `repository.ts:81-82`) |
| Outbox | yes (`IntegrationEventLogEF`) | yes: `recordDurable(pendingEvents, tx)` inside the transaction (`repository.ts:97`), dispatched after commit |
| Inbound dedupe | HTTP only (`x-requestid`) | HTTP via my hand-modelled `ClientRequest`; per-consumer `__inbox` for events |
| Boundary validation | FluentValidation on the commands | zod on params and body; domain preconditions give 422 |
| Authz | authenticated only; no admin or owner check on cancel and ship | `requires` gives 403 (`order.routes.ts:582`). The `requires` check exists **only in the route**: the domain method checks just the `when` gate, so a future workflow calling `setShippedStatus()` is not authorized. |
| Error responses | an exception (an OrderingDomainException in the wrong state), a 500 on false, and 200 on a failed create | problem+json: 403 / 404 / 409 / 422, declared in OpenAPI |
| Schema | EF configuration, an int enum table (later a string enum) | `CHECK (order_status IN (…))`, FK `ON DELETE RESTRICT` to buyers and payment methods, indexes on the FKs and `order_date` |

**Where the generated code is worse**

1. **Internal transitions are public routes.** `POST /api/orders/{id}/set_paid_status`, `set_stock_confirmed_status`, `set_payment_method_verified` and so on, each with a `can_*` GET (`order.routes.ts:222-615`). Only `requires currentUser.isSystem` protects them; upstream does not expose them at all. A raw `POST /api/orders` (create without lines, L100) also bypasses the `Checkout` dedupe and the line rules.
2. **`requires` lives only in the route, not the domain** (see the table above). eShop has no authz in the domain either, so this is parity, but the generated layering suggests otherwise.
3. **Lists leak across users.** `GET /api/orders` (L616-633) checks only `currentUser.id !== ""` and then returns `repo.all(...)` — *every* order, from every buyer. eShop's `GetOrdersByUserAsync` filters by user. This one is **worse than upstream**, and it came from the generated default list plus my read policy, without a row rule.
4. **Part identity churn.** `addLines` rebuilds `orderItems`, so every line gets a new id (papercut 5). The repository diffs children and deletes the dropped ones (`repository.ts:91`), so the row churn is real.
5. **The timer batch** runs up to 500 orders in one transaction (see the redesign section). Upstream publishes per order.
6. **The model needed a weakened rule** (papercut 17). The first attempt at the natural invariant produced code that would fail every checkout with 422, and nothing caught it before reading the generated constructor.

**Typecheck (honest):** `ordering` is clean (0). `catalog` has 6 errors: the `CatalogItemId` kernel export ×4, and the hatch ctx drift ×2. `webhooks` has 1 (`currentUser` unbound in the paged handler). `webapp` has 22, all in `deadLetter.ts`. The faithful tree is worse: ordering 7, catalog 5, basket 3, webhooks 2, webapp 33. In the first model, ordering's 0 depends on an unrelated read policy masking the paged-`currentUser` bug. None of the projects was booted; runtime behaviour is unverified.

## Files

- `/home/user/Loc/spikes/eshop/faithful.ddd`: the faithful translation (880 lines). Departures are marked `SIMPLIFIED:` / `WORKAROUND:` in comments.
- `/home/user/Loc/spikes/eshop/model.ddd`: the idiomatic redesign (562 lines).
- `/home/user/Loc/spikes/eshop/hatches/check-order-stock-handler-handler-impl.ts` and `remove-order-stock-handler-handler-impl.ts`: the hand-written stock handlers (27 and 22 lines). Copy them into `<out>/catalog/catalog/` before `generate`.
- Commands run, all from `/home/user/Loc`:
  - `node bin/cli.js parse spikes/eshop/faithful.ddd` → 0 errors, 0 warnings.
  - `node bin/cli.js parse spikes/eshop/model.ddd` → 0 errors, 0 warnings.
  - `node bin/cli.js scaffold <file> -o <out>`, then copy the hatches.
  - `node bin/cli.js generate system spikes/eshop/faithful.ddd -o /tmp/claude-0/s/396253037709/scratchpad/spikes/faithful-out` → 452 files, 7 hatches.
  - `node bin/cli.js generate system spikes/eshop/model.ddd -o /tmp/claude-0/s/396253037709/scratchpad/spikes/eshop-out2` → 366 files, 6 hatches.
  - `npx tsc --noEmit` per project → the results above.
- `/tmp/claude-0/s/396253037709/scratchpad/spikes/eshop-out` holds the first, pre-faithful model's output. That model was superseded and its source overwritten; it is kept only because its node_modules are symlinked by the other trees.
