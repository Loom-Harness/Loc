# 14. APIs, storage, resources & channels

The infrastructure surface that sits *between* the pure domain and the deployment topology: the `api` contract a subdomain exposes, the physical `storage` instances a system declares, the `resource` bindings that wire a context's data needs to that storage, and the `channel` / `channelSource` pair that realises event pub/sub. Reach for this chapter when you're deciding *what store backs which context*, *how a backend connects to it*, and *how carried events leave the process*.

> **Grammar:** `Api`, `ApiStatus`, `Route`, `HttpMethod`, `RecordRef`, `CommandHandler` / `QueryHandler`, `Storage`, `StorageType`, `ConnectionSource`, `Resource`, `ResourceKind`, `IndexSpec`, `Channel`, `ChannelSource` · **Validators:** `checkResource` / `checkChannels` (`src/language/validators/{resource,channel}.ts`), `api-checks.ts` / `system-checks.ts` · **Codes:** `loom.removed-resource-kind`, `loom.removed-resource-knob`, `loom.route-send-record`, `loom.duplicate-handler`, `loom.command-handler-multi-aggregate`, `loom.query-handler-saves`, `loom.handler-*`, `loom.resource-index-*`, `loom.resource-api-*`, `loom.file-field-needs-object-storage`, `loom.channelsource-*`, `loom.channel-retention-missing`, `loom.channel-key-missing-field`, `loom.deployable-channel-unrelated`, `loom.channel-consumer-unwired`, `loom.relay-target-not-subscribed` · **Docs:** [`../resources.md`](../resources.md), [`../channels.md`](../channels.md), [`../architecture.md`](../architecture.md)

The model is a three-link chain — *storage* is the physical instance, *resource* is the configured binding, and the context's data *need* is derived from its aggregates, never authored:

```
storage    physical store / service     storage primarySql { type: postgres }
  ↑ use:
resource   the configured binding        resource ordersState { for: Orders, kind: state, use: primarySql }
  ↑ resources:
deployable wires the resources it hosts  deployable api { … resources: [ordersState] }
```

Everything below is verbatim from two `generate system` runs over scratch models: an infrastructure `system Shop` (an `Orders` context on node + a `Shipping` context on python, with postgres / localDisk / rabbitmq / smtp storages and a cross-service api binding), and a route/handler model emitted once per backend (node / dotnet / python / java / elixir).

## `api`

```
Api:        'api' name=ID header=DeclHeader? ('from' source=[Subdomain:ID])?
                ('{' (ApiStatus | Route)* '}')?
ApiStatus:  'httpStatus' error=ID '->' code=INT
Route:      'route' method=HttpMethod path=STRING 'send' sends=RecordRef
HttpMethod: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
RecordRef:  context=[BoundedContext:ID] '.' record=ID
```

An `api` is a contract over a *subdomain*: `has routes(of: Sales)` prints the routes for the operation/query/create/destroy declarations inside that subdomain's aggregates, and `has handlers` on each context prints the handlers and contract records they dispatch to. The block is optional; the bare `api OrdersApi has routes(of: Sales)` form is a whole-subdomain api. A backend deployable exposes a contract with `serves: OrdersApi`. An api needs a surface: a `has` macro (`has routes(of: Sales)`) or explicit `route` lines. An api with neither is refused with **`loom.api-no-surface`**. The older `api X from <Subdomain>` form is refused with **`loom.api-from-removed`**.

```ddd
api OrdersApi has routes(of: Sales) {
  httpStatus NotFound -> 404 // map an `error NotFound` variant to 404 (default for unmapped: 500)
}
```

An api serves exactly the routes it lists, written by hand or printed by the macros (`has routes(of:)`); nothing is derived from an aggregate. For an `aggregate Order has crud` in `context Orders has handlers`, `routes(of: Sales)` writes this, and `unfold` shows the same lines:

```ddd
api OrdersApi {
  route GET    "/orders/{id}"        send Orders.GetOrderById
  route POST   "/orders"             send Orders.CreateOrder
  route POST   "/orders/{id}/update" send Orders.UpdateOrder
  route DELETE "/orders/{id}"        send Orders.DestroyOrder
  route GET    "/orders"             send Orders.ListOrders
}
```

The routes mount under `/api`, each with its handler's name as operationId. The paths read `orders` because a [`language`](24-language-dictionary.md) block declares that plural; without one they are `/order`. The samples in this chapter declare it. A node backend mounts nothing else; a frozen backend also derives each served aggregate's routes from the model.

::: tabs backend
== node
```ts
// host/app.ts
app.route("/api", ordersApiRoutes());

// orders-api/routes.ts — one createRoute() per listed route
createRoute({ method: "post", path: "/orders",      operationId: "createOrder",  /* … */ });
createRoute({ method: "get",  path: "/orders/{id}", operationId: "getOrderById", /* … */ });
createRoute({ method: "get",  path: "/orders",      operationId: "listOrders",   /* … */ });
```
::: end

### `route` — the explicit transport binding

The `routes` macro covers the aggregate surface; a hand-written `route` binds **one explicit path** to a request record of a context. The record is a `command` or a `query`, and its one handler, the `commandHandler` / `queryHandler` that takes it as its only parameter, answers the request (chapter 3, [`commandHandler` / `queryHandler`](03-domain-modeling.md#commandhandler--queryhandler)). A handler takes nothing but one record (`loom.handler-one-record`); a read with no input takes an empty one (`query ListRates { }`).

```ddd
context Orders {
  command PlaceOrderCommand { code: string }
  commandHandler PlaceOrder(cmd: PlaceOrderCommand): Order id {
    let order = Order.create(code: cmd.code, status: "Draft")
    return order.id
  }
  query GetOrder { orderId: Order id }
  queryHandler GetOrder(q: GetOrder): Order { let order = Order.get(q.orderId)  return order }
  query GetQuote { sku: string }
  queryHandler GetQuote(q: GetQuote): string extern;
}

api OrdersApi has routes(of: Sales) {
  route POST "/orders/place"          send Orders.PlaceOrderCommand
  route GET  "/orders/{orderId}/view" send Orders.GetOrder
  route GET  "/quotes/{sku}"          send Orders.GetQuote     // extern → scaffolded impl file
}
```

Routes emit only on a deployable that **`serves:` that api**: a deployable that hosts a context and serves no api over it answers none of its routes, and that includes history (`/{id}/history`), projection (`/projections/…`) and workflow (`/workflows/…`) routes. A hand-written route on a path `routes(of:)` would print takes that slot, and the macro leaves it out. A `{brace}` path segment binds the record's field of that name. On a `GET` / `DELETE` route every other field is a **query-string** parameter keyed by its name (`route GET "/orders/by_code" send C.GetOrderByCode` with a `code: string` field answers `GET /api/orders/by_code?code=…` — the URL a declared `find byCode` had, which is what [`getHandler`](22-macros.md) relies on); on `POST` / `PUT` / `PATCH` it is bound from the JSON request body. The order of the routes in the model does not matter: a fixed path answers before a pattern that also fits it, read segment by segment, so `/signs/summary` is reached whether it is declared before or after `/signs/{name}`. The generator's own routes count too: `/{area}/{name}` never takes `/audit_entries/{id}`, `/files/{key}` or `/auth/me`. Node, .NET and Java match this way; Python and Elixir take the first route declared, so there a fixed path is written first.

::: tabs backend
== node
```ts
// http/ordersApi-routes.ts — mounted at app.route("/api", ordersApiRoutes())
createRoute({
  method: "post", path: "/orders/place", tags: ["OrdersApi"], operationId: "ordersPlaceOrder",
  request: { body: { content: { "application/json": { schema: z.object({ code: z.string() }) } } } },
  // …
});
async (c) => {
  const body = c.req.valid("json");
  const cmd = { code: body.code };
  const orders = new OrderRepository(work);
  const order = Order.create({ code: cmd.code, status: "Draft" });
  await orders.save(order);
  return c.json(order.id as unknown, 200);
}
// the extern handler dispatches to a user-owned module
const result = await getQuoteImpl(sku);
```
== dotnet
```csharp
// <Api>/Controllers/OrdersApiRoutesController.cs — one action per route, each a Mediator send
public sealed record PlaceOrderBody(string Code);

[HttpPost("/orders/place")]
public async Task<IActionResult> PlaceOrder([FromBody] PlaceOrderBody body)
    => Ok(await _mediator.Send(new PlaceOrderCommand(body.Code)));

[HttpGet("/orders/{orderId}/view")]
public async Task<IActionResult> GetOrder(Guid orderId)
{
    var result = await _mediator.Send(new GetOrderQuery(new OrderId(orderId)));
    return Ok(new OrderResponse(result.Id.Value, result.Code, result.Status, result.Version));
}
```
== python
```python
# app/orders_api/router.py
@router.post("/orders/place", operation_id="placeOrder")
async def place_order_route(body: PlaceOrderBody, session: SessionDep) -> dict[str, object]: ...

@router.get("/orders/{order_id}/view", operation_id="getOrder")
async def get_order_route(order_id: UuidStr, session: SessionDep) -> dict[str, object]: ...
```
== java
```java
// api/OrdersApiRoutesController.java
@PostMapping("/orders/place")
public ResponseEntity<?> placeOrder(@RequestBody PlaceOrderBody body) { … }

@GetMapping("/orders/{orderId}/view")
public ResponseEntity<?> getOrder(@PathVariable UUID orderId) { … }
```
== elixir
```elixir
# lib/d_elixir_web/router.ex
post "/orders/place", DElixirWeb.OrdersApi.OrdersApiRoutesController, :place_order
get "/orders/:order_id/view", DElixirWeb.OrdersApi.OrdersApiRoutesController, :get_order
get "/quotes/:sku", DElixirWeb.OrdersApi.OrdersApiRoutesController, :get_quote
```
::: end

Handler gates (all `src/ir/validate/checks/api-checks.ts` unless noted): a `queryHandler` may not mutate (`loom.query-handler-saves`); a `commandHandler` reads any aggregate of its context and changes one (`loom.command-handler-multi-aggregate`); an optional read bound in a handler body is `T?`, dereferenced only after a null test or an `if let` (`loom.nullable-receiver`); a non-`extern` handler needs a body and an `extern` one is bodyless or holds only `requires` gates (`loom.handler-missing-body` / `loom.extern-handler-has-body`); and a handler name may not collide with another handler in the same context (`loom.duplicate-handler`, `src/language/validators/duplicates.ts`) — a `test e2e` or a page calls the operation by that name.

A routed handler returning a single-row `T?` over an aggregate (`query ByCode { c: string }  queryHandler ByCode(q: ByCode): Order?`) answers a miss as the find-absence 404 (`not_found` ProblemDetails) on all five backends, the status a `getBy` miss and a remote api call's `T?` read treat as absence ([D-ABSENCE-MODEL](../decisions/D-ABSENCE-MODEL.md)); a hit is the `<Agg>Response` at 200. A scalar `T?` return and an `extern` handler keep their value as-is. `src/ir/util/handler-contracts.ts` (`routedAbsenceAnswers404`) is the one predicate every backend's routed route reads.

A named operation, create or destroy is routed under its own name (`operation cancel()` is `POST /orders/{id}/cancel`); another address is a `route` line.

`httpStatus <Error> -> <Code>` overrides the HTTP status the RFC-7807 ProblemDetails translator emits for an exception-less operation returning that `error` variant. It only surfaces on an operation that actually returns the named error (`operation cancel(): Order or NotFound`); with no such operation it emits nothing, and the validator (`structural-checks.ts`) warns when a returned custom error has neither a stdlib default nor an `httpStatus` mapping (it would default to 500). The per-error → status map carries into every backend's error translator (`errorStatuses` in the IR; consumed by the .NET `[ProducesResponseType]`, Python `errors.py`, Java/Hono ProblemDetails emitters).

A record's fields are scalars, ids, enums, value objects and lists of them. A value object, or a list of them, rides the JSON body. A workflow `create` may also take a whole `payload`, a named union (read off its tagged `type` wire) or a list of records; a route that starts it refuses (`loom.route-param-undecodable`) an event, which a caller could otherwise forge, a union arm that no body can rebuild, a response projection, a record bound to the path, the query string or a header, and a list bound to a path placeholder.

A `GET` or `DELETE` route reads a list field of its record from one repeated query key: `ids: Order id[]` is `?ids=<a>&ids=<b>`, and a single `?ids=<a>` is a list of one. A required list that is left out answers 422, so an empty list needs an optional field (`Order id[]?`) or a method with a body.

### Reserved route addresses

Every route is served under `/api`, and the generated runtime keeps some addresses there for its own routes: `/api/auth`, `/api/files`, `/api/realtime` and the built-in aggregates' (`/api/audit_entries`, `/api/dead_letters`, `/api/access_records`). A route whose first segment is one of them, in any letter case, is refused on every target, and so is one whose leading placeholder can spell one of the addresses there (`/{a}/{b}`, `/{x}/me`, `/{scope}/events`) → `loom.route-path-reserved`. The names of the routes it answers beside `/api` (`GET /health`, `/ready`, `/metrics`, `/info`, `/openapi.json`) are refused too, and only as written: `/healthz` is free. The same holds for an aggregate whose plural gives it such an address. The routes Loom writes for a built-in aggregate stay legal when written out.

```ddd
route GET "/auth/login-history" send People.LoginHistory   // refused
route GET "/people/login-history" send People.LoginHistory // served at /api/people/login-history
```

### `send` — a route carries a request record

A route names the request **record** it carries: `route <METHOD> "<path>" send <Context>.<Record>`. The record is a `command` or `query` of that context, and its one handler catches it: the `commandHandler` / `queryHandler` whose only parameter is that record. Path placeholders, the query string (`GET` / `DELETE`) and the JSON body bind to the record's fields **by name**, so `{id}` fills the record's `id` field.

```ddd
command ShipOrder { id: Order id  carrier: string }
commandHandler ShipOrderHandler(cmd: ShipOrder) { let o = Order.get(cmd.id)  o.ship(cmd.carrier) }
query GetOrderCarrier { id: Order id  prefix: string }
queryHandler GetOrderCarrierHandler(q: GetOrderCarrier): string { let o = Order.get(q.id)  return q.prefix + o.carrier }

api SalesApi has routes(of: Sales) {
  route POST "/orders/{id}/dispatch" send Ordering.ShipOrder        // id from the path, carrier from the body
  route GET  "/orders/{id}/carrier"  send Ordering.GetOrderCarrier  // id from the path, prefix from the query string
}
```

```ts
// node — http/salesApi-routes.ts
const cmd = { id: Ids.OrderId(params.id), carrier: body.carrier };
// …
const q = { id: Ids.OrderId(params.id), prefix: queryParams.prefix };
```

The route is refused when:
- the context declares no `command` / `query` record of that name (`loom.route-send-record`);
- a path placeholder names no field of the record (`loom.route-send-placeholder`);
- no handler, or more than one, takes the record (`loom.route-send-handler`).

A workflow whose `create` takes its parameters positionally catches an implicit `Start<W>` record built from them. A route sends it at the workflow's command route path, which the workflow's command route answers; `routes` writes it for every such workflow:

```ddd
workflow Ship { orderId: Order id  create(orderId: Order id) { orderId := orderId } }
route POST "/workflows/ship" send Ordering.StartShip
```

A workflow whose `create` takes one declared `command` record (`create(c: FileClaim)`) is started the same way: `route POST "/workflows/claim_handling" send Claims.FileClaim`. The body is the record itself, flat: its fields, with no `c` key around them.

A route at any other path to a record a workflow `create` catches starts that workflow: the route builds the record, runs the create through the record's `dispatch<Record>` (the same entry a workflow `send` of the record runs), and answers the create's declared result at 200 (an expected failure at its error status), else 204.  A `test e2e` calls the route by its operation (`LedgerApi.startTab(…)`).  The reference backend renders it; a frozen backend refuses it (`loom.target-frozen-unsupported`).

```ddd
command OpenTab { acct: Account id, n: int }
workflow Tab { create(cmd: OpenTab): int { send Credit { acct: cmd.acct, n: cmd.n }  return cmd.n * 10 } }

api BankApi has routes(of: Bank) { route POST "/tabs" send Ledger.OpenTab }
```

```ts
// a/routes.ts
const cmd = { acct: Ids.AccountId(body.acct), n: body.n };
const result = await dispatchOpenTab(work, cmd);
return httpCtx.json(result as unknown, 200);

// <context>/<workflow>.workflow.ts — the create's body, on the caller's `work`
export async function dispatchOpenTab(work: Work<StoreCaller>, record: { acct: Ids.AccountId; n: number }): Promise<unknown> {
  const cmd = record;
  …
  return workflowResult;
}
```

An optional **binding block** after the record takes named fields from elsewhere in the request, so the record stays free of HTTP — the shape of a webhook, which must check a signature over the exact bytes it was sent:

```ddd
command StripeEvent { payload: bytes(max: 64)  signature: string }
commandHandler ReceiveHook(cmd: StripeEvent): Delivery id or InvalidSignature extern requires true;

api BillingApi has routes(of: Billing) {
  httpStatus InvalidSignature -> 401
  route POST "/hooks/stripe" send Billing.StripeEvent { payload: raw body, signature: header "Stripe-Signature" }
}
```

- `raw body` binds a [`bytes(max: N)`](04-type-system.md#byte-strings--bytesmax-n) field to the whole request body, any media type (`application/octet-stream` in the contract). The route reads at most `N` bytes and answers **413** past them, before the handler runs. A request has one body, so at most one field takes it, the method carries a body (POST, PUT, PATCH), and no other field may ride a JSON body beside it — bind it to a header or a path placeholder instead.
- `header "…"` binds a `string` field (`string?` when the header may be absent) to one request header (`in: header` in the contract). A header-only block leaves the other fields on the JSON body. A header the runtime reads or writes itself is refused, in any spelling: `Authorization`, `Cookie`, `Set-Cookie`, `Content-Type`, `Content-Length`, `Content-Disposition`, `traceparent`, `tracestate`, `Idempotency-Key`, `x-tenant-context`, `x-access-reason` and the runtime's own `x-…` headers. There is no `cookie` source.

- `query "…"`, `path "…"` and `form "…"` bind a field to a query parameter, a path placeholder or a field of a form body under that wire name, which may differ from the field's own (a legacy URL or form keeps its names, the record keeps its own). Each carries one text value: a scalar, an id or an enum, optional only on a query or form value. `path "c"` names a placeholder `{c}` of the route path.
- `part "…"` binds a `bytes(max: N)` or `string` field to a part of a `multipart/form-data` body; a `bytes` part past its maximum answers **413**. A form body is `application/x-www-form-urlencoded`, or `multipart/form-data` once a field is a `part`. A form or part needs a method with a body, and no other field may ride JSON beside it.

A route reads what it declares and refuses the rest: a query key or a JSON field, at any depth, that neither the record nor the runtime's paging declares answers **422** and names the key and the accepted ones.

```ts
// GET /api/orders?status=open, on a list with no such parameter
{ "status": 422, "errors": [{ "pointer": "/status", "message": "status is unknown; accepted: page, pageSize, sort, dir",
  "code": "field.unknown", "params": { "field": "status", "accepted": ["page", "pageSize", "sort", "dir"] } }] }
```

A field the record has but the route does not write (`id`, `rowVersion`, a `protected` or `stamped` field), as in a row read and sent back whole, is refused as `field.read-only`: "id cannot be set here". An `internal`, `secret` or masked field is not confirmed to exist: it is refused as an unknown one.

To filter on the server, declare the parameter: a `query` record with a `status` field and a handler that uses it. A route with a `raw body`, `form` or `part` binding ignores an extra key, because a foreign client dictates that format, and events and stored rows are not checked. The frozen backends ignore extra keys everywhere ([RS-50](../conformance-semantics.md)).

`part` and `raw body` are for wire formats a foreign client dictates (a webhook, a legacy form post). An app stores and serves its own files with [`File`](04-type-system.md) and `/files`.

```ddd
route GET  "/search"     send Shop.Search { text: query "q", page: query "p" }
route GET  "/lookup/{c}" send Shop.Lookup { code: path "c", lang: query "hl" }
route POST "/signup"     send Crm.Signup  { email: form "e_mail", age: form "age" }
route POST "/upload"     send Crm.Upload  { cv: part "cv", caption: form "caption" }
```

Each named field must be on the record and bound once; a mismatch is `loom.route-send-binding`. A `requires true` route answers an anonymous caller, so the handler is the one that checks the signature before it keeps anything.

::: tabs backend
== node
```ts
// <api>/routes.ts
request: { headers: z.object({ "stripe-signature": z.string() }), body: { content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } }, required: true } },
// …
const headers = c.req.valid("header");
const rawBody = await readRawBody(c, 64);
const cmd = { payload: rawBody, signature: headers["stripe-signature"] };

// route GET "/lookup/{c}" send Shop.Lookup { code: path "c", lang: query "hl" }
request: { params: z.object({ c: z.string() }), query: z.object({ hl: z.string() }) },
const q = { code: params.c, lang: queryParams.hl };

// route POST "/upload" send Crm.Upload { cv: part "cv", caption: form "caption" }
request: { body: { content: { "multipart/form-data": { schema: z.object({ cv: z.custom<File>((v) => v instanceof File).openapi({ type: "string", format: "binary" }), caption: z.string() }) } }, required: true } },
const form = c.req.valid("form");
const cmd = { cv: await readPart(form.cv, 16), caption: form.caption };
```
::: end

The binding block renders on the reference backend only: a frozen backend refuses it (`loom.target-frozen-unsupported`).

A signed webhook is written with these pieces: an `extern` `commandHandler` in a context without `has multitenancy` asks a [port](21-externs.md#port-and-adapter) `read verify(payload, signature)` whether the signature holds, and emits one event; the adapter holds the signing secret. A reaction `on(…)` then picks the tenant and does the work inside `with currentTenant = … { }`.

### `reply` — the wire form of the answer

A route answers its handler's result as JSON. A `reply { … }` block after the request block lays fields of the declared result record elsewhere on the response, mirroring the request block, so the handler stays free of HTTP and returns a typed record:

```ddd
response OrdersCsv { content: string  name: string }
queryHandler ExportOrders(q: ExportOrders): OrdersCsv { … }
response Counted { total: int  note: string }

api SalesApi {
  route GET "/orders.csv"   send Sales.ExportOrders reply { content: raw body "text/csv", name: attachment }
  route GET "/orders/count" send Sales.CountOrders  reply { total: header "X-Total-Count" }
}
```

- `raw body "<type/subtype>"` makes a `string` field (sent as UTF-8, `; charset=utf-8` added) or a `bytes(max: N)` field the whole body with that media type. At most one field, and every other field is then bound too: no JSON is left to carry it.
- `header "…"` sends a scalar, id or enum field as a response header; a header the runtime writes itself (`Set-Cookie`, `Content-Type`, `Content-Disposition`, …) is refused. An absent optional field sends no header.
- `attachment` names the download: `Content-Disposition: attachment; filename="…"` from a `string` field.
- The fields a block leaves unbound ride a JSON body, unless a field is the raw body.

The handler must return a declared `response` or `payload` record; a mismatch is `loom.route-reply`. The success status stays the one `httpStatus` keys by the sent record. The reference OpenAPI document declares the media type and the response headers.

::: tabs backend
== node
```ts
// <api>/routes.ts
responses: { 200: { description: "OK", headers: z.object({ "Content-Disposition": z.string() }), content: { "text/csv": { schema: z.string() } } } },
// …
const result = await dispatchExportOrders(work, q);
return answerReplyBody(c, result, 200, { field: "content", mediaType: "text/csv", bytes: false, headers: [], attachment: "name" });
```
::: end

The reply block renders on the reference backend only: a frozen backend refuses it (`loom.target-frozen-unsupported`).

### Redirects and origins

There is no redirect kind. A redirect is a success status the api keys by the record the route sends, `httpStatus <Record> -> 301 | 302 | 303 | 307 | 308`, and the route's reply names the target in a `header "Location"` binding. A redirect carries no body, so every field of the result record is a header. The deployable lists the origins a Location may point at beyond its own:

```ddd
response Target { url: string }
queryHandler Go(q: Go): Target { return Target { url: "/landing/" + q.code } }

api LinksApi {
  httpStatus Go -> 302
  route GET "/s/{code}" send Links.Go reply { url: header "Location" }
}
deployable web { … serves: LinksApi  origins: ["https://shop.example"] }
```

A Location is allowed when it is a same-origin path (`/landing/abc`, never `//host`), the server's own origin, or one of `origins:` (each `http(s)://host[:port]`, `loom.deployable-origin`). The route checks it when it answers: any other target answers **500** `problem.redirect-not-allowed`, so a stored link that points elsewhere is never an open redirect. The conformance suite checks every redirect it receives the same way, whatever stack answered it. A 3xx with no `Location` binding is `loom.api-status-command-code`; 304 is not a route status (caching is the runtime's ETag).

::: tabs backend
== node
```ts
// <api>/routes.ts
responses: { 302: { description: "Found", headers: z.object({ "Location": z.string() }) } },
// …
return answerReplyRedirect(c, result, 302, { origins: ["https://shop.example"], headers: [["url", "location"]] });
```
::: end

#### The dispatch entry

A handler that is the one catcher of its record is reached through one generated dispatch entry per backend. The route builds the record and calls it, and any other in-process caller calls the same entry:

| backend | entry for `ShipOrder` | route call |
|---|---|---|
| node | `dispatchShipOrder(work, record)` in `<api>/routes.ts` | `await dispatchShipOrder(work, cmd)` |
| .NET | the Mediator request `ShipOrderHandlerCommand`, fields in record order | `await _mediator.Send(new ShipOrderHandlerCommand(new OrderId(id), body.Carrier))` |
| java | `OrderingMessageRouter.dispatch(ShipOrder command)` on a `@Service` bean, with `record ShipOrder(OrderId id, String carrier)` | `orderingMessageRouter.dispatch(new ShipOrder(new OrderId(id), body.carrier()))` |
| python | `dispatch_ship_order(session, record, current_user=None)` with `@dataclass(frozen=True) class ShipOrder` in the handler module | `await dispatch_ship_order(session, ShipOrder(id=OrderId(id), carrier=body.carrier))` |
| elixir | `D.Ordering.Dispatch.ship_order(record, current_user \\ nil)`, the record as its string-keyed wire map | `respond(conn, D.Ordering.Dispatch.ship_order(params))` |

On node the entry exists for a routed handler. A handler whose result is an expected failure (`T or E`), an `extern` handler, and a `paged` query handler keep their route-local call.

### `serves:` and the OpenAPI document

`serves: OrdersApi` on a backend deployable mounts that api's explicit routes and pins its contract identity. It does **not** gate the spec document: every backend publishes its own OpenAPI 3.1 spec at `GET /openapi.json` whether or not a `serves:` clause exists (Hono `app.doc`, Swashbuckle with the document name pinned to `/openapi.json`, FastAPI, springdoc's `api-docs.path`, and a Phoenix `OpenapiController`). Python and Java additionally serve a Swagger UI (`/docs`, `springdoc.swagger-ui`), both gated by `OPENAPI_UI`.

A deployable mounts an api's routes only if it `serves:` that api — hosting a context never mounts its routes on its own. Every route of an api carries the api's name as its OpenAPI tag, and declares exactly the error statuses its handler can answer: `400` and `415` where it reads a JSON body, `404` where its body loads a row, `403` where a `requires` gate guards it, `409` where it reads `If-Match`, refuses an operation in the wrong state or deletes a referenced row, `422` where it parses a request part or runs a command. A route that takes no parameter (`operation confirm()`) reads no body and accepts any request, whatever its content type.

A deployable must host what it serves. Serving an api with a route to a context that is not in the deployable's `contexts:` is refused with **`loom.serves-context-unhosted`**, whether the route is written out or comes from `routes(of: …)`: it would not be mounted. So one api belongs to one deployable. A subdomain whose contexts run in two deployables is written as two subdomains, with an api each:

```ddd
subdomain Sales    { context Ordering has handlers { … } }
subdomain Delivery { context Shipping has handlers { … } }
api OrdersApi   has routes(of: Sales)
api ShippingApi has routes(of: Delivery)
deployable ordersSvc { platform: node  contexts: [Ordering]  serves: OrdersApi    … }  // ok
deployable shipSvc   { platform: node  contexts: [Shipping]  serves: ShippingApi  … }  // ok
deployable billing   { platform: node  contexts: [Invoicing] serves: OrdersApi    … }  // loom.serves-context-unhosted
```

A context with aggregates, workflows, projections, handlers or domain services that no backend deployable lists in `contexts:` is not generated at all: no tables, no routes, no code. The build warns (`loom.hosted-nowhere`). A context of types alone needs no host.

A ui renders a form only where the server it targets serves what the form reads: a `<X> id` field's picker lists X with `GET /<x>`, so a form over an unrouted list is `loom.ui-aggregate-unserved`.

A deployable mounts each method and path once. Two routes it serves with the same method and path (path parameters compare by position) are refused with **`loom.serves-route-duplicate`**, one diagnostic per pair of apis naming every shared route; serving two apis that scaffold the same subdomain is the usual way to get there:

```ddd
api A has routes(of: Sales)
api B has routes(of: Sales)
deployable ordersSvc { platform: node  contexts: [Ordering]  serves: [A, B]  … }  // loom.serves-route-duplicate
```

The served document names an operation by the handler its route reaches, so two routes of one deployable at different paths cannot reach the same handler: that is refused with **`loom.route-operation-duplicate`**. A workflow's own route is named by the record its `create` catches (`startTwice`), so a routed handler called `StartTwice` is refused with the same code. The same start may still be sent from a route of its own at another path, where it is named by the workflow, so a workflow called like its own command cannot have both routes. Give the second route its own handler, or keep one of the two:

```ddd
api OrdersApi has routes(of: Sales) {
  route POST "/settle/{id}" send Sales.SettleOrder   // loom.route-operation-duplicate
}
```

An `api` that **no** backend deployable lists in `serves:` is dead — nothing mounts its routes or pins its contract — and raises the warning **`loom.api-unserved`** naming the api and the backends that could serve it. It stays quiet for a system with no deployables at all (a domain-only model), and for an api a `resource { kind: api, use: … }` binds, which already fails with `loom.resource-api-unserved`.

On `platform: node`, `/openapi.json`, `/metrics` and `/info` answer only with the scrape token (`Authorization: Bearer $SCRAPE_TOKEN`, 401 otherwise, and always 401 when the variable is unset). `/health` and `/ready` are anonymous.

### Request dedupe (`Idempotency-Key`)

On `platform: node`, every command a deployable with a database serves is deduped when the request carries an `Idempotency-Key` header; no declaration is needed.

| Repeat of a key | Answer |
| --- | --- |
| the same request | the first status and body; nothing runs again |
| a different method, path, query or body | 422 |
| another caller | 403 `problem.request-key-taken` |
| while the first is still running, however long that takes | 409 `problem.request-running` |

A request without the header runs as usual. A 5xx or a 429 answer releases the key, so a retry runs again. Keys are kept at least 24 hours. A running request renews its hold on the key; if its process dies, a retry takes the key over after 30 seconds. A request at `repeatable read` or `serializable` does not renew: one that runs longer than 30 seconds can lose the key to a retry; it is then rolled back, so the change is made once.

On `platform: node` a keyed request and its stored answer commit together: the request runs in one transaction that also writes the answer, so a process that dies leaves both, or neither, and a retry runs once. The transaction runs at the isolation level the handler or workflow declares, and the events the request raised in process go out after the commit. A transaction the database refused answers [409 `problem.concurrent-write`](13-workflows.md#two-requests-that-change-the-same-rows) and releases the key, so a retry with the same key runs again: that 409 is not stored under the key, and every other 409 is. A `rateLimited` entry takes its count first, outside that transaction, so a request that fails keeps its count and no counter row stays locked while the body runs. On a deployable that keeps state in several databases, this covers the writes to the database that holds the keys. Because the result is stored, a command whose result carries a `sensitive(…)` field is refused (`loom.command-sensitive-result`): return the id and let the caller read the record. A frozen backend keeps the store only where another deployable calls its api.

### Request refusals

A request with defects at two stages answers the earlier one. The body is `application/problem+json` with a stable `code`; an api's `httpStatus` mapping retargets the statuses that come from a stdlib error.

| Stage | Refusal | Status | `title` | `errors[]` |
| --- | --- | --- | --- | --- |
| transport | no such route / wrong verb | 404 / 405 | reason phrase | — |
| transport | not `application/json` | 415 | Unsupported Media Type | — |
| transport | malformed JSON, malformed `If-Match` | 400 | Bad Request | — |
| schema | a field of the wrong type, out of range, missing, or breaking a request-only rule | 422 | Validation failed | one per field |
| authorize | no credentials / `requires` | 401 / 403 | Unauthorized / Forbidden | — |
| load | row absent or outside the read scope | 404 | Not Found | — |
| state gate | `when` | 409 | Disallowed | — |
| domain | `precondition`, value object, an `invariant` a create or an update breaks | 422 | Unprocessable Entity | the named rule |
| domain | an aggregate `invariant` an operation body breaks | 500 | Internal Server Error | — |
| persist | stale version, unique key | 409 | Conflict | — |
| persist | dangling `X id` | 422 | Unprocessable Entity | — |

A missing required field reads `"<field> is required"`, and a malformed `X id` inside well-formed JSON is a 422 at its pointer with `Expected UUID.`. A numeric field accepts only a JSON number and a `money` field only a string.

```ddd
operation resize(n: int) { precondition n > 0 }
```

```text
POST /api/orders/{id}/resize  {"n": "2"}
{ "title": "Validation failed", "status": 422, "detail": "One or more fields are invalid.",
  "errors": [{ "pointer": "/n", … }] }
```

## `storage`

```
Storage:     'storage' name=LooseName '{' ('type' ':' StorageType) ('instance' ':' …)? ('connection' ':' ConnectionSource)? ('config' ':' '{' … '}')? '}'
StorageType: ID      // a registered sourceType, checked by the validator
```

A `storage` is a **physical store or service** — a typed, reusable slot (one postgres can back several deployables). `type:` names a registered sourceType (`postgres`, `mysql`, `sqlite`, `inMemory`, `redis`, `kafka`, `s3`, `localDisk`, `rabbitmq`, `restApi`, `smtp`, `ses`, `sendgrid`, plus any plugin-registered one); any other name is **`loom.storage-type-unknown`**, which lists the known types; the `config { k: v }` map carries vendor parameters validated per sourceType against the registry's config schema (`src/util/source-types.ts`): an unknown key is a warning, a wrong-typed value is an error, a missing required key (e.g. `s3` needs `bucket`) is an error.

```ddd
storage primarySql { type: postgres }
storage blobs      { type: s3, config: { bucket: "app-files", region: "eu-central-1" } }
```

Each `storage` whose type needs a dev backing service becomes a **compose sidecar** (`renderStorageSidecars`, `src/system/index.ts`). The relational stores instead share the single stack `db` postgres service (see [Systems & topology](02-systems-and-topology.md)):

| storage type | sidecar | when |
|---|---|---|
| `s3` | `cgr.dev/chainguard/minio:latest` + a named data volume | always |
| `smtp` | `axllent/mailpit:latest` (SMTP :1025, web inbox :8025) | always — `ses` / `sendgrid` are SaaS, no sidecar |
| `redis` | `valkey/valkey:8-alpine` with `--requirepass` | only when it backs a `channelSource` a deployable wires; a cache-only redis emits nothing |
| `rabbitmq` | `rabbitmq:4-management-alpine` + a mounted `broker-init/` definitions file (vhost + per-deployable user) | when wired as a channel transport; an unwired one falls back to plain `rabbitmq:3-management` |
| `kafka` | `apache/kafka:4.1.0`, single-node KRaft, SASL/PLAIN on the client listener | only when wired as a channel transport |
| `localDisk` | none — the object store is a directory in the container (`<RESOURCE>_URL_DIR`) | — |
| everything else | none | — |

```yaml
# docker-compose.yml — an s3 storage and an smtp storage, from `generate system`
  blobs:
    image: cgr.dev/chainguard/minio:latest
    command: server /data --console-address ":9001"
    environment:
      MINIO_ROOT_USER: minioadmin
      MINIO_ROOT_PASSWORD: minioadmin
    volumes:
      - blobs-data:/data
  mailer:
    image: axllent/mailpit:latest
    environment:
      MP_SMTP_AUTH_ACCEPT_ANY: 1
      MP_SMTP_AUTH_ALLOW_INSECURE: 1
volumes:
  pgdata: {}
  blobs-data: {}
```

> **Generator support is narrower than the registry.** Only `postgres` / `inMemory` have full backend codegen, plus `s3` and `localDisk` (object-store clients), `rabbitmq` and `kafka` (queue / channel transports), `redis` (broadcast channel transport), `restApi` (http api client) and `smtp` / `ses` / `sendgrid` (mailer clients). `mysql` / `sqlite` bind the relational kinds in the registry, but every shipped SQL emitter targets Postgres — a `state` binding on either still generates Postgres wiring. Channel transports are `inMemory` / `redis` / `rabbitmq` / `kafka` only (`CHANNEL_COMPATIBILITY` in `src/util/channels.ts`).

### Connection sources

```
ConnectionSource: service(ID) | env(STRING) | secret(ID) | literal(STRING)
```

A `storage` may pin **where its connection string comes from** with `connection:` — a compose service handle, an env var, a named secret, or an inline literal:

```ddd
storage primarySql { type: postgres, connection: env("DATABASE_URL") }
```

The four forms lower to a `ConnectionSourceIR` (`kind: service | env | secret | literal`) on the storage, but no backend emitter consumes it: the generated compose env uses the per-deployable derived `DATABASE_URL` shown in [Systems & topology](02-systems-and-topology.md), and the k8s/Helm secret wiring is derived from the compose service host. A model that declares the clause is therefore refused with **`loom.reserved-not-emitted`** (an error from both `ddd parse` and `ddd generate system`) rather than built with a connection source it would ignore.

## `resource`

```
Resource:       'resource' name=LooseName '{' ('for' ':' [BoundedContext])? ('kind' ':' ResourceKind)?
                    ('use' ':' [ResourceTarget])? … ('index' ':' '[' IndexSpec+ ']')? ('config' ':' '{' … '}')? '}'
ResourceKind: state | eventLog | cache | objectStore | queue | api | mailer
IndexSpec:      entity=ID '.' ( columns+=LooseName | '(' columns+=LooseName (',' columns+=LooseName)* ')' )
```

`use:` resolves to a `ResourceTarget` — a `storage`, **or an `api` declared in this same system** (the typed in-system client, below).

A `resource` is the **configured binding**: it says context `for:` needs data of role `kind:`, served by storage `use:`. A backend deployable lists the resources it wires under `resources:`.

```ddd
resource ordersState {
  for: Orders
  kind: state
  use: primarySql
  schema: "orders"            // relational-only: postgres schema namespace
  isolationLevel: serializable
}
```

### The kind ↔ storage matrix

`checkResource` rejects a `kind` on a storage whose `type` can't serve it (`loom.resource-kind-storage-mismatch`, raised in `src/language/validators/resource.ts`; the text is in the `loom.*` catalog). The matrix (from the sourceType registry):

| kind | role | compatible storage types |
|---|---|---|
| `state` | primary state store | postgres, mysql, sqlite, inMemory |
| `eventLog` | event stream | postgres, mysql, sqlite, inMemory, kafka |
| `cache` | derived cache | redis, inMemory |
| `objectStore` | blob storage | s3, localDisk |
| `queue` | message queue | rabbitmq |
| `api` | external HTTP API | restApi |
| `mailer` | outbound email | smtp, ses, sendgrid |

```ddd
resource bad { for: Orders, kind: state, use: blobs }
// error  resource 'bad' kind 'state' is incompatible with storage 'blobs'
//        of type 's3'.  kind 'state' requires a storage of type
//        inMemory, mysql, postgres, or sqlite.
```

A deployable keeps state in one database per Postgres storage its `state` and `eventLog` resources bind, and each context lives in exactly one of them: the database of its `kind: state` resource, else the deployable's first. A context's own database resources bind one storage, and a second storage of any other type is refused (`loom.resource-multiple-storages`). A transaction never spans two databases: each context's code runs on its own database's connection, and an event reaches a context of another database through that database's outbox relay. On node, each database runs the seed data of its own contexts and keeps its own seed marker, on either persistence (under `persistence: mikroorm` each database has its own MikroORM); a projection reading a sibling context of another database is two queries and a merge, through the read port generated in that sibling's folder ([`auth.md`](../auth.md)); a workflow `send` into another database is refused under `persistence: mikroorm` (`loom.resource-several-databases-unsupported`); a frozen target refuses a second database (`loom.target-frozen-unsupported`).

Moving a context between two databases of one deployable is refused (`loom.migration-context-changes-database`): add a new context in the target database, copy the rows, and drop the old one later. Each context has its own migration chain under `migrations/contexts/<Context>/`, and each deployable one for its system tables under `migrations/deployables/<deployable>/`. On `platform: node` those system tables (`__outbox`, `__inbox`, …) and the migration ledger live in a schema named after the deployable, so several deployables can share one database.

### The knobs and their guards

Each optional knob is gated to the kinds / storage types where it's meaningful (all `checkResource`):

| knob | meaning | guard |
|---|---|---|
| `schema` | the database schema of everything the context stores, its event log included; the context's name when omitted | `kind: state`, relational storage only |
| `keyPrefix` | key-value namespace | redis / inMemory only |
| `ttl` | cache expiry, a duration literal (`60s`, `5m`, `1h`, `1d`) | `kind: cache` only |
| `isolationLevel` | `readUncommitted` … `serializable` | relational, `kind: state` |
| `readonly` | read-only binding | — |
| `rowSecurity` | `on` \| `off`: the database itself keeps the context's rows to their tenant ([tenancy.md](../tenancy.md#row-level-security--rowsecurity-on)) | `kind: state`, postgres only; `on` needs a context with tenant data (`loom.tenancy-row-security-no-tenant`) |
| `shape` | per-aggregate saving shape, `{ Cart: document }` — [below](#per-aggregate-layout-shape-and-inheritanceusing) | `kind: state` only |
| `inheritanceUsing` | per-aggregate inheritance table layout, `{ Party: ownTable }` | `kind: state` only |
| `index` | manual performance indexes, `[Entity.col, Entity.(a, b)]` | `kind: state` only (`loom.resource-index-non-state`); unknown entity / column is `loom.resource-index-unknown-entity` / `-unknown-column`; a field with no column of its own is `-no-column` |
| `config` | vendor parameters, validated against the sourceType's config schema | per sourceType (`loom.config-key-unknown`, …) |

> **Removed.** There is no `snapshot` or `replica` resource kind and no `every` / `retain` knob: each is a compile error (`loom.removed-resource-kind` / `loom.removed-resource-knob`). A unitless `ttl: 60` is the same error; write `ttl: 60s`.
>
> **Not realized on any backend.** The `readonly` knob parses and type-checks but no emitter reads it. It is refused as `loom.target-unsupported#resource-knob-unrealized` rather than accepted as a no-op.
>
> `kind: cache` (with `ttl` / `keyPrefix`) is the by-id read cache — [resources.md → The by-id read cache](../resources.md#the-by-id-read-cache--kind-cache).

A deployable that hosts a context on the database a cache is filled from lists the cache resource too, so that its writes evict, or it is refused (`loom.cache-writer-not-evicting`). An `inMemory` cache is listed by one deployable only (`loom.cache-in-memory-shared`); it holds a bounded number of entries and runs no timers.

### Per-aggregate layout: `shape` and `inheritanceUsing`

How an aggregate is laid out in storage is a storage fact, so it is written on the context's `kind: state` binding and never on the aggregate header. Both knobs are maps from an aggregate of the bound context to its layout:

```ddd
context Shopping {
  aggregate Customer has crud { name: string }                     // relational (the default)
  aggregate Cart has crud { status: string  contains items: CartItem[]  entity CartItem { sku: string } }
  aggregate Ledger persistedAs: eventLog { … }                         // event sourcing stays on the header
  abstract aggregate Payment { amount: decimal }
  aggregate CardPayment extends Payment has crud { last4: string }
}

resource shopState {
  for: Shopping, kind: state, use: primary,
  shape: { Cart: document },                                           // relational | embedded | document
  inheritanceUsing: { Payment: ownTable, CardPayment: ownTable }       // sharedTable | ownTable
}
```

- A `shape` value is `relational` (table-per-entity, the default), `embedded` (queryable root row, contained parts folded into JSONB columns) or `document` (the whole aggregate as one `(id, data, version)` JSONB row). An aggregate the map does not name is relational. An `inheritanceUsing` value is `sharedTable` (TPH) or `ownTable` (TPC); see [chapter 8](08-inheritance-and-polymorphism.md#inheritanceusing---the-storage-strategy).
- An entry names an aggregate of the bound context (`loom.resource-layout-unknown-aggregate`), once (`loom.resource-layout-duplicate`), on a `kind: state` binding (`loom.resource-layout-not-state`).
- An entry never names a `persistedAs: eventLog` aggregate: an event log is a stream with no table layout to choose, so the entry is `loom.resource-layout-on-event-sourced`.
- A refusal a layout causes (`loom.saving-shape-unsupported`, `loom.tph-backend-unsupported`, `loom.es-tph-forced-own-table`) points at the binding's entry.
- The layout can change the API. A `document` or `embedded` aggregate's list read answers a bare array, where a relational one answers the `paged` envelope ([payloads → the implicit list read](../payloads.md#the-implicit-list-read-follows-the-bindings-shape)).
- The old spellings — `aggregate Cart shape: document { … }`, `abstract aggregate Payment inheritanceUsing: ownTable { … }` and a bare `shape: document` on a binding — are refused (`loom.removed-aggregate-layout-header`, `loom.removed-binding-shape-scalar`). `node scripts/codemod-binding-layout.mjs <files…>` rewrites them: it removes each header clause and adds it to the context's `kind: state` binding (adding the binding when the source has none).

### Column names

A field is stored in a column named after it, in snake case. A field that holds the id of another row (`X id`) is `<name>_id`, with a trailing `Id` of the field name dropped, so `customer: Customer id` and `customerId: Customer id` are both `customer_id`. A value object is one column per member (`price_amount`), and a member that holds an id follows the same rule. A frozen backend keeps the field's name alone (`customer`).

```ddd
aggregate Order is optimisticallyConcurrent, has crud { customer: Customer id  placedAt: datetime }
```

```sql
CREATE TABLE "sales"."orders" (
  "id" UUID NOT NULL,
  "customer_id" UUID NOT NULL,
  "placed_at" TIMESTAMPTZ NOT NULL,
```

Two members on one column are refused, a field beside a column no field declares included (a part's key to its owner, the tenant of a workflow run):

```ddd
aggregate Order is optimisticallyConcurrent, has crud { customer: Customer id  customerId: string }
```

```text
error loom.column-name-collision: aggregate 'Order': 'customer' and 'customerId' are both stored in column 'customer_id' of 'orders' — …
```

### Reserved table names

Table names starting with `_` belong to the generated runtime — its outbox, inbox, timer, migration, seed and idempotency tables. On `platform: node` they carry a `__` prefix and live in a schema named after the deployable (`"api"."__outbox"`), apart from the context's own tables; a frozen backend keeps `_outbox`, `_inbox` and the rest unqualified in `public` ([system tables](../migrations.md#system-tables)). A declaration whose derived table would start with `_` is refused as `loom.persisted-table-reserved`.

```ddd
context Billing {
  aggregate _Ledger is optimisticallyConcurrent, has crud { label: string }   // table `_ledgers`
}
```

```text
error loom.persisted-table-reserved: context 'Billing': aggregate '_Ledger' persists to table '_ledgers', and table names starting with '_' are reserved for the tables the generated runtime owns (outbox, inbox, timers, migration and seed ledgers). Rename the declaration so its name does not start with '_'.
```

### Manual indexes

An index is infrastructure, not a domain fact, so it lives on the binding and names its entity explicitly (an aggregate **or** one of its contained parts — each has its own table). Always non-unique: uniqueness is the domain `unique (...)` invariant ([Invariants](07-invariants-derived-functions.md)).

```ddd
resource ordersState {
  for: Orders, kind: state, use: primary, schema: "orders"
  index: [Order.code, Order.(status, code)]
}
```

```sql
-- orders-svc/migrations/contexts/Orders/20260101000000_orders_initial.sql
CREATE INDEX "orders_code_idx" ON "orders"."orders" ("code");
CREATE INDEX "orders_status_code_idx" ON "orders"."orders" ("status", "code");
```

`Order.search(code, note)` indexes the words of string fields together, for a [word search](10-repositories-and-queries.md#word-search--matches) over the same fields in the same order; a field that is not a string is `loom.resource-index-not-text`.

An entry goes on the table that holds the field. A subtype of a `sharedTable` hierarchy is indexed on the shared table, and a field of an `ownTable` abstract base on each concrete subtype's table. An entry no table column can carry is `loom.resource-index-no-column`: a field of an aggregate stored as an event stream or a JSON document, of a part folded into an `embedded` root, or a value object or collection that a relational table spreads over several columns or a child table.

### `use: <Api>` — the typed in-system client

Bind an `api` instead of a `storage` on a `kind: api` resource and the caller gets a **typed** client for a sibling deployable — named operations, derived request/response types, and a compose address derived from the servers' service slug + port (no `baseUrl` is authored). Binding an api on any other kind is `loom.resource-api-target-kind`; the api must be served by exactly one backend deployable (`loom.resource-api-unserved` / `loom.resource-api-ambiguous-server`), and a deployable may not wire a resource pointing at an api it serves itself (`loom.resource-api-self-call` — call the context in-process). Every backend emits the typed client; the untyped `get` / `post` verbs over a `storage restApi` binding are the escape hatch for an api Loom does not own.

```ddd
resource orders { for: Shipping, kind: api, use: OrdersApi }
```

```python
# ship-svc/app/resources/api_clients.py — generated typed client
_orders_base_url = os.environ.get("ORDERS_URL", "http://localhost:3000")

async def orders_create_order(body: object) -> OrderCreated:
    async with httpx.AsyncClient(base_url=_orders_base_url) as client:
        res = await client.request("POST", "/api/orders", json=body)
```

```yaml
# docker-compose.yml — the address is derived, and startup ordered after the callee
  ship-svc:
    environment:
      ORDERS_URL: "http://orders-svc:3000"
    depends_on:
      orders-svc: { condition: service_healthy }
```

### `File` fields need an object store

The `File` primitive is [chapter 4](04-type-system.md#file--a-stored-object-reference); the binding it needs is here. A deployable hosting a `File`-bearing aggregate must wire a `kind: objectStore` resource or it is `loom.file-field-needs-object-storage`. With one wired, the backend emits the store client plus the root-mounted upload/download routes:

```ts
// orders-svc/host/app.ts
app.post("/api/files", async (c) => { /* multipart → ordersFiles$putBytes(key, bytes, contentType) */ });
app.get("/api/files/:key", async (c) => { /* → ordersFiles$getBytes(key) */ });

// orders-svc/resources/localDisk.ts — the `type: localDisk` client
export const ordersFilesDir = process.env.ORDERS_FILES_URL_DIR ?? path.join(process.cwd(), "data", "ordersFiles");
```

The `state` resource above drives the schema-migration owner and the connection wiring for its backend; the `objectStore` / `queue` / `api` / `mailer` kinds are *consumed* from workflow bodies via an ambient handle and a closed per-kind verb vocabulary (`files.put(…)`, `jobs.enqueue(…)`, `api.get(…)`, `mail.send(to, subject, body)`) — that surface is documented in [`../resources.md`](../resources.md) ("Consuming a resource from a workflow"); see also [Workflows](13-workflows.md).

### The `docs/resources.md` artefact

`generate system` emits a derived routing table — every resource's context → storage mapping, then what each storage is used by, through a `resource` or a `channelSource`:

```md
### ordersSvc — `platform: node`

| Context | Kind | Resource | Storage | Storage type | Schema |
| --- | --- | --- | --- | --- | --- |
| Orders | mailer | mail | mailer | smtp | n/a |
| Orders | objectStore | ordersFiles | uploads | localDisk | n/a |
| Orders | state | ordersState | primary | postgres | orders |

## Per storage

| Storage | Type | Used by |
| --- | --- | --- |
| primary | postgres | ordersSvc → Orders (state); shipSvc → Shipping (state) |
| bus | rabbitmq | ordersSvc → Orders.Lifecycle (channel); shipSvc → Orders.Lifecycle (channel) |
| scratch | redis | _unused_ |
```

### The `docs/tables.md` artefact

Beside it stands the list of every table the migrations of a `node` deployable make, and whose rows it holds: `tenant`, `mixed` (a tenant's or nobody's) or `none`. Where a context says `rowSecurity`, it also shows which tables are under policies:

```md
## api

| Table | Context | Class | Part of | Row-level security |
| --- | --- | --- | --- | --- |
| `api.__outbox` | _the app itself_ | mixed |  | on |
| `accounts.org` | Accounts | none |  | — |
| `invoicing.invoices` | Invoicing | tenant |  | on |
| `invoicing.lines` | Invoicing | tenant | `invoices` | on |
```

## `channel` & `channelSource`

```
Channel:       'channel' name=ID '{' ('carries' ':' [EventDecl]+) ('delivery' ':' …)? ('retention' ':' …) ('key' ':' …)? '}'
ChannelSource: 'channelSource' name=LooseName '{' ('for' ':' channel=[Channel]) ('use' ':' [Storage])? '}'
ChannelDelivery:  broadcast | queue
ChannelRetention: ephemeral | log | work
```

A `channel` (declared *inside a context*) is the **publisher contract**: which events it `carries:`, the `delivery:` semantics (`broadcast` fan-out vs `queue` competing-consumers), the `retention:` profile (`ephemeral` / `log` / `work`; required, with no default — `loom.channel-retention-missing` — because it decides whether the carried events' listeners are durable: an event carried only by `ephemeral` channels has at-most-once listeners, server-side ones included, and `work` / `log` keep them durable; `delivery: broadcast` with `retention: work` is refused, `loom.channel-pair-invalid`, because a `work` record goes to one consumer and a broadcast to every one), and an optional partition `key:` (which must be a field of *every* carried event — `loom.channel-key-missing-field`). An event no deployable of the system reads off its bound channel is read outside the system, so it is `published` (`loom.channel-internal-event`). A `channelSource` (system-level) is its **physical binding** — the messaging twin of `resource`, mapping the channel `for:` to a `storage` that realises it.

```ddd
context Orders has handlers {
  event OrderPlaced { orderId: string, total: money }
  event OrderShipped { orderId: string }
  channel Lifecycle {
    carries: [OrderPlaced, OrderShipped]
    delivery: broadcast
    retention: ephemeral
    key: orderId
  }
}

storage bus { type: redis }
channelSource lifecycleBus { for: Lifecycle, use: bus }
```

`for:` is a reference the linker resolves to a declared channel, not a free name. Another context may read an event only when it is `published`, so a channel that another context consumes carries published events.

### Transport compatibility

`checkChannels` rejects a binding whose storage type can't realise the channel's `delivery / retention` profile. Two matrices drive it — what a transport *could* realise, and what a shipped driver *does*:

| delivery / retention | compatible storage types (`CHANNEL_COMPATIBILITY`) | of those, shipped drivers (`SHIPPED_COMBOS`) |
|---|---|---|
| `broadcast` / `ephemeral` | inMemory, redis | redis (plus in-process `inMemory`) |
| `broadcast` / `log` | kafka | kafka |
| `queue` / `ephemeral` | redis, rabbitmq | rabbitmq |
| `queue` / `work` | rabbitmq, kafka | rabbitmq, kafka |

On kafka, a consumer group that is new starts at the **earliest** offset on a work queue (`delivery: queue` or `retention: work`), so nothing published before its first join is lost, and at the **latest** offset on a `retention: log` channel. A group with committed offsets resumes from them.

```ts
// node — the kafkajs subscription takes `fromBeginning: true` for the work-queue binding
```

Three codes gate a binding, in order: a storage that is no transport at all is `loom.channelsource-transport-invalid`; a transport that can't realise the profile is `loom.channelsource-incompatible`; a combination the matrix allows but **no shipped driver realises** (e.g. `queue`/`ephemeral` on redis) is `loom.channelsource-not-yet-shipped` — without that gate the generator would silently fall back to in-process dispatch and quietly break the delivery guarantee.

### Wiring a binding onto a deployable

A `channelSource` is inert until a deployable lists it: `channels: [lifecycleBus]` provisions the broker, the per-deployable credentials, and the consumer group. The gates:

| Code | Raised when |
|---|---|
| `loom.channelsource-unbound` | no deployable's `channels:` lists the binding — declared but inert, events stay on in-process dispatch |
| `loom.channelsource-ambiguous` | two contexts each declare a channel of the name the binding is `for` |
| `loom.deployable-channel-unrelated` | a deployable lists a binding whose channel it neither produces (it doesn't host the owning context) nor consumes — the wiring routes nothing |
| `loom.channel-consumer-unwired` | a deployable *consumes* a carried event but doesn't list the binding another deployable put on the broker — once traffic rides the broker it would silently receive nothing |
| `loom.channel-duplicate-carrier` | two listed channels would each feed a listener of the same event (a durable channel beside a `broadcast` + `ephemeral` one is allowed: the durable one feeds the server, the other browsers) |
| `loom.channel-two-brokers` | the deployables list bindings of one channel to two different storages: each event is published to one of them, so a consumer at the other would never receive it |
| `loom.channel-producer-unlisted` | a deployable raises an event carried by a bound channel it does not list |
| `loom.relay-target-not-subscribed` | a ui subscribes to a channel whose relay backend neither hosts the owning context nor binds the channel |

A channel feeds a listener only when it carries the very event the listener names, by context and name. Two contexts may publish an event of one name: a deployable that listens to `Alpha.Shipped` and reads a channel of `Beta` for another event passes over `Beta.Shipped`. Only the live targets tell the two apart; a frozen one refuses such a deployable (`loom.target-frozen-unsupported`).

```ddd
storage bus { type: rabbitmq }
channelSource lifecycleBus { for: Lifecycle, use: bus }

deployable ordersSvc { platform: node   contexts: [Orders]   channels: [lifecycleBus] …  serves: none }
deployable shipSvc   { platform: python contexts: [Shipping] channels: [lifecycleBus] …  serves: none }
```

```yaml
# docker-compose.yml — the wired rabbitmq storage becomes a provisioned broker
  ordersSvc:  # (service `orders-svc`)
    environment:
      CHANNEL_LIFECYCLE_BUS_URL: "amqp://orders_svc:dev-bus-orders_svc@bus:5672/loom"
  bus:
    image: rabbitmq:4-management-alpine
    volumes:
      - ./broker-init/bus.conf:/etc/rabbitmq/conf.d/10-definitions.conf:ro
      - ./broker-init/bus-definitions.json:/etc/rabbitmq/definitions.json:ro
```

See [`../channels.md`](../channels.md) for the CloudEvents envelope, the per-broker topology, the outbox relay and broker auth.

A `delivery: broadcast` channel emits a **realtime SSE wire** on the backend — events carried by the channel stream to connected browsers at `GET /api/realtime/events`. This is platform-internal infra (the wire format, SSE vs WebSocket, is derived from the consumer's platform — never stated in the `.ddd`):

::: tabs backend
== node
```ts
// host/realtime.ts — the carried event set becomes the UI-observable allow-list
export const REALTIME_EVENT_TYPES: ReadonlySet<string> = new Set(["OrderPlaced", "OrderShipped"]);

// realtimeTee wraps the event dispatcher so every dispatched carried event
// also reaches the SSE wire; the endpoint is one long-lived stream per browser.
export function realtimeRoutes(): OpenAPIHono { /* app.get("/events", streamSSE(…)) */ }
```
::: end

**Rooms + policy-derived routing (v1 — all SSE backends).** In a **tenant-owned** context the wire scopes delivery by the tenant (the operating tenant, the equality part of the `tenantOwned` read filter `this.tenant == currentTenant`) instead of broadcasting to all. The relay's connection registry becomes `Map<tenant, Set<Subscriber>>`: a connection joins its own tenant room from the **verified principal** at connect (never a client-supplied room), and a tenant-scoped event (one whose payload references a `tenantOwned` aggregate) is routed to the **emitter's tenant room only — never cross-tenant**. When the tenant can't be derived at publish (an event dispatched outside a request — outbox drain / timer), delivery degrades to a **refetch ticket** (`{ type, <id fields> }`, no payload) so nothing privileged over-delivers; the authorised read is always the gate. A context with **no** `tenantOwned` aggregate keeps the byte-identical v1 broadcast wire. Rooms ship on **every** SSE backend — node/Hono, .NET, Java, and Python all key subscribers by tenant from the same shared `realtimeRoomPlan` derivation; Phoenix/LiveView re-renders server-side through the authorised read, so raw payloads never cross the boundary there either. A UI whose target backend can't relay a subscribed channel (it neither hosts the channel's context nor binds it) is rejected with `loom.relay-target-not-subscribed`.

### The `contracts/asyncapi.yaml` artefact

The channel surface is also published as an AsyncAPI 3.0 document — the messaging analogue of the OpenAPI spec the api emits:

```yaml
asyncapi: 3.0.0
info:
  title: "Shop channels"
  version: 0.0.0
channels:
  "Orders.Lifecycle":
    address: "Orders.Lifecycle"
    messages:
      "OrderPlaced":
        name: "OrderPlaced"
    x-messaging:
      delivery: queue
      retention: work
      key: "order"
      transport: "bus"               # the channelSource's bound storage
      transportStatus: provisioned
      wiredBy: ["ordersSvc", "shipSvc"]
```

`transportStatus` is `provisioned` when a deployable lists the binding in `channels:`, so `docker-compose.yml` starts the broker, and `"declared, not provisioned"` when none does. An `inMemory` transport has no service to start and carries no status.

A UI listens to a context's published event with an `on <Context>.<Event>(e) { … }` handler (`UiNotification`); its reads refetch when the event arrives. The older `channel <Handle>: …` parameter is refused with `loom.removed-ui-channel`. See [`../resources.md`](../resources.md) for the broader infra model.
