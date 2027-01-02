# Payloads, generic carriers, and discriminated unions

Loom's **transport layer** — the structured data that crosses a boundary
(HTTP, queue, internal call) rather than living as durable aggregate state.
This is the reference for what *ships today*; the design rationale and the
phased roadmap live in
[`proposals/payload-transport-layer.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/payload-transport-layer.md).

Aggregates are nominal state machines; **payloads are structurally-typed
records**. The two ladders coexist: reach for an `aggregate` when you have
durable, identified state with behaviour; reach for a payload when you have a
shape that flows across a wire.

---

## 1. Payloads

A payload is a flat record of properties. Five keywords declare one; they share
the same structural wire contract and differ only in documented intent:

```
payload  Address  { line1: string  city: string  postcode: string }
command  PlaceOrder { customer: Customer id  total: money }
query    OrderSearch { region: string  since: datetime }
response OrderSummary { id: Order id  total: money }
error    OutOfStock { sku: string }
```

`event` is the sixth member of the family — it keeps its own legacy
declaration surface but is unified into the same payload view at the IR layer.

**Records are structurally typed.** A payload-family record fits a slot that
names another one when the two have **exactly the same field names** and each
field's type fits the slot's (`int` fits `int?`, arrays element by element). An
extra or a missing field does not fit: nothing is dropped or defaulted.

```ddd
command  PartnerLine { sku: string, qty: int }
response Line        { sku: string, qty: int? }
commandHandler Relay(line: PartnerLine): Line { return line }
```

What stays nominal: aggregates, entity parts, value objects, enums, `X id`,
named unions, and a union slot (`Line or NotFound` takes the variant by name,
since the name is the wire `type` tag). Node needs no conversion; a frozen
backend refuses the crossing (`loom.target-frozen-unsupported`).

Payload names share one namespace per context with value objects and events;
duplicates and empty/repeated field names are rejected (`loom.*` payload
checks). Payloads are offered as a **type** only where a transport record makes
sense — today that is a workflow `create` parameter, a generic
carrier argument, a union variant, and the per-aggregate `<Agg>Response` read
record. They are **not** admissible as a stored aggregate field type.

A record declared at the root of a file, outside every context, is one
declaration: the contexts one deployable hosts share it without a name
collision, while a context's own record of that name collides with it.  Two
uses still need a record per context (`loom.hosted-type-name-collision`): a
root-level record as a workflow `create` parameter on a deployable hosting more
than one context, and one `T or E` result answered by handlers or workflows of
two contexts on a frozen backend.

A built-in enum or record (`ShareGranteeKind`, `Currency`) is likewise one
declaration.  Text parsing (`s.toInt()` and its siblings) is limited to one
context per deployable: each parsing context brings its own copy of the
built-in parse service.

### `<Agg>Response` — the read record

Every exposed aggregate and entity part has a declared `response
<Agg>Response` record (spliced by `handlers`, or written by
hand): its read contract. Every backend's response
DTO and serializer render its rows — `id`, then the record's fields in order —
so the JSON an aggregate takes on the network is identical across Hono, .NET,
Phoenix, Python, Java (and the React/Vue/Svelte/Angular/Feliz frontends) by
construction, not by coincidence. This is the shape a union variant or a
carrier argument projects through when it names an aggregate.

### Request records — the request contract

What a route accepts is a declared `command` / `query` record too:
`Create<Agg>` for each `create`, `<Op><Agg>` for each public
operation, `Get<Agg>ById` for the by-id read (spliced by `handlers`
beside the response record, or written by hand). The reference OpenAPI document
(`contracts/<deployable>.openapi.json`) carries every one as a request schema, with
a `<Workflow>Command` entry for each command-started workflow built from its
`create` parameters. So

```
aggregate Order has crud {
  label: string
  qty: int
  note: string?
  operation relabel(to: string, reason: string?) { label := to }
}
```

publishes

```json
"CreateOrder": {
  "type": "object",
  "properties": { "label": { "type": "string" }, "qty": { "type": "integer" }, "note": { "type": "string" } },
  "required": ["label", "qty"],
  "additionalProperties": false
},
"RelabelOrder": {
  "type": "object",
  "properties": { "to": { "type": "string" }, "reason": { "type": "string" } },
  "required": ["to"],
  "additionalProperties": false
}
```

and `ddd diff` classifies a change to a request record exactly as it does a
read-record change ([`tools.md`](tools.md#diff--is-this-change-compatible)).

### Byte strings and bound fields

A `command` / `query` record may carry a byte string,
[`bytes(max: N)`](language-reference/04-type-system.md#byte-strings--bytesmax-n) —
the one place `bytes` stands. In a JSON body it is a base64 string, refused with
422 past `N` decoded bytes:

```
command Attach { blob: bytes(max: 8) }
```

publishes

```json
"blob": { "type": "string", "format": "byte" }
```

A `send` route's binding block takes record fields from outside the JSON body:
`raw body` into a `bytes(max: N)` field (the request body is then
`application/octet-stream`, refused with 413 past `N` bytes) and `header "…"`
into a `string` field (an `in: header` parameter)
([send routes](language-reference/14-apis-storage-resources-channels.md#send--a-route-carries-a-request-record)).
The record itself stays free of HTTP: a handler or a bus caller builds the same
record however it arrived.

### Numeric wire forms — `money` is a string, `decimal` is a number

`wireShape` fixes the field *order*; the numeric **primitive you pick fixes the
JSON form**, and the two decimal-ish primitives deliberately differ. Choosing
between them is therefore a wire decision, not only a storage one:

- **`money`** crosses as a fixed-scale decimal **string**, always 4 decimals —
  normative in [`conformance-semantics.md` § RS-12](conformance-semantics.md#rs-12--money-wire-scale-is-consistent-across-backends).
- **`decimal`** crosses as a JSON **number**, float64-wide — normative in
  [`conformance-semantics.md` § RS-24](conformance-semantics.md#rs-24--a-plain-decimal-is-a-json-number-only-money-is-a-string),
  which also records the per-backend narrowings this took.

Those two rules are the source of truth; this section only says where the choice
shows up in a payload. One aggregate with one of each:

```ddd
aggregate Invoice is optimisticallyConcurrent {
  amount: money
  taxRate: decimal

  create(amount: money, taxRate: decimal) {
    amount := amount
    taxRate := taxRate
  }
}
```

`GET /api/invoices/{id}` — the identical body on all five backends, for
`amount = 12.5` and `taxRate = 0.0825`:

```json
{
  "id": "1d9f0a7e-5c33-4b19-9e08-2c7d4f6a1b02",
  "amount": "12.5000",
  "taxRate": 0.0825,
  "version": 1
}
```

Note what `money` does and `decimal` does not: `12.5` is re-emitted as
`"12.5000"`. The scale is pinned, so `"12.5"`, `"12.50"` and `"12"` all read
back the same way, and no client can round-trip an amount through a float.

The generated encoder that produces each, one line per backend — the response
boundary only, since the **request** direction deliberately stays on each
backend's wide type (see RS-24). Quoted verbatim from generated output, except
that the .NET and Java rows drop the `System.Globalization.` / `java.math.`
qualifiers the emitters write in full:

| Backend | `money` → string | `decimal` → number |
|---|---|---|
| node / Hono | `root.amount.toFixed(4, Decimal.ROUND_HALF_EVEN)` | `root.taxRate` (already a JS `number`) |
| .NET | `global::System.Math.Round(found.Amount, 4, global::System.MidpointRounding.ToEven).ToString("F4", CultureInfo.InvariantCulture)` | `double.Parse(found.TaxRate.ToString(CultureInfo.InvariantCulture), CultureInfo.InvariantCulture)` |
| Phoenix | `round_money(record.amount)` → `Decimal.round(dec, 4, :half_even)` | `decimal_to_number(record.tax_rate)` → `Decimal.to_float(dec)` |
| Python | `money_str(root.amount)` → `format(amount.quantize(Decimal("1e-4"), rounding="ROUND_HALF_EVEN"), "f")` | `root.tax_rate` (already a `float`) |
| Java | `value.amount().setScale(4, RoundingMode.HALF_EVEN).toPlainString()` | `value.taxRate().doubleValue()` |

The response DTO declares the same split, so it is visible in the served
OpenAPI too — node's Zod schema, for instance:

```ts
export const InvoiceResponse = z.object({
  id: z.string(),
  amount: z.string(),   // money   → string
  taxRate: z.number(),  // decimal → number
  version: z.number().int().openapi({ format: "int32" }),
}).openapi("InvoiceResponse");
```

and the reference OpenAPI document (`contracts/<deployable>.openapi.json`) carries it as:

```json
"amount":  { "type": "string", "format": "decimal" },
"taxRate": { "type": "number" }
```

**For a client author:** parse `amount` with a decimal type, never a float — the
string is the whole point of `money`. `decimal` is safe to read as a double,
because the backend already narrowed it to one.

The per-backend column mapping and the full five-language expansion (domain
type, DDL, and both directions) live in
[`language-reference/04-type-system.md` § `money`](language-reference/04-type-system.md#money--precise-column-string-on-the-wire).
The arithmetic rules that keep the two types apart — `money ± money`,
`money × {int|long|decimal}`, and the rejection of `money + decimal` — are in
[§ Numeric representation rules](language-reference/04-type-system.md#numeric-representation-rules).

---

## 2. Generic carriers — `paged`

One **carrier-bounded generic payload** is built in. It is instantiated
with **ML-postfix** syntax — the carrier keyword follows its type argument:

```
query ListOrders { region: string }
queryHandler ListOrders(q: ListOrders): Order paged   # paged(Order) — the { items, page, … } wrapper
```

The argument must be a **carrier**: a primitive, an `X id`, an enum, a value
object, or an aggregate/entity (which projects through its `<Agg>Response` record). A
carrier may appear only in a **transport position** — a `queryHandler`'s
return type or a payload field — never as a stored property.  (The implicit
list read `all` is paged too.) v1 ships only this
closed, blessed set (`loom.generic-*` codes guard the rules).

### Pinned wire shapes

```
paged(T)    → { items: T[]; page: int; pageSize: int; total: int; totalPages: int }
```

`paged` is **1-based** (`page` starts at 1) and offset-based; `totalPages` is
included so clients don't recompute it. A paged read auto-gains `page` /
`pageSize` query controls (defaults `1` / `20`). The shape is the *uniform
backend-exchange guarantee*: no backend serializes its framework-native paging
type (EF, Ecto `limit`/`offset`, …) — each maps to this one DTO.

| Backend | `paged` emission |
|---|---|
| Hono / React | `z.object({ items: …, page, pageSize, total, totalPages })` |
| .NET | `Paged<T>` record (`Domain.Common`); repo `CountAsync` + `Skip`/`Take` |
| Phoenix / Ecto | `limit`/`offset` query + a `count` query; controller maps the page to the envelope |
| Python / FastAPI | `PagedResult[T]` |
| Java / Spring | `Paged<T>` over Spring Data paging |

### The implicit list read follows the binding's `shape:`

An aggregate's implicit `all` pages in SQL (`LIMIT`/`OFFSET` plus a count), so it
answers the `paged` envelope only when its rows live in one relational table.
The saving shape is declared on the context's `resource` binding
(`shape: { Cart: document }`), so **editing the binding changes the list wire**:

```ddd
aggregate Cart is optimisticallyConcurrent, has crud { name: string }
// resource … { for: Shopping, kind: state, use: pg }                              → GET /carts answers { items, page, pageSize, total, totalPages }
// resource … { for: Shopping, kind: state, use: pg, shape: { Cart: document } }   → GET /carts answers [ { … }, … ]
```

| Aggregate | `GET /<plural>` answers |
|---|---|
| relational (the default) | the `paged` envelope |
| `shape: document` or `shape: embedded` on its binding | a bare `T[]` — the whole tree (or the jsonb part) is read as rows and cannot be sliced by `LIMIT`/`OFFSET` |
| `persistedAs: eventLog` | a bare `T[]` — the stream is folded per aggregate |
| a TPC (`inheritanceUsing: ownTable`) subtype | a bare `T[]` — the polymorphic base reader merges the tables before paging |

A page that reads such a list through `QueryView` pages on the client; a
`queryHandler … paged` over a document aggregate still answers the envelope,
paged by the synthesised list read. Clients and generated pages are typed
from the declared contract, so a change of `shape:` regenerates both sides
together; a hand-written client that read `items` off the list must be updated
when the binding flips an aggregate to `document` or `embedded`.

The **frontend** side of that guarantee is `QueryView`'s `data:` binding: a page
body reads the rows and the page metadata (`rows.total`, `rows.totalPages`) off
one binding, whichever paging mode the query is in. See
[page-metamodel.md §9.2](page-metamodel.md#92-queryview-over-a-paged-read--the-envelopes-page-metadata)
for the two modes and the per-frontend support table.

---

## 3. Discriminated unions

A union is a value that is **one of several distinct variants**, tagged on the
wire so a consumer can branch. Two surfaces, one IR shape:

**Anonymous `or`** — inline in an exception-less operation return, no
declaration (a payload field is refused — see [Position](#position)):

```
aggregate Order {
  operation locate(): Order or NotFound { … }   # tagged `Order or NotFound` wire
}
```

(An aggregate read never returns a union — see [Reads answer `T?` or 404](#reads-answer-t-or-404) below.)

**Named `payload Foo = A or B`** — declared up front, reusable, identity by name:

```
payload OrderEvent = OrderPlaced or OrderCancelled or OrderShipped
```

`A or B or C` and `payload F = A or B or C` produce the same tagged wire. Identity
differs: an anonymous union is **structural on its variant set** (associative-
commutative — `A or B` ≡ `B or A`); a named union is **nominal** (by its name).

### The tagged wire

Every variant serializes as an object with a **`type` discriminator** plus its
data:

- a **record variant** (an aggregate → its `<Agg>Response` record, or a payload/event →
  its fields) flattens its fields alongside `type`:
  `{ "type": "Order", "id": …, "code": …, "region": … }`;
- a **scalar variant** (primitive / `id`) carries a single `value` field;
- the **`none`** unit is bare: `{ "type": "none" }` — only in a union of two or
  more present variants, since `T or none` is `T?`.

The variant **tag** is the variant type's name (`Order`, `NotFound`, `none`, …).
All five backends derive this shape from one resolver, so the wire is identical
by construction. This tagged form is emitted for **exception-less operation
returns** — *not* aggregate reads (next):

| Backend | union emission |
|---|---|
| Hono / React | `z.discriminatedUnion("type", [ z.object({ type: z.literal("Order"), … }), … ])` |
| .NET | `[JsonPolymorphic(TypeDiscriminatorPropertyName = "type")]` base + one `[JsonDerivedType(typeof(V), "Tag")]` record per variant |
| Phoenix / Ecto | controller `tag_<union>/1` — one struct-pattern clause per variant → `%{type: "Tag", …}` |
| Java / Spring | `@JsonTypeInfo` / `@JsonSubTypes` sealed interface, one record per variant |
| Python / FastAPI | `buildPyBaseUnionFile` — a tagged base + one model per variant |

#### Operation returns in OpenAPI

An operation's union return is not served whole at `200`. An `error`-kind arm is
answered as an RFC 7807 problem at that arm's status (its `httpStatus` override,
else the stdlib default), with the arm's fields as extension members. A field named like
a member of the problem body (`title`, `status`, `detail`, `instance`, `code`,
`params`) is not one of them: the body's `params` holds every field of the error
under its own name, and a page's `match await` arm reads such a field there. Only the
success arms reach the `200`, still tagged. The published contract says the same
thing on all five backends:

```
operation reject(): string or NotFound     # error NotFound { resource: string, attemptedCode: string }
```

| response | schema |
|---|---|
| `200` | `stringOrNotFoundSuccess`, a tagged `oneOf` of the success arms only (`{ "type": "string", "value": … }`) |
| `404` (NotFound's status) | `anyOf: [ProblemDetails, NotFoundProblem]`, where `NotFoundProblem` = ProblemDetails + `resource`, `attemptedCode` (required) |

Plain `ProblemDetails` stays in the `anyOf` because the status also has a
generic producer: an absent aggregate is a `404` on every operation route, and
that body carries no arm fields. A union with no `error` arm keeps its whole
`<Union>` component at `200`. The split is decided once, by `opUnionResponses`
in `src/generator/_payload/union-wire.ts`, and is gated by
`test/conformance/op-union-openapi-parity.test.ts`. (Elixir names its modules
upper-first: `StringOrNotFoundSuccess`.)

### Reads answer `T?` or 404

An aggregate read never returns a union ([D-FINDDECL-REMOVED](decisions/D-FINDDECL-REMOVED.md)):
a miss is `T?` (`find` / `findBy` / `find(<Criterion>)`), and a must-exist read
(`get` / `getBy`) answers the standard ProblemDetails `404`.  The tagged `oneOf`
is the union wire, for operation returns.

### Precedence

Postfix carriers and the array / optional markers bind **tighter** than `or`:

```
string or int option   ≡  string or (int option)
A or B[]               ≡  A or (B[])
```

### Position

An **inline `or`** union (like a carrier) is a transport shape — it may appear
only as an operation / domain-service-operation return or as the result of a
routed command entry point: a workflow `create`, a `commandHandler`, a
`queryHandler` (`loom.union-position`).  An entry point's union has at least one
`error` variant, unless a handler passes a result on (below).  It is an expected failure the route
answers like an operation's `or E` (200 tagged success, the error at its
mapped status), and an error answer rolls the whole command back:

```ddd
payload Receipt { left: int }
error PaymentDeclined { available: int }
command Charge { account: Account id  amt: int }
commandHandler Charge(cmd: Charge): Account or PaymentDeclined {
  let a = Account.get(cmd.account)
  let r = a.withdraw(cmd.amt)
  match r {
    int left => { return a }
    Insufficient e => { fail PaymentDeclined { available: cmd.amt - e.needed } }
  }
}
```

A `commandHandler` or `queryHandler` whose union has no `error` variant may only
pass on a result that already is the union, which arrives tagged; the handlers
`has handlers` writes do this.  It may not build a variant itself
(`loom.union-position`): return one record, or add an `error` variant.

```ddd
command Classify { id: Ticket id  kind: string }
commandHandler Classify(cmd: Classify): Repaired or Replaced {
  let t = Ticket.get(cmd.id)
  let r = t.resolve(cmd.kind)
  return r                           // ok: the operation tagged it
  // return Repaired { notes: "" }   // refused: the handler builds the variant
}
```

```ts
// node — <context>/dispatch.ts: the aggregate arm answers its AccountResponse fields, tagged
return wireArm("Account", accountWire(await accounts.getById(a.id)));
…
if (handlerResult.type === "PaymentDeclined") throw rollback;
```

See [13-workflows.md, "Expected failures"](language-reference/13-workflows.md#expected-failures)
for the five backends.  A payload field is
refused as well: the tagged wire is emitted at the top of a return, and no
backend renders a union nested inside a record.

A **named** union (`payload U = A or B`) is a variant set: a value of it is
always one of its variants.  It may be named as a workflow `create` or handler
parameter and as a union variant; anywhere else — a field, an operation
parameter, any return — it is refused with `loom.union-position`, naming the
position.  Write the inline `A or B` in a return instead.  The full form ×
position table is in
[04-type-system.md, "Where a type form may appear"](language-reference/04-type-system.md#where-a-type-form-may-appear).

---

## 4. Validation rules

| Code | Rejects |
|---|---|
| `loom.union-duplicate-variant` | A repeated variant (`string or string`, `payload F = A or A`) — the discriminator must be unambiguous. It is the declared name, so `Billing.Total or Total` is refused too. |
| `loom.union-variant-not-carrier` | A `slot` variant — every variant must be a carrier type. |
| `loom.union-position` | An inline `or` union outside an operation return, or outside a `commandHandler` / `queryHandler` result, or a workflow `create` result with an `error` variant (a payload field included); a named union outside a workflow `create` parameter or a union variant. |
| `loom.transport-type-position` | An event or payload record named as a type outside a transport boundary (a workflow `create`, a handler's contract, a union variant) — a stored field or a domain signature. |
| `loom.union-read-undiscriminated` | A member read (`r.code`) or an operation call (`r.touch()`) straight through an `or`-union value — an `or`-returning operation's result — outside a variant `match` arm. Discriminate it first (`match r { Order o => o.code, else => … }`). |
| `loom.generic-arg-not-carrier` | A non-carrier or nested carrier argument to `paged`. |
| `loom.generic-position` | A generic carrier outside a transport position. |

---

## 5. Producer-side boundary

A union's *wire contract* — its DTO/schema and the serialization — is fully
generated on every backend. The two surfaces differ in who selects the variant:

- **Exception-less operation returns** (`placeOrder(): OrderId or NotFound`) are
  producer-selected: the domain body returns the variant it chose, which the
  backend maps to the tagged wire (success) or an RFC-7807 ProblemDetails
  (error). Shipped across all five backends (rationale:
  [`proposals/exception-less.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/exception-less.md)).

### Returning a `match` — one tag per arm

A value `match` whose arms build different success variants of the declared
union is tagged per arm: each arm answers its own variant.  An `error` never is
an arm of a returned `match` (`loom.return-error`): it is answered with
[`fail`](language-reference/06-behavior-and-statements.md#fail--the-declared-error).

```ddd
operation close(kind: string, notes: string): Repaired or Replaced or Rejected {
  if kind == "reject" { fail Rejected { reason: title } }
  return match {
    kind == "repair" => Repaired { notes: notes },
    else => Replaced { part: notes }
  }
}
```

```ts
// node — <context>/ticket.ts
if (kind === "reject") {
  return { type: "Rejected", ...(({ reason: this._title })) };
} else {
  if (kind === "repair") {
    return { type: "Repaired", ...(({ notes: notes })) };
  } else {
    return { type: "Replaced", ...(({ part: notes })) };
  }
}
```

.NET and Java construct each arm's own `<Union>_<Tag>` record, Python returns
each arm's tagged dict, and the variant form (`match r { A a => …, B b => … }`)
dispatches on the subject the same way.  Lowering records the arm variants on
the `return` (`armVariants`); `distributeUnionReturn`
(`src/ir/util/union-return.ts`) expands it into one tagged `return` per arm.

The match must be exhaustive — an `else`, or a variant form naming every
variant of its subject.  A case with no arm has no variant to answer, so the
operation is refused (`loom.union-return-match-nonexhaustive`).

A routed handler or workflow `create` answering `T or E` tags its arms the
same way.  An arm may hold another `match`, or a name whose type is itself a
union, which is re-dispatched on its own variants; both render on node only.
An arm whose variant cannot be told (a union-typed call) is refused under the
same code.

```ddd
query Find { code: string }
queryHandler Find(q: Find): string or Backorder or OutOfStock {
  if q.code == "" { fail OutOfStock { code: q.code } }
  let r = Shelf.reserve(q.code, 1)            // Reserved or Backorder
  return match r {
    Reserved ok => ok.code,
    Backorder later => later
  }
}
```

```ts
// node — <context>/dispatch.ts
switch (r.type) {
  case "Reserved": {
    const ok = r;
    handlerResult = { type: "string", value: ok.code };
    break;
  }
  case "Backorder": {
    const later = r;
    handlerResult = { type: "Backorder", ...(later as Record<string, unknown>) };
    break;
  }
}
```

### Matching a union in a backend body

The statement `match` runs statements per variant in an operation / `create` /
`destroy`, a domain-service operation, a workflow `create` / `on`, or a
handler; the value form (`let t = match r { Order o => o.code, … }`) fits
anywhere, a pure fold or `function` included.  Reading a union without either
is refused (`loom.union-read-undiscriminated`).

```ddd
domainService Pricing {
  operation quote(code: string): Receipt or Rejected { … }
}
workflow Settle {
  create(orderId: Order id, code: string) {
    let q = Pricing.quote(code)
    match q {
      Receipt rc => { send TouchOrder { id: orderId } }
      Rejected e => { send TouchOrder { id: orderId } }
    }
  }
}
```

```ts
// <context>/<workflow>.workflow.ts (node) — the union's `type` discriminates
const q = Pricing.quote(code);
switch (q.type) {
  case "Receipt": {
    const rc = q;
    await dispatchTouchOrder(work, { id: orderId });
    break;
  }
  case "Rejected": {
    const e = q;
    await dispatchTouchOrder(work, { id: orderId });
    break;
  }
}
```

.NET switches over the `<Union>_<Tag>` carrier records, Java arrow-switches
over the sealed union, Python probes the tagged dict's `type`.  Phoenix runs a
`case` over the tagged tuple the call answers (`{:ok, value}` /
`{:error, "Tag", fields}`) as one with-clause; it refuses a union of two success
variants, whose untagged `{:ok, value}` tuples it cannot tell apart, and the
`if` statement's sub-shapes (`loom.elixir-match-stmt-unsupported`).

## What's deferred

- **Merge-patch update** semantics (presence is the generated update's rule,
  not an `option` type — D-ABSENCE-MODEL, #4109).
  (Exception-less **operation returns** of unions have shipped — see §5.)
- **User-declared generic payloads** beyond the blessed `paged`.
- **Multi-arg generics** and row polymorphism over payloads.
