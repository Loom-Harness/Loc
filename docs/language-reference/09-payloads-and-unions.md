# 9. Payloads, records & unions

Loom's **transport layer** — the structurally-typed records that cross a boundary (HTTP, queue, internal call) rather than living as durable aggregate state. This chapter covers the five-keyword record family (`payload`/`command`/`query`/`response`/`error`), where a record is admitted as a type, discriminated unions in both surfaces (anonymous `A or B`or`A or B`, named `payload Foo = A or`A or B`), the tagged `type` wire an operation return puts on the network, the *untagged* absence shape a union **find** uses instead, and how an `error` variant becomes an RFC-7807 ProblemDetails HTTP response. Reach for it when you need to know what JSON a union puts on the wire, why all five record keywords are interchangeable, or what status code an `error` maps to.

> **Grammar:** `PayloadDecl` (`kind=PayloadKind name=ID …`), `PayloadKind` (`payload`/`command`/`query`/`response`/`error`), `ApiStatus` (`httpStatus <Error> -> <code>`) · **Validators:** `loom.union-position`, `loom.union-duplicate-variant`, `loom.union-variant-not-carrier`, `loom.union-return-match-nonexhaustive`, `loom.union-find-shape-unsupported`, `loom.generic-arg-not-carrier`, `loom.generic-position`, `loom.payload-name-conflict`, `loom.payload-duplicate-field`, `loom.unmapped-error-status`, `loom.reserved-structural-error-name` · **Docs:** [`../payloads.md`](../payloads.md), [generic carriers](04-type-system.md#generic-carriers--paged), [handlers](03-domain-modeling.md#commandhandler--queryhandler)

Aggregates are nominal state machines; **payloads are structurally-typed records**. The two ladders coexist — reach for an `aggregate` when you have durable, identified state with behaviour; reach for a payload when you have a shape that only flows across a wire. All examples below are generated from one scratch `system` (`Orders` context) once per backend pin; output is excerpted.

## Record forms — the five intents

A payload is a flat record of `Property` fields. Five keywords (`PayloadKind`) declare one; they share **one structural wire contract** and differ only in documented intent — `command` for a write request, `query` for a read request, `response` for a reply, `error` for a failure shape, `payload` for everything else. The grammar is identical (`kind=PayloadKind name=ID '{' fields* '}'`); the keyword is a label, not a different shape.

```ddd
payload  Address      { line1: string  city: string  postcode: string }
command  PlaceOrder   { code: string   region: string }
query    OrderSearch  { region: string }
response OrderSummary { ref: string    total: money }
error    NotFound     { resource: string }
```

`event` is the sixth member of the family — it keeps its own declaration surface but unifies into the same payload view at the IR layer. Payload names share one namespace per context with value objects and events (`loom.payload-name-conflict`); a repeated field name is `loom.payload-duplicate-field`.

A `command` or `query` record names the row it acts on by a field called `id`, typed by that row's id. Every other record kind keeps `id` as the reserved identity word, and a `payload`, `response` or `error` field named `id` is refused (`loom.payload-id-field`).

```ddd
command InspectClaim { id: Claim id  text: string }
workflow ClaimInspection { create(c: InspectClaim) { send AnnotateClaim { id: c.id, text: c.text } } }
```

```ts
// node — the workflow start's body schema
const InspectClaimResponse = z.object({
  id: UuidString,
  text: z.string().refine((s: string) => !s.includes("\u0000")),
}).openapi("InspectClaimResponse");
```

A `response <Agg>Response` (or `<Part>Response`) record is that aggregate's (or part's) **read contract**: every backend's response DTO and response serializer renders its fields, in record order, after a leading `id`. `has handlers` writes one per aggregate and part. A context that a deployable hosts declares one for every aggregate and part, or is refused (`loom.hosted-context-without-records`); the quick fix adds `has handlers`, which opens no route by itself. A record written by hand may leave fields out, but each field it names must be a readable member of the aggregate (a field that is not `internal`/`secret`, a containment typed `<Part>Response`, or a `derived`) with that member's type and optionality (`loom.payload-response-field`). A masked member keeps its aggregate's `mask unless` on the record; a payload field cannot declare one itself (`loom.field-mask-on-payload`).

A `response <W>Instance` record is the same contract for a workflow's instance: every answer of an instance carries the state fields the record names, and no others. Each must be a state field of the workflow, not `internal`/`secret`, with that field's type and optionality. The record may leave out the key the workflow is found by. A client that lists instances then has nothing to address one by, so name the key wherever a page of instances leads to a single one. Where reads are recorded (`observe onRead`), the record must name the key (`loom.disclosure-unnamed`). A frozen backend refuses a record without the key (`loom.target-frozen-unsupported`).

```ddd
aggregate Employee is optimisticallyConcurrent { name: string  salary: decimal mask unless currentUser.permissions.contains(permissions.unmask)  internal notes: string }
response EmployeeResponse { name: string  salary: decimal }   // salary is nullable and redacted, as on the aggregate
```

```ts
// node — the generated response schema
export const EmployeeResponse = z.object({
  id: z.string(),
  name: z.string(),
  salary: z.number().nullish(),
}).openapi("EmployeeResponse");
```

A record value is assignable to another record with exactly the same field names, so a handler declared to return `B` may return an `A` of the same shape. A [named union](#named-union--payload-foo--a-or-b) slot stays nominal: it takes only its listed variants.

### Where a record resolves as a type

A payload or event is admitted as a **type** only at a *transport boundary*: a workflow `create` parameter or result, a `commandHandler` / `queryHandler` parameter or return, or a variant of an inline `or` union. Anywhere else — an aggregate field, a payload field (other than the `<Part>Response` of a containment, above), an `operation` parameter or return, a carrier argument (`Address paged`) — it is refused with `loom.transport-type-position`, which names the record and the position:

```
error: 'Address' is a payload, a transport record — it may be named as a type only as a workflow `create` parameter, a workflow `create` result, a commandHandler parameter, a commandHandler return, a queryHandler parameter, a queryHandler return or a union variant or `match` arm, not as an aggregate field. …
```

An `error` still reaches an operation return as a **variant** of an inline union (`string or OutOfStock`), which is the shape the rest of this chapter builds on. Every form × position pair is in the generated table in [Type system, "Where a type form may appear"](04-type-system.md#where-a-type-form-may-appear).

> **Honest gap:** a free-standing payload that no transport position references (e.g. `Address` above) materializes **no DTO** in the generated backend — it appears in neither the emitted source nor the reference OpenAPI document. Records reach the wire only when something puts them on a boundary.

### Record params to handlers

The application-layer `commandHandler` / `queryHandler` pair (owned by [chapter 3](03-domain-modeling.md#commandhandler--queryhandler), bound to HTTP by `route` in [chapter 14](14-apis-storage-resources-channels.md#api)) is the place a `command` / `query` record is consumed by name — the record's fields become the request body, and the handler reads them off the parameter:

```ddd
commandHandler Place(cmd: PlaceOrder): Order id {
  let o = Order.create(code: cmd.code, region: cmd.region)
  return o.id
}
api A has routes(of: D) { route POST "/place" send Orders.PlaceOrder }
```

::: tabs backend
== node
```ts
// http/a-routes.ts — the record IS the body schema; the save is implicit at exit
request: { body: { content: { "application/json": { schema: z.object({ code: z.string(), region: z.string() }) } } } },
// …
const cmd = { code: body.code, region: body.region };
const o = Order.create({ code: cmd.code, region: cmd.region });
await orders.save(o);
return c.json(o.id as unknown, 200);
```
== dotnet
```csharp
// <Context>/Application/Orders/Commands/PlaceCommand.cs + PlaceHandler.cs (Mediator)
public sealed record PlaceCommand(string Code, string Region) : ICommand<OrderId>;
public async ValueTask<OrderId> Handle(PlaceCommand command, CancellationToken cancellationToken)
{
    var o = Order.Create(code: command.Code, region: command.Region);
    await _orders.SaveAsync(o, cancellationToken);
    return o.Id;
}
```
== java
```java
// <context>/application/PlaceHandler.java
public OrderId handle(String code, String region) {
    var o = Order.create(code, region);
    orderRepository.save(o);
    return o.id();
}
```
== python
```python
# app/<context>/service.py
async def place(session: AsyncSession, code: str, region: str) -> OrderId:
    orders = OrderRepository(session, NoopDomainEventDispatcher())
    o = Order.create(code=code, region=region)
    await orders.save(o)
    return o.id
```
== elixir
```elixir
# lib/d/orders/handlers/place.ex
def run(params) when is_map(params) do
  %{"code" => code, "region" => region} = params
  with {:ok, o} <- Orders.create_order(%{code: code, region: region}) do
    {:ok, o.id}
  end
end
```
::: end

The record survives as a named type only where the host language has cheap records: node keeps the body schema plus a `cmd` object, .NET emits `PlaceCommand` as a Mediator `ICommand<OrderId>`, while Java, Python and Elixir **flatten the record into positional parameters** (`handle(String code, String region)`) and destructure the JSON at the edge.

There is no `Orders.save(o)` statement — the exit save is derived (`computeSaves`), and an explicit `save` / `insert` / `update` / `add` / `commit` call in a handler or workflow body is refused with `loom.workflow-explicit-save` (see "Save + event drain semantics" in [`../workflow.md`](../workflow.md)). A record parameter always binds to the JSON body, so bind record-param handlers to `POST`/`PUT`/`PATCH` routes.

A create tells a field left out from a `null`: for `slots: int? = 7`, leaving `slots` out stores 7 and `slots: null` stores `null`, also when a handler passes on a command field without a default of its own (`Shelf.create(slots: cmd.slots)`), or a workflow does through a `send`. Everything else in the body reads a field left out as `null`, and so does an event: a create fed from those stores `null`. An `extern` body on node gets `undefined` for a field left out, so it can keep the two apart as well ([extern.md](../extern.md#a-field-left-out-and-null-node)).

### The read record

An aggregate's or part's read wire is its declared `response <Agg>Response` record (see [Record forms](#record-forms--the-five-intents)): `id`, then the record's fields in order. Every backend's response DTO and serializer render those rows, so the JSON an aggregate takes on the network is identical across all five backends by construction. This is the shape a union variant or a carrier argument projects through when it names an aggregate — `OrderResponse` below is the `Order` aggregate's read record.

## Anonymous union — `A or B`

A union is a value that is **one of several distinct variants**. The inline form needs no declaration — write `A or B`or`A or B` directly in a transport position: an `operation` or `domainService` operation return, or — with at least one `error` variant — the result of a workflow `create`, a `commandHandler` or a `queryHandler`. `A or B`or B or C` flattens to one variant set; `or` is associative-commutative, so an anonymous union is **structural on its variants** (`A or B`or`A or B` ≡ `B or A`). An inline `or` anywhere else (an aggregate field, say) is rejected with `loom.union-position` — a payload field too, because no backend renders a tagged union nested inside a record (return the union from the operation, or give the payload one optional field per variant); a repeated variant (`A or B`or A`) with `loom.union-duplicate-variant`; a non-carrier variant (a `slot`) with `loom.union-variant-not-carrier`.

An **operation return** is the tagged case — the producer picks the variant, so the wire carries a **`type` discriminator**. A record variant (an aggregate → its `<Agg>Response` record, a payload/event → its fields) flattens its fields alongside `type`; a scalar variant is wrapped as `{ type, value }`; the tag is the variant type's declared name, without a context:

```ddd
error OutOfStock { sku: string }
aggregate Order is optimisticallyConcurrent, has crud {
  code: string
  region: string
  operation reserve(sku: string): string or OutOfStock {
    fail OutOfStock { sku: sku }
  }
}
```

::: tabs backend
== node
```ts
// <api>/order.schemas.ts — z.discriminatedUnion keyed on "type"
export const StringOrOutOfStock = z.discriminatedUnion("type", [
  z.object({ type: z.literal("string"), value: z.string() }),
  z.object({ type: z.literal("OutOfStock"), sku: z.string() }),
]).openapi("StringOrOutOfStock");
// <context>/order.ts — the body returns the tagged value
public reserve(sku: string): ({ type: "string"; value: string } | { type: "OutOfStock"; sku: string }) {
  return { type: "OutOfStock", ...(({ sku: sku })) };
}
```
== dotnet
```csharp
// <Context>/Application/Orders/Responses/StringOrOutOfStock.cs
[JsonPolymorphic(TypeDiscriminatorPropertyName = "type")]
[JsonDerivedType(typeof(StringOrOutOfStock_string), "string")]
[JsonDerivedType(typeof(StringOrOutOfStock_OutOfStock), "OutOfStock")]
public abstract record StringOrOutOfStock;

public sealed record StringOrOutOfStock_string([property: Required] string Value) : StringOrOutOfStock;
public sealed record StringOrOutOfStock_OutOfStock([property: Required] string Sku) : StringOrOutOfStock;
```
== java
```java
// orders/application/responses/StringOrOutOfStockResponse.java — sealed interface + Jackson polymorphism
@JsonTypeInfo(use = JsonTypeInfo.Id.NAME, include = JsonTypeInfo.As.PROPERTY, property = "type")
@JsonSubTypes({
    @JsonSubTypes.Type(value = StringOrOutOfStockResponse_string.class, name = "string"),
    @JsonSubTypes.Type(value = StringOrOutOfStockResponse_OutOfStock.class, name = "OutOfStock")
})
public sealed interface StringOrOutOfStockResponse permits StringOrOutOfStockResponse_string, StringOrOutOfStockResponse_OutOfStock {}
public record StringOrOutOfStockResponse_string(String value) implements StringOrOutOfStockResponse {}
public record StringOrOutOfStockResponse_OutOfStock(String sku) implements StringOrOutOfStockResponse {}
```
== python
```python
# app/<context>/domain.py — a tagged dict
def reserve(self, sku: str) -> dict[str, object]:
    return {"type": "OutOfStock", **{"sku": sku}}
```
== elixir
```elixir
# lib/d_web/<api>/order_controller.ex — one clause per variant
def reserve_order_result(conn, {:ok, success}), do: json(conn, success)
def reserve_order_result(conn, {:error, "OutOfStock", data}),
  do: problem_variant(conn, 409, "/errors/out-of-stock", "Out Of Stock", data)
```
::: end

So whatever the host-language representation — a Zod discriminated union, a `JsonPolymorphic` C# base, a Jackson sealed interface, or a tagged dict — the success JSON is the same: `{ "type": "string", "value": "…" }`. The error variant does not ride the tagged wire at all: it becomes a ProblemDetails response (below).

## Union finds are removed

A repository read that may miss is `T?` (`find(id)`, `findBy`, `find(<Criterion>)`), and a must-exist read (`get(id)`, `getBy`) answers the standard ProblemDetails 404.  The tagged union wire is for operation returns.

### Reading a union in a body — `match` first

An `or`-returning operation binds ONE of its variants, so a body reads the
result through a variant `match` — never straight through
(`loom.union-read-undiscriminated`).  The arm binding is narrowed to its
variant:

```ddd
let t = match r { Order o => o.code, NotFound => "missing" }
```

### Returning a `match` — one tag per arm

`return match { … }` in a union-returning operation tags each arm with its own variant, so every case needs an arm: an `else`, or a variant form naming every variant of the subject. A case with no arm is `loom.union-return-match-nonexhaustive`. See [payloads](../payloads.md#returning-a-match--one-tag-per-arm).

```ddd
operation decide(kind: string): Repaired or Rejected {
  return match {
    kind == "reject" => Rejected { reason: title },
    else => Repaired { notes: title }
  }
}
```

## Named union — `payload Foo = A or B`

The named form declares the variant set up front with identity **by name** (nominal — unlike the structural anonymous form). Use `=` and `or` (the `PayloadDecl` `'=' variants+=TypeAtom ('or' variants+=TypeAtom)*` arm):

```ddd
payload OrderEvent = OrderPlaced or OrderCancelled
```

It lowers to one `PayloadIR` with `variants` (no fields) and rides the same union machinery as `A or B`or`A or B`, so a consumer that receives it sees the identical tagged wire (`{ "type": "OrderPlaced", … }`). A repeated variant (`payload F = A or A`) is `loom.union-duplicate-variant`. A value of a named union is always one of its variants, so a return declared as the union itself cannot be answered: a named union is admitted as a **variant of an inline union** (`OrderEvent or string`) and as a workflow `create` or handler **parameter**, and refused everywhere else — a field, an `operation` parameter, any return — with `loom.union-position`, naming the position. Where a value is one of the variants, write the inline `A or B`or`A or B` in a return that admits it. Like any unreferenced record it emits no DTO until a transport position names it. A `match` on such a parameter takes the listed variants, as it does on the inline form (on `node`; the frozen backends refuse it with `loom.target-frozen-unsupported`):

```ddd
payload Raise { by: int }
payload Lower { to: int }
payload Change = Raise or Lower

query Preview { change: Change }
queryHandler Preview(q: Preview): int {
  return match q.change { Raise r => r.by, Lower l => 0 - l.to }
}
```

```ts
// node
return answer(c, change.type === "Raise" ? change.by : 0 - change.to, 200);
```

### `T or none` is `T?`

`T or none` lowers to `T?` (D-ABSENCE-MODEL): on a **find** it is the absence shape above (`maybe` → 404), and as a payload field it is `null` when absent. A `none` stays a tagged `{ "type": "none" }` variant only beside two or more present variants. See [The type system → `T?` as a query return](04-type-system.md#t-as-a-query-return).

## `error` & `httpStatus` — exception-less ProblemDetails

A domain `error` record is **HTTP-blind** — it carries no status code. The api edge is the only place an error becomes an HTTP response, and the translation is exception-less: an operation that returns its error variant, or a union find that misses, is mapped at the controller boundary to an RFC-7807 `application/problem+json` body — no thrown exception. The status comes from a stdlib default table (`src/util/error-defaults.ts`):

| Error name | Default status | | Error name | Default status |
|---|---|---|---|---|
| `NotFound` | 404 | | `Forbidden` | 403 |
| `ParseError` | 400 | | `ValidationError` / `DomainError` | 422 |
| `TransportFailure` / `UnexpectedStatus` / `DeserializeError` | 502 | | `UniquenessConflict` / `ConcurrencyConflict` / `Disallowed` / `Referenced` | 409 |
| *(any other, user-declared)* | 500 → `loom.unmapped-error-status` | | | |

The four 409 names are the **structural-conflict built-ins** the framework raises itself (a tripped `unique (…)`, an optimistic-lock miss, a `when` state gate, an FK `RESTRICT`); declaring an `error` with one of those names shadows the framework's status and warns (`loom.reserved-structural-error-name` — a warning, not an error; the model still generates).

The RFC-7807 fields are derived from the name: `title` is the prettified name (`OutOfStock` → `"Out Of Stock"`), `type` is `/errors/<kebab-name>` (`/errors/out-of-stock`), and the error record's own fields become problem extensions. A `httpStatus <Error> -> <Code>` clause on the `api` overrides the default; a user-declared error with no stdlib match and no override falls through to 500 and warns.

```ddd
api A has routes(of: D) {
  httpStatus OutOfStock -> 409
  route POST "/place" send Orders.PlaceOrder
}
```

A route answers `200` (`204` without a result body) unless its api declares `httpStatus <CommandRecord> -> 201` for the command record the route `send`s; `201` is the only code a command record may declare (`loom.api-status-command-code`), and a name that is neither an error this api can return nor a sent command record is `loom.api-status-unknown`. The body follows the handler's result type, not the status: a result of type `X id` answers the object `{ "id": … }` on every route, at 200 or 201. `routes` writes the `201` line for each create it routes.

For the `reserve(): string or OutOfStock` above, the error variant becomes a `409` ProblemDetails carrying `sku` as an extension — identical on every backend:

::: tabs backend
== node
```ts
// <api>/routes.ts — the reserve handler
const { row, result } = await reserveOrder(work, aggregate, body.sku);
await repo.save(row);
if (result.type === "OutOfStock") {
  return c.json({ ...result, type: "/errors/out-of-stock", title: "Out Of Stock", status: 409, detail: "Out Of Stock", instance: c.req.path }, 409, { "content-type": "application/problem+json" });
}
return c.json(result, 200);
```
== dotnet
```csharp
// <Api>/Controllers/OrdersController.cs
switch (result)
{
    case D.Domain.Orders.StringOrOutOfStock_string v:
        return new ObjectResult((Responses.StringOrOutOfStock)new Responses.StringOrOutOfStock_string(v.Value)) { StatusCode = 200, … };
    case D.Domain.Orders.StringOrOutOfStock_OutOfStock v:
        var problem = new ProblemDetails { Status = 409, Title = "Out Of Stock", Type = "/errors/out-of-stock", Detail = "Out Of Stock", Instance = HttpContext.Request.Path };
        // problem.Extensions["sku"] = v.Sku;
        return new ObjectResult(problem) { StatusCode = 409, ContentTypes = { "application/problem+json" } };
}
```
== java
```java
// <api>/OrdersController.java
return switch (result) {
    case StringOrOutOfStock_string v ->
        ResponseEntity.ok((StringOrOutOfStockResponse) new StringOrOutOfStockResponse_string(v.value()));
    case StringOrOutOfStock_OutOfStock v -> {
        var problem = ProblemDetail.forStatus(409);
        // title / type / detail / sku extension …
        yield ResponseEntity.status(409).contentType(MediaType.APPLICATION_PROBLEM_JSON).body(problem);
    }
};
```
== python
```python
# app/<api>/<segment>.py
result = order.reserve(body.sku)
if result["type"] == "OutOfStock":
    return JSONResponse(
        {**result, "type": "/errors/out-of-stock", "title": "Out Of Stock", "status": 409, "detail": "Out Of Stock", "instance": request.url.path},
        status_code=409, media_type="application/problem+json")
```
== elixir
```elixir
# lib/d_web/<api>/order_controller.ex
def reserve_order_result(conn, {:error, "OutOfStock", data}),
  do: problem_variant(conn, 409, "/errors/out-of-stock", "Out Of Stock", data)

defp problem_variant(conn, status, type, title, data) do
  # merges `data` (the error's fields) into
  # %{type: type, title: title, status: status, detail: title, instance: conn.request_path}
  |> put_resp_content_type("application/problem+json")
end
```
::: end

All five backends emit the identical `application/problem+json` body — `{ "type": "/errors/out-of-stock", "title": "Out Of Stock", "status": 409, "detail": "Out Of Stock", "sku": "…" }` — derived from one defaults table, with the error's fields carried through as problem extensions.

## Producer-side boundary

A union's *wire contract* — its DTO/schema and the tagged serialization — is fully generated and identical across backends. Who selects the variant differs by surface:

- **Union finds** are fully derived — presence → the aggregate at `200`, absence → the `none`/`error` status. No stub.
- **Operation returns** (`reserve(): string or OutOfStock`) are producer-selected: the domain body returns the variant it chose, and the route maps it to the tagged wire (success) or a ProblemDetails (error). Shipped on all five backends.

Still deferred: merge-patch update semantics (#4109), user-declared generics beyond `paged` — see [`../payloads.md`](../payloads.md) § "What's deferred".

> **Matching a union in a backend body.** The `match` *statement* ([chapter 6](06-behavior-and-statements.md#match--the-statement-form)) runs statements per variant in an `operation` / `create` / `destroy`, a domain-service operation, a workflow or a handler body — `let r = probe()` then `match r { string s => { code := s } OutOfStock e => { … } }` — on every backend (Phoenix runs a `case` over the tagged `{:ok, …}` / `{:error, "Tag", …}` tuple and refuses a union of two success variants, `loom.elixir-match-stmt-unsupported`). A pure fold or `function` takes the value form, `let x = match r { … }`.
