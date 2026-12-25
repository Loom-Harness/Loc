# 18. Testing

In-language tests live beside the domain they exercise. A `test "…" { }` block on an aggregate, value object or domain service is an **executable unit test** of pure domain logic; the same block nested directly in a `context` (or hoisted anywhere with `for <Context>`) is an **in-process integration test** over the wired repositories; a `test e2e "…" against <Deployable> { }` drives a *running* deployable end-to-end. One `expect(<actual>).<matcher>(…)` assertion vocabulary serves all three, and the e2e **surface is chosen automatically from the target deployable's platform** — a backend target lowers to a vitest+fetch suite, a frontend target to a Playwright spec over generated page objects. Reach for it when you want the spec generated and traced alongside the code it covers.

> **Grammar:** `TestBlock` (`test … [for <Subject>] [verifies TC] [as { … }] { }`), `TestSubject` (`Aggregate | ValueObject | DomainService | BoundedContext`), `TestE2E` (`test e2e … against … [verifies TC] [as { … }]`), `TestPrincipal` (`as { claim: value, … }` — a head clause or a body line), `TestStatement`, `ExpectStmt` · **Matchers:** [`src/util/intrinsic-matchers.ts`](../../src/util/intrinsic-matchers.ts) · **Validators:** `loom.test-needs-target`, `loom.test-redundant-for`, `loom.context-test-unsupported`, `loom.test-principal-{placement,value,duplicate-claim}` ([`src/language/validators/test-placement.ts`](../../src/language/validators/test-placement.ts)); `loom.test-principal-{no-user,unknown-claim,claim-type}`, `loom.e2e-principal-{claim-not-carried,oidc,ui}` ([`src/ir/validate/checks/test-principal-checks.ts`](../../src/ir/validate/checks/test-principal-checks.ts)); `loom.aggregate-test-context`, `loom.integration-find-must-bind`, `loom.e2e-unsupported-statement`, `loom.e2e-unresolved-ref`, `loom.e2e-unresolved-call`, `loom.e2e-unknown-{aggregate,method,workflow}` ([`src/ir/validate/checks/test-checks.ts`](../../src/ir/validate/checks/test-checks.ts)); `expect`/matcher arity ([`src/language/validators/match.ts`](../../src/language/validators/match.ts)) · **Docs:** [`../testing.md`](../testing.md), [`../traceability.md`](../traceability.md), [`../conformance.md`](../conformance.md), [`../old/proposals/test-placement.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/test-placement.md)

> **Output sourcing.** Every fragment below is generated from one scratch `SalesSystem` (`node bin/cli.js generate system tests.ddd -o out`): a `Sales` context with a `Money` value object, `Product` / `Order` aggregates, a `Pricing` domain service, one hoisted and one context-level `test`, and two `test e2e` blocks — one `against api` (node), one `against webApp` (react); a second `dotnet` deployable supplies the xUnit tabs.

## `test "…"` — an in-process unit test

`test name=STRING ('for' target)? ('verifies' TraceId)? { TestStatement* }`. Nested in an **aggregate**, **value object** or **domain service**, the enclosing declaration is the subject. The body may `let`, construct (`Order.create(…)`, `Money { … }`), call operations and pure functions, and `expect`. A statement that mutates aggregate state from the test itself (`n := 2`) or guards it (`precondition` / `requires` / `emit`) is rejected with `loom.aggregate-test-context` — the test has no `this`. The optional `verifies TC-xxx` back-links the test to a `testCase` in the traceability graph ([Requirements & traceability](19-requirements-traceability.md)).

```ddd
valueObject Quantity {
  amount: decimal
  unit: string
  invariant amount >= 0
  test "a quantity keeps its amount" {
    let q = Quantity { amount: 5.00, unit: "kg" }
    expect(q.amount).toBe(5.00)
  }
}

aggregate Order is optimisticallyConcurrent, has crud {
  customerId: string
  status: OrderStatus
  contains lines: OrderLine[]
  entity OrderLine { productId: Product id  qty: int }
  operation addLine(productId: Product id, qty: int) { precondition qty > 0  lines += OrderLine { productId: productId, qty: qty } }
  operation confirm() { precondition lines.count > 0  status := Confirmed }

  test "adding a line then confirming yields a confirmed order" verifies TC-001 {
    let order = Order.create(customerId: "c-1", status: Draft)
    order.addLine("00000000-0000-0000-0000-000000000002", 2)
    order.confirm()
    expect(order.status).toBe(Confirmed)
    expect(order.lines.count).toBe(1)
    expect(order.addLine("00000000-0000-0000-0000-000000000002", 0)).toThrow()
  }
}

domainService Pricing {
  operation lineTotal(unit: Money, qty: int): decimal { return unit.amount * qty }
  test "lineTotal multiplies" {
    expect(Pricing.lineTotal(Money { amount: 2.50, currency: "USD" }, 4)).toBe(10.00)
  }
}
```

The block lowers to one runnable spec per subject, emitted next to the domain class on **all five backends** (`<ctx>/order.test.ts` on node; `Tests/<App>.Tests/Orders/OrderTests.cs` on .NET, with value objects under `ValueObjects/` and domain services under `Services/`; `src/test/java/…/<ctx>/domain/OrderTests.java` on Java; `tests/<ctx>/test_order.py` on Python; `test/<ctx>/order_test.exs` on Elixir). Enum literals resolve to the generated enum, id strings to the branded constructors, and `.count` becomes the backend-native length.

::: tabs backend
== node
```ts
// api/sales/order.test.ts
import { describe, it, expect } from "vitest";
import { Order } from "./order";
import { OrderStatus } from "./value-objects";
import { DisallowedError, DomainError, ForbiddenError } from "../kernel/errors";

// A bare toThrow(): passes only on a domain rejection; any other error is rethrown.
function expectDomainRejection(call: () => unknown): void { /* … */ }

describe("Order", () => {
  it("adding a line then confirming yields a confirmed order", () => {
    const order = Order.create({ customerId: "c-1", status: OrderStatus.Draft });
    order.addLine("00000000-0000-0000-0000-000000000002", 2);
    order.confirm();
    expect(order.status).toBe(OrderStatus.Confirmed);
    expect(order.lines.length).toBe(1);
    expectDomainRejection(() => { order.addLine("00000000-0000-0000-0000-000000000002", 0); });
  });
});
```
```ts
// api/sales/pricing.test.ts — the domain-service subject
describe("Pricing", () => {
  it("lineTotal multiplies", () => {
    expect(Pricing.lineTotal(new Money(2.50, "USD"), 4)).toBe(10.00);
  });
});
```
== dotnet
```csharp
// api_dotnet/Tests/ApiDotnet.Tests/Orders/OrderTests.cs — xUnit + AwesomeAssertions
public sealed class OrderTests
{
    [Fact(DisplayName = "adding a line then confirming yields a confirmed order")]
    public void Adding_a_line_then_confirming_yields_a_confirmed_order()
    {
        var order = Order.Create(customerId: "c-1", status: OrderStatus.Draft);
        order.AddLine(new ProductId(Guid.Parse("00000000-0000-0000-0000-000000000002")), 2);
        order.Confirm();
        order.Status.Should().Be(OrderStatus.Confirmed);
        order.Lines.Count.Should().Be(1);
        Assert.Throws<DomainException>(() => { order.AddLine(new ProductId(Guid.Parse("00000000-0000-0000-0000-000000000002")), 0); });
    }
}
```
```csharp
// Tests/ApiDotnet.Tests/Services/PricingTests.cs
[Fact(DisplayName = "lineTotal multiplies")]
public void LineTotal_multiplies()
{
    Pricing.LineTotal(new Money(2.50m, "USD"), 4).Should().Be(10.00m);
}
```
::: end

The test name becomes the vitest `it(...)` label verbatim; on xUnit it is both the `[Fact(DisplayName = …)]` and a snake-cased method name. The subject name is the `describe(...)` / class scope.

### Gates and the actor

A unit test runs as the **test principal** ([D-GENERATED-TESTS](../decisions/D-GENERATED-TESTS.md)): one actor built from `user { … }`, with every permission the catalogue declares. An operation's `requires` gates run in the unit test as they run over HTTP: the route checks a leading `requires` before it calls the domain method, so a test that calls the method checks it too, against that actor. The default actor passes; a test about authorization names its actor in the head, `as { … }`, and the gate refuses it with the same rejection a `requires` raises, which a bare `toThrow()` accepts.

```ddd
subdomain Selling {
  permissions { refund }
  context Selling {
    aggregate Order is optimisticallyConcurrent {
      status: string = "new"
      operation refund() requires currentUser.permissions.contains(permissions.refund) {
        status := "refunded"
      }
      test "the default test principal passes a requires gate" {
        let o = Order.create()
        o.refund()
        expect(o.status).toBe("refunded")
      }
      test "a principal without the permission is refused by the requires gate" as { permissions: [] } {
        let o = Order.create()
        expect(o.refund()).toThrow()
      }
    }
  }
}
```

```ts
// node — <ctx>/order.test.ts
function requireGate(allowed: boolean, message: string): void {
  if (!allowed) throw new ForbiddenError(message);
}

it("a principal without the permission is refused by the requires gate", () => {
  const testPrincipal = (): import("../auth/user-types").User =>
    ({ id: "00000000-0000-0000-0000-000000000001", role: "role", permissions: [], email: "email" });
  const o = Order.create({ … });
  expectDomainRejection(() => { (requireGate((testPrincipal().permissions).includes("selling.refund"), "Forbidden: currentUser.permissions.contains(permissions.refund)"), o.refund()); });
});
```

.NET, Java and Python wrap the call the same way (`Gated(…)`, `gated(…)`, `_gated(…)`); on elixir the pure core runs the operation's gates itself and takes the test's actor as its last argument. Only an aggregate unit test takes the clause, and only in its head: a value object or a domain service has no actor, and switching actors mid-test is the context rung's.

### Placement — `for <Subject>`

A `test` may live outside its subject. Reachability is not a home: the `for` head names the subject exactly when nothing encloses it.

| Where the `test` sits | `for` | Subject |
|---|---|---|
| nested in an aggregate / value object / domain service | forbidden (`loom.test-redundant-for`) | the enclosing declaration |
| nested in a `context`, no `for` | — | the **context** (integration test, below) |
| nested in a `context`, `for <Agg\|VO\|Service>` | required to hoist | that declaration — lands in its file (`order.test.ts` above also carries the hoisted test) |
| nested in a `context`, `for <that context>` | redundant (`loom.test-redundant-for`) | the context |
| at file root | required (`loom.test-needs-target`) | the named subject |

```ddd
context Sales {
  aggregate Order has crud { … }
  test "an order starts as Draft" for Order {           // hoisted — emitted into order.test.ts / OrderTests.cs
    let order = Order.create(customerId: "c-2", status: Draft)
    expect(order.status).toBe(Draft)
  }
}
```

**A test file must be imported.** File-root tests can live in their own file (conventionally `tests/*.ddd`), but nothing scans that directory: the project is exactly the import graph reachable from the entry file, so a `tests/order.ddd` that no file `import`s is silently ignored — no diagnostic, no emitted test. Import it from the entry file:

```ddd
// main.ddd
import "./tests/order.ddd"   // without this line the tests in it never run
```

### Context integration tests

A `test` nested directly in a `context` (no `for`) is an **in-process integration test** — it boots the context's repositories against a real Postgres (`TEST_DATABASE_URL`, migrations applied) with **no HTTP**, so cross-aggregate persistence can be asserted without a deployable. Emitted on node, python, dotnet, java, and elixir (`test/<ctx>.integration.test.ts`, `Tests/<App>.Tests/<Ctx>IntegrationTests.cs`, …); a context hosted only on a frontend deployable warns `loom.context-test-unsupported`.

```ddd
context Sales {
  test "a saved order can be read back" {
    let o = Order.create(customerId: "c-3", status: Draft)
    let read = Order.find(o.id)
    expect(read.customerId).toBe("c-3")
  }
}
```

The persistence vocabulary is the aggregate-rooted `<Agg>.get(id)` / `find(id)` / `all()` (a `let`-bound read — inside `expect(...)` it is `loom.integration-find-must-bind`); a factory-`let` is saved for you. Emitted (node):

```ts
// api/test/sales.integration.test.ts
beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/api" });
  await migrate(drizzle(pool, { schema }), { migrationsFolder: "./migrations" });
});
// isolated(…) runs one test inside a transaction that is rolled back at its end

describe("Sales (integration)", () => {
  it("a saved order can be read back", () =>
    isolated(async () => {
      const o = Order.create({ customerId: "c-3", status: OrderStatus.Draft });
      await repos.order.save(o);
      const read = (await repos.order.findById(o.id))!;
      expect(read.customerId).toBe("c-3");
    }));
});
```

> A call through the aggregate's plural name (`Orders.save(o)` / `Orders.get(…)`) is **not** part of this vocabulary and is refused with `loom.integration-repository-call` — read at the aggregate (`Order.find(id)`) and let the factory save.

### Running as a principal

Under an `auth: required` deployable the repositories read the request principal — a `tenantOwned` aggregate is stamped and scoped by its tenant claim, a gate or a `currentUser`-reading stamp reads its claims. A context integration test therefore always runs as one: the **test principal**, the same actor a unit test passes to a `currentUser`-reading operation ([D-GENERATED-TESTS](../decisions/D-GENERATED-TESTS.md)). It carries one value per `user { … }` field and has full access by default: the fixed id `00000000-0000-0000-0000-000000000001` (an `id` string, a `guid` or an `X id` claim), a string claim's own name (`tenantId: "tenantId"`), every permission the system's catalogue declares for a `permissions: string[]` claim and the claim's own name as the one element of any other string list, an enum's first member, `0`, `false`, the epoch, and nothing for an optional claim. A test sets the claims it is about in an `as { … }` clause, and the same clause on a line of its own switches the principal for the statements after it — which is how one test shows that a second tenant cannot read what the first wrote:

```ddd
system P {
  user { id: guid  tenantId: string  roles: string[] }
  subdomain S { tenancy using Org  context C has handlers {
    aggregate Org has crud { name: string }
    aggregate Note is tenantOwned has crud { text: string }

    test "a note reads back" {                       // the test principal
      let n = Note.create(text: "hi")
      let r = Note.get(n.id)
      expect(r.text).toBe("hi")
    }
    test "beta cannot read acme's note" as { tenantId: "acme", roles: ["agent"] } {
      let n = Note.create(text: "acme only")
      as { tenantId: "beta" }                        // the lines below run as beta
      let r = Note.find(n.id)
      expect(r).toBeNull()
    }
  } }
  …
  deployable d { platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 4000  auth: required  tenant: user.tenantId }
}
```

Each backend binds the principal through the seam its own auth middleware binds a request's, so tenant stamps, scope filters and gates see it exactly as they would over HTTP. The principal is spelled whole, every claim at its value:

```ts
// node — test/c.integration.test.ts: runAsUser opens an ambient request frame, built from the
// claims the way auth/middleware.ts builds a request's
it("beta cannot read acme's note", () =>
  runAsUser({ id: "00000000-0000-0000-0000-000000000001", tenantId: "acme", roles: ["agent"] }, async () => {
    const n = Note.create({ text: "acme only" });
    await repos.note.save(n);
    await actAsUser({ id: "00000000-0000-0000-0000-000000000001", tenantId: "beta", roles: ["roles"] });
    const r = (await repos.note.findById(n.id))!;
    expect(r).toBeNull();
  }));
```

```python
# python — tests/test_c_integration.py: the ContextVar the auth middleware sets per request
async def test_beta_cannot_read_acme_s_note(session: AsyncSession) -> None:
    …
    _act_as(User(id="00000000-0000-0000-0000-000000000001", tenant_id="acme", roles=["agent"]))
    n = Note.create(text="acme only")
    if (__principal := ambient_principal()) is not None:
        n._stamp_on_create(__principal)
    await note_repo.save(n)
    await session.flush()
    _act_as(User(id="00000000-0000-0000-0000-000000000001", tenant_id="beta", roles=["roles"]))
    r = await note_repo.find_by_id(n.id)
    assert r is None
```

```csharp
// .NET — a RequestContext frame + the accessor AppDbContext's tenancy filters read
using var __principal = ActAs(new User(Id: System.Guid.Parse("00000000-0000-0000-0000-000000000001"), TenantId: "acme", Roles: new System.Collections.Generic.List<string> { "agent" }));
var opts = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(ConnString()).AddInterceptors(new AuditableInterceptor()).Options;
await using var db = new AppDbContext(opts, new HttpContextCurrentUserAccessor());
…
using var __principal1 = ActAs(new User(Id: System.Guid.Parse("00000000-0000-0000-0000-000000000001"), TenantId: "beta", Roles: new System.Collections.Generic.List<string> { "roles" }));
var r = await noteRepo.GetByIdAsync(n.Id);
r.Should().BeNull();
```

```java
// java — the thread's CurrentUserAccessor principal (cleared @AfterEach)
CurrentUserAccessor.actAs(new User(UUID.fromString("00000000-0000-0000-0000-000000000001"), "acme", List.of("agent")));
var n = Note.create("acme only");
noteRepository.save(n);
CurrentUserAccessor.actAs(new User(UUID.fromString("00000000-0000-0000-0000-000000000001"), "beta", List.of("roles")));
var r = noteRepository.findById(n.id()).orElse(null);
assertNull(r);
```

```elixir
# elixir — the actor every scoped context function takes
current_user = EWeb.Platform.Auth.as_principal(%{id: "00000000-0000-0000-0000-000000000001", tenant_id: "acme", roles: ["agent"]})
Process.put(:current_principal, current_user)
{:ok, n} = E.C.create_note(%{text: "acme only"}, current_user)
current_user = EWeb.Platform.Auth.as_principal(%{id: "00000000-0000-0000-0000-000000000001", tenant_id: "beta", roles: ["roles"]})
…
assert is_nil(r)
```

A claim names a field of the system's `user { … }` block (`loom.test-principal-unknown-claim`; no block at all is `loom.test-principal-no-user`) and takes fixed data of its type — a string literal for a `string`, `guid` or `<Agg> id` claim (a UUID for the last two), `true` or `false` for a `bool` one in a `test e2e` (`as { email: "hana@x.test", emailVerified: true }`), a list of string literals for a `string[]` one (`loom.test-principal-claim-type`; anything but a literal is `loom.test-principal-value`, a claim set twice `loom.test-principal-duplicate-claim`). The context rung takes a principal in the head and as a body line, an aggregate unit test in the head ([Gates and the actor](#gates-and-the-actor)); anywhere else the clause is `loom.test-principal-placement`. Without `auth: required` nothing reads a principal and none is bound.

## `test e2e "…" against <Deployable>` — a live end-to-end test

`test e2e name=STRING 'against' deployable=[Deployable] ('verifies' TraceId)? { … }` is a system-level test (declared in the `system` body, not inside an aggregate) that drives a deployment. The body talks to the deployable through a **magic dispatcher** — `api.<aggregate>.<verb>(…)` against a backend, `ui.<aggregate>.<verb>(…)` against a frontend — plus `let` and `expect`. Domain mutations and guards are rejected (`loom.e2e-unsupported-statement`); an e2e body resolves no domain names, so a bare enum value (`st: On` instead of `"On"`) is `loom.e2e-unresolved-ref` and an unknown function `loom.e2e-unresolved-call` (the conversions `money(…)`, `decimal(…)`, `string(…)`, `int(…)` are built in); an unknown aggregate / verb / workflow is caught against the deployable's hosted contexts (`loom.e2e-unknown-aggregate` — whose message names the deployable's workflows as well as its aggregates, `loom.e2e-unknown-method` — which also covers a folded projection's `byKey` / `list` and a workflow's three verbs, `loom.e2e-unknown-workflow`).

A request body carries **wire** values, so each literal must be the JSON form of the field's declared type, or `loom.e2e-body-type-mismatch` refuses it: an enum member as its string (`"Placed"`), a `datetime` as an ISO-8601 string, and a `money` as its fixed-scale string, `"2.50"` or `money("2.50")`. A bare number for a `money` field is refused, because every backend's money ingress takes the string form only. A `decimal` takes a JSON number.

The first segment after `api.` / `ui.` is the aggregate's **slug**: its plural when the [language dictionary](24-language-dictionary.md) declares one (`term Order { plural: Orders }` gives `api.orders` and `/api/orders`), and otherwise its name as written (`api.order`, `/api/order`). The examples below assume those terms.

| Form | Lowers to |
| --- | --- |
| `api.<aggregate>.create({ … })` | `POST /api/<slug>` with the body |
| `api.<aggregate>.getById(id)` | `GET /api/<slug>/{id}` |
| `api.<aggregate>.all(args?)` | `GET /api/<slug>`, the bare collection root; args ride the query string (`page`, `pageSize`, `sort`, `dir`) |
| `api.<aggregate>.update(id, body)` | `POST /api/<slug>/{id}/update` |
| `api.<aggregate>.destroy(id)` | `DELETE /api/<slug>/{id}`, asserted to answer `204` with an empty body |
| `api.<aggregate>.<operation>(id, body?)` | `POST /api/<slug>/{id}/<op_snake>` with the body, or `{}`; public operations only |
| `api.<aggregate>.history(id)` | `GET /api/<slug>/{id}/history`, on an aggregate that keeps a change trail |
| `api.<base>.getById(id)` / `.all()` | the polymorphic reads of an abstract base ([Inheritance](08-inheritance-and-polymorphism.md)); `getById` needs a `sharedTable` base |
| `api.<projection>.byKey(key)` / `.list()` | `GET /api/projections/<proj_snake>/{key}` and `GET /api/projections/<proj_snake>`; a parameterised query-time projection takes its parameters positionally, as the query string |
| `api.<workflow>.run({ … })` / `.instances()` / `.instance(key)` | the workflow's routes ([below](#driving-a-workflow--run--instances--instance)) |
| `api.<context>.<handler>(args…)` | an explicit `route` ([below](#calling-a-routed-handler)) |

`getBy` / `findBy` and criterion reads have no route of their own, so an e2e body reaches them through a routed `queryHandler`.

`all` returns the response body as it is. It is the paged envelope `{ items, page, pageSize, total, totalPages }` for a plain relational aggregate, a `sharedTable` subtype included, so a test reads `xs.items.length`. It is a bare array, with the paging args ignored, for an event-sourced aggregate, a `shape: document` or `shape: embedded` aggregate and an `ownTable` subtype.

A body speaks **wire**, not domain. A bare object literal (`{ a: 1, b: "x" }`) is the JSON request body.

A `let` bound to `api.<aggregate>.create(…)` or `.getById(…)` names its row wherever an `X id` is expected: as the id argument of a call, and in a request body, alone or in a list, where the field is declared `X id`.

```ddd
let ann = api.users.create({ name: "Ann" })
api.articles.create({ title: "First", author: ann, favoritedBy: [ann] })
```

```ts
const ann = await post(`${base}/api/users`, { name: "Ann" });
await post(`${base}/api/articles`, { title: "First", author: ann.id, favoritedBy: [ann.id] });
```

An `in { tenant: acme, reason: "ticket 4711" }` line sets the operating context of the requests after it. `tenant` names a `let` bound above (a tenant the test founded) or a registry `seed` row by label, and is sent the way the deployable's `tenant:` source says; `reason` (optional) is the access reason. It needs a tenancy and a backend target. A later `as { … }` line resets the context, so the new principal starts in its home tenant.

#### Calling a routed handler

An explicit `route <METHOD> <PATH> -> <Context>.<Handler>` binding in the api block (see [Apis, storage, resources, channels](14-apis-storage-resources-channels.md)) is reached through the **same two-level shape**, with the bounded CONTEXT in the slug position and the HANDLER in the method position — the spelling the route arrow already uses:

```ddd
api A has routes(of: D) {
  route POST "/echo/{text}"                   -> Sales.Echo
  route GET  "/sum/{a}/{b}"                   -> Sales.Sum
  route GET  "/orders/{orderId}/replacements" -> Sales.CountReplacing
}

test e2e "routed handlers answer" against d {
  expect(api.sales.echo("hi")).toBe("hi")
  expect(api.sales.sum(2, 3)).toBe(5)
  expect(api.sales.countReplacing("11111111-1111-4111-8111-111111111111")).toBe(0)
}
```

```ts
// e2e/HandlerTriad.e2e.test.ts
expect(await route("POST", `${base}/api/echo/${encodeURIComponent(String("hi"))}`)).toBe("hi");
expect(await route("GET", `${base}/api/sum/${encodeURIComponent(String(2))}/${encodeURIComponent(String(3))}`)).toBe(5);
expect(await route("GET", `${base}/api/orders/${encodeURIComponent(String("11111111-1111-4111-8111-111111111111"))}/replacements`)).toBe(0);
```

Arguments are **positional, in declared param order**. A param whose name is a `{token}` in the path substitutes into the URL; every other param rides the JSON request body — the same split each backend's explicit-route emitter performs. The method comes off the route, not off the verb name.

A wrong argument count is `loom.e2e-routed-handler-arity` (arguments bind positionally, so a miscount shifts every later one).  A param no `{token}` binds rides the query string on a `GET`/`DELETE` route — those methods carry no body — and the JSON body on the others.

An aggregate verb always wins: a routed handler is consulted only when the slug names no aggregate, or names one that does not have the verb. So a context whose name slugs like an aggregate changes no existing call.

Resolving the verb's name is only half the check. Every verb must also resolve to a route **this same compilation emits**, or it is `loom.e2e-unrouted-verb`, whose message names the aggregate, the verb and the fix. Several routes are conditional: `POST /api/<slug>` needs a canonical `create` (hand-written or `has crud`), `DELETE /api/<slug>/{id}` an unnamed `destroy`, and `GET /api/<slug>/{id}/history` a change trail. The check reads `deriveAggregateOperations` (`src/ir/util/api-surface.ts`), the derivation every backend's route builder renders from. On the `ui` side the same code covers the page objects, which drive exactly `create` (only where the scaffolded `New` page exists), `getById` and public operations.

### Against a backend — vitest + fetch

```ddd
test e2e "create, add a line to, and confirm an order" against api {
  let prod = api.products.create({ sku: "WIDGET-2", price: { amount: 5.00, currency: "USD" } })
  let ord  = api.orders.create({ customerId: "c-9", status: "Draft" })
  api.orders.addLine(ord, { productId: prod.id, qty: 3 })
  api.orders.confirm(ord)
  let read = api.orders.getById(ord)
  expect(read.status).toBe("Confirmed")
  expect(read.lines.length).toBe(1)
  api.orders.destroy(ord)
  expect(api.orders.getById(ord)).toThrow(404)
}
```

`api.<agg>.create(...)` → `POST /api/<plural>`, `getById` → `GET /api/<plural>/{id}`, an operation `addLine` → `POST /api/<plural>/{id}/add_line`, `destroy` → `DELETE /api/<plural>/{id}` (asserted as 204 + empty body).

**Status assertions.** `expect(<api-call>).toThrow()` passes on any non-2xx answer; `toThrow(<status>)` pins the status. A broken `precondition`, `invariant` or `check` answers **422** (400 is for a malformed body) and a missing aggregate **404**, on every backend.

**Optimistic concurrency — `{ ifMatch: v }`.** The `update` of an `optimisticallyConcurrent` aggregate takes an optional third argument that sends the `If-Match` precondition header, so a stale write is drivable from an e2e body (a named operation takes it third, after the id and body; the canonical `destroy` takes it second, after the id):

```ddd
let read = api.notes.getById(n)
api.notes.update(n, { text: "second" }, { ifMatch: read.version })
expect(api.notes.update(n, { text: "lost" }, { ifMatch: read.version })).toThrow(409)
```

```ts
await postIfMatch(`${base}/api/notes/${n.id}/update`, { text: "second" }, read.version);
// …which sends  if-match: "<version>"  — the quoted entity-tag every backend parses
```

The stale write answers 409 with the `detail` `"Note <id> was modified by another request"` on every backend ([RS-40](../conformance-semantics.md)). Any other shape — another key, a fourth argument, or `ifMatch` on an operation other than a versioned `update` (the one route all five backends read the header on) — is `loom.e2e-call-options`, rather than being dropped. A workflow call takes the same option as its second argument — `api.renameBoth.run({ … }, { ifMatch: v })` — to send a header the workflow's saves must ignore: a body is not a request about one row, so each row it loaded is checked against the version its own handle loaded. The suite reads its base URL from `E2E_<DEPLOYABLE>_BASE` (defaulting to the compose port) and forwards a principal when the target is `auth: required` — `E2E_BEARER_TOKEN` (OIDC) or `E2E_DEV_CLAIMS` (base64-JSON into `x-dev-claims`), unless the block declares its own (below).

The call's shape is checked against the request it renders. An operation, `create` or workflow `run` body must carry every parameter or field that is not optional (`loom.e2e-missing-required-field`; no argument is the empty body). An argument the request never carries is `loom.e2e-call-arity`. A `toThrow(<status>)` no rejection can carry is `loom.e2e-impossible-status`: a status outside 400–599, or 404 for an id that is not a UUID, which is refused as malformed (422).

**A block's own principal — `as { … }`.** A `test e2e` block takes the same clause as a context test, as a head clause and as a body line, so a model-level test can assert what a *second* principal is refused or shown:

```ddd
aggregate Ticket has crud {
  title: string
  note: string mask unless currentUser.roles.contains(admin)
  status: string immutable
  operation close() requires currentUser.role == agent { status := "closed" }
}

test e2e "a viewer sees the note redacted and cannot close" against d as { role: "agent", roles: ["admin"] } {
  let t = api.tickets.create({ title: "printer", note: "pw", status: "open" })
  as { role: "viewer", roles: [] }
  let r = api.tickets.getById(t)
  expect(r.note).toBeNull()                 // mask unless → redacted for the viewer
  expect(api.tickets.close(t)).toThrow(403) // requires → refused for the viewer
}
```

```ts
// e2e/H.e2e.test.ts — the claims ride the dev-stub header of every request below
let principal: Record<string, unknown> | null = null;
function authHeaders(): Record<string, string> {
  …
  const claims = principal !== null ? JSON.stringify(principal) : process.env.E2E_DEV_CLAIMS;
  if (claims) headers["x-dev-claims"] = Buffer.from(claims).toString("base64");
  return headers;
}

it("a viewer sees the note redacted and cannot close against d", async () => {
  const base = ENDPOINTS.d;
  principal = { role: "agent", roles: ["admin"] };
  await resetState(base);
  const t = await post(`${base}/api/tickets`, { title: "printer", note: "pw", status: "open" });
  principal = { role: "viewer", roles: [] };
  const r = await get(`${base}/api/tickets/${t.id}`);
  expect(r.note).toBeNull();
  await expect(async () => { await post(`${base}/api/tickets/${t.id}/close`, {}); }).rejects.toThrow(/→ 403\b/);
});
```

Every dev-stub verifier merges the header over its built-in identity, so the clause sets only the claims it names. The header carries `string` and `string[]` claims only, optional or not (a clause that omits an optional claim runs as a principal lacking it), so any other claim in an e2e principal is `loom.e2e-principal-claim-not-carried`; a system with `auth { oidc }` verifies bearer tokens and ignores the header, so the clause there is a token minted for exactly its claims — `ddd conform --suite` mints one per distinct clause and hands the suite a map in `E2E_PRINCIPAL_TOKENS` (a block whose principal has no token fails with the claims it lacks one for), and any `string`, `guid`, `X id` or `string[]` claim is settable; and a `ui` (Playwright) block signs in once per suite, so it takes no per-block principal (`loom.e2e-principal-ui`). A block with no clause in a suite that uses one runs as the env principal.

```ts
// e2e/SalesSystem.e2e.test.ts — emitted once at the output root
const ENDPOINTS: Record<string, string> = {
  api: process.env.E2E_API_BASE ?? "http://localhost:3000",
  api_dotnet: process.env.E2E_API_DOTNET_BASE ?? "http://localhost:3002",
  web_app: process.env.E2E_WEB_APP_BASE ?? "http://localhost:3001",
};
// post / get / remove helpers elided — they fetch, check status before parsing, throw on !ok.

describe("SalesSystem e2e", () => {
  it("create, add a line to, and confirm an order against api", async () => {
    const base = ENDPOINTS.api;
    const prod = await post(`${base}/api/products`, { sku: "WIDGET-2", price: { amount: 5.00, currency: "USD" } });
    // …
  });
});
```

> The api-e2e suite is emitted as a single vitest+fetch file regardless of backend platform (it talks HTTP, so it is target-language-neutral) — there is no per-backend xUnit/ExUnit api-e2e variant. Only the in-process `test` blocks diverge per backend.

**Response reads are checked against what the route answers** (`loom.e2e-unknown-response-field`), whether the read goes through a `let` binding or straight off the call. A `getById` read is judged against the aggregate's api-read wire shape. A `create` answers `201 { id }` on all five backends, never the row, so `id` is the only field a create result carries:

```ddd
let w = api.widgets.create({ code: "A" })
expect(w.code).toBe("A")           // refused: 'w.code' is undefined at run time
expect(w.note).toBeAbsent()        // refused: green only because '{ id }' has no 'note' key
let r = api.widgets.getById(w)     // read the row back instead
expect(r.code).toBe("A")
expect(r.note).toBeNull()          // an absent optional is an explicit null on the wire
```

```ts
const w = await post(`${base}/api/widgets`, { code: "A" });      // → { id: "…" }
const r = await get(`${base}/api/widgets/${w.id}`);               // → { id, code, note: null, version }
expect(r.code).toBe("A");
expect(r.note).toBeNull();
```

### `advance` — moving time

`advance <duration>` (`advance 31d`, `advance 25h`, `advance 500ms`) moves the clock of every running backend forward, so a test reaches an expiry, a due date or a timer without waiting for it.

```ddd
test e2e "an invoice goes overdue when time passes" against api {
  let inv = api.invoices.create({ number: "I-1", dueAt: now() + days(30) })
  expect(api.invoices.markOverdue(inv)).toThrow(422)   // precondition dueAt < now()
  advance 31d
  api.invoices.markOverdue(inv)
}
```

```ts
const inv = await post(`${base}/api/invoices`, { number: "I-1", dueAt: new Date(Date.parse(new Date(wallNow() + clockMs).toISOString()) + ((30) * 86400000)).toISOString() });
await expect(async () => { await post(`${base}/api/invoices/${inv.id}/mark_overdue`, {}); }).rejects.toThrow(/→ 422\b/);
await advance(2678400000); // advance 31d
await post(`${base}/api/invoices/${inv.id}/mark_overdue`, {});
```

The rules:

- There is one clock. It is what `now()`, `today()`, stamps, expiry and timer periods read, in generated and hand-written code alike. `now()` in the test body after an `advance` reads it too.
- An advance is downtime the timers slept through: each timer with a boundary inside it fires **once**, before `advance` returns. `advance 31d` over a daily `cron:` gives one tick, not 31. An event's listeners still run as they normally do.
- Every block starts back on the wall clock.
- Token expiry stays on the wall clock, so advancing never signs the test out. What the database clock measures does not move either: a request-dedupe key's 24 hours.
- The backend serves the clock only under the test reset's opt-in (`TEST_RESET=1` with a `TEST_RESET_TOKEN`, and the suite holding the same token against a loopback address); without it the block fails and says so. A production process has no way to move time. The entry is `H6-clock` in the [harness contract](../harness-contract.md).
- `advance` is written in a `test e2e` against a backend. A unit `test` or a ui block is `loom.e2e-advance-placement`, and a frozen backend is `loom.target-frozen-unsupported`.

On node the clock is `platform/test-clock.ts`, emitted only for a model whose tests move time.

### `settle` — waiting for listeners

A reply does not wait for the listeners of the events it raised. `settle` does: it returns once every listener has finished, and fails the block if one parked (ran out of retries). `expect(settle).toPark()` settles and requires a parked one. `fail send <Record>` makes every workflow send of that record fail for the rest of the block.

```ddd
test e2e "a failing send parks the reaction" against api {
  let order = api.orders.create({ stock: stock.id, qty: 3 })
  fail send TakeStock
  api.orders.place(order)
  expect(settle).toPark()
  expect(api.stocks.getById(stock).reserved).toBe(0)
}
```

```ts
await failSend(["Sales.TakeStock"]);
await post(`${base}/api/orders/${order.id}/place`, {});
expect((await settle()).length).toBeGreaterThan(0);
```

The rules:

- `settle` waits for the outbox of every live backend. A message still inside a broker between two deployables is not in any outbox, so it is not waited for.
- A waiting retry is made due at once, so a failing listener parks after its attempts without waiting out their backoff.
- Each listener that parks is reported once, and a block reports only what parks during it. A failed send stops failing when the block ends.
- `fail send` names a record some workflow sends (`loom.settle-fail-send-unknown`); qualify it (`fail send Sales.TakeStock`) when two contexts declare the name.
- The hooks share the test reset's opt-in, token and loopback rule, as `advance` does. They are `H7-delivery` in the [harness contract](../harness-contract.md).
- All three are written in a `test e2e` against a backend (`loom.settle-placement`); a frozen backend is `loom.target-frozen-unsupported`.

### Driving a workflow — `run` / `instances` / `instance`

A `test e2e` body reaches the **orchestration tier** through the workflow's own name in the slug position. Three verbs, onto the three routes every backend already mounts (`POST /api/workflows/<snake>`, `GET …/instances`, `GET …/instances/{key}`):

```ddd
test e2e "the command create persists a saga row and the reactor folds it" against d {
  let ord = api.orders.create({ sku: "SKU-1", status: "Placed" })
  api.fulfillment.run({ orderId: ord.id })

  let running = api.fulfillment.instances()
  expect(running.length).toBe(1)
  let started = api.fulfillment.instance(ord)
  expect(started.status).toBe("Pending")

  // The reactor's fold, over the wire: `ship()` emits, `on(e: OrderShipped)`
  // folds, and the SAME row reads back changed.
  api.orders.ship(ord)
  let shipped = api.fulfillment.instance(ord)
  expect(shipped.status).toBe("Shipped")
  expect(shipped.attempts).toBe(1)
}
```

```ts
// e2e/WorkflowCreateState.e2e.test.ts
const ord = await post(`${base}/api/orders`, { sku: "SKU-1", status: "Placed" });
await post(`${base}/api/workflows/fulfillment`, { orderId: ord.id });
const running = await get(`${base}/api/workflows/fulfillment/instances`);
expect(running.length).toBe(1);
const started = await get(`${base}/api/workflows/fulfillment/instances/${ord.id}`);
expect(started.status).toBe("Pending");
```

- `run(body?)` POSTs the workflow's **command** route; the single argument is the facade's `create` params by name, exactly like `api.<aggs>.create({…})`. It answers `204`, so bind it only if you want the empty body.
- `instances()` lists the persisted correlation rows; `instance(key)` reads one by its **correlation key**. Both return the workflow's instance wire shape — the correlation field plus its state fields — which is what makes a folded saga's scalars assertable.
- Like every other e2e accessor, a `let`-bound argument gets `.id` appended: `api.fulfillment.instance(ord)` reads `…/instances/${ord.id}`.
- The slug is the workflow's name (`fulfillment` / `schedule_visit`); the emitted path is always `snake`. An **aggregate** slug wins a collision, so no existing call changes meaning.

Both halves are route-contract checked (`loom.e2e-unrouted-verb`), because both routes are conditional: an **event-triggered** workflow is a reactor the in-process dispatcher starts and mounts no `POST`, so `.run()` on one is refused (drive the operation that emits its trigger event instead); a workflow with **no correlation field** persists no row, so `.instances()` / `.instance(key)` on one is refused. The two conditions are independent — a reactor still has readable instances, and a stateless command workflow still has a `run`.

The **body and the read are checked too**, against the same inputs the backends build their DTOs from — `wf.params` for `<Wf>Request`, `instanceWireShape` for `<Wf>InstanceResponse`:

- `api.<wf>.run(…)`, `.instances()` and `.instance(key)` call the workflow's default path (`/workflows/<wf>…`). Where the target's server mounts no such route — no served api covers the workflow with `has routes(of: …)` or writes that route — the call is `loom.e2e-unrouted-verb`; a route written at another path is called as `api.<context>.<handler>(…)`.
- `api.<wf>.run({…})` — a key the facade does not declare is `loom.e2e-unknown-body-key`, and an omitted required parameter `loom.e2e-missing-required-field`. Note the asymmetry, which the two messages state: a **missing** key really does fail the schema (422), but an **extra** one does not — `<Wf>Request` is a plain object schema on every backend, so an unknown key is silently dropped and the POST still answers `204`. The body sends something the workflow never receives, and an assertion resting on it goes green having proved nothing. A parameter carrying an `= default` is still required on the wire: the default is applied in the body, after the schema has already run.
- `let one = api.<wf>.instance(key)` — a read of a field the row does not carry is `loom.e2e-unknown-response-field`. Readable is the correlation field followed by the state fields, in declaration order. `instances()` is deliberately **not** judged: its binding is a JSON array, so a member on it (`running.length`) is an array member and not an instance field, exactly as an aggregate's `all()` is excluded for its paged envelope.


### Against a frontend — Playwright over page objects

The *same* DSL, retargeted at a frontend deployable, lowers to a Playwright spec. `ui.<agg>.create(...)` walks the generated List → New → Detail page objects; `getById` re-opens the Detail page; an operation calls the detail-page method. No fetch — it drives the rendered UI.

```ddd
test e2e "place and confirm an order through the UI" against webApp verifies TC-001 {
  let prod = ui.products.create({ sku: "UI-WIDGET", price: { amount: 5.00, currency: "USD" } })
  let ord  = ui.orders.create({ customerId: "c-8", status: "Draft" })
  ui.orders.addLine(ord, { productId: prod.id, qty: 2 })
  ui.orders.confirm(ord)
  let read = ui.orders.getById(ord)
  expect(read.status).toHaveText("Confirmed")
  expect(read.lines).toHaveCount(1)
}
```

```ts
// web_app/e2e/SalesSystem.ui.spec.ts
import { test, expect } from "./fixtures";
import { ProductListPage } from "./pages/product";
import { OrderListPage, OrderDetailPage } from "./pages/order";

test("place and confirm an order through the UI", async ({ page }) => {
  const productList = await new ProductListPage(page).goto();
  const newProduct = await productList.create();
  await newProduct.fill({ sku: "UI-WIDGET", price: { amount: 5.00, currency: "USD" } });
  const prod = await newProduct.submit();
  const orderList = await new OrderListPage(page).goto();
  const newOrder = await orderList.create();
  await newOrder.fill({ customerId: "c-8", status: "Draft" });
  const ord = await newOrder.submit();
  await (await new OrderDetailPage(page, ord.id).goto()).addLine({ productId: prod.id, qty: 2 });
  await (await new OrderDetailPage(page, ord.id).goto()).confirm();
  const read = await new OrderDetailPage(page, ord.id).goto();
  await expect(read.field("status")).toHaveText("Confirmed");
  await expect(read.linesRows()).toHaveCount(1);
});
```

The spec is written to `<frontend-deployable>/e2e/<SystemName>.ui.spec.ts`, next to its Playwright config; run it with `npx playwright test` from that `e2e/` directory.

Assert against a **`getById`-bound** read, as above. A locator assertion taken straight off a `ui` `create` result (`let o = ui.orders.create({…})` … `expect(o.reference).toHaveText("…")`) lowers to that same read inlined — `(await new OrderDetailPage(page, o.id).goto()).field("reference")` — because the submitted form returns only `{ id }`: the row is re-opened, never read off the create result. (The `api` side has no such rewrite — see the response-read check above.)

`ui.workflows.<name>(…)` resolves through the generated workflow page object. The page objects (`web_app/e2e/pages/<agg>.ts`) are emitted from the same UI shape under [`src/generator/_frontend/`](../../src/generator/_frontend/) and shared across the frontends.

## Automatic api-vs-ui dispatch

There is **no DSL keyword** selecting the surface — the test's kind comes from the **target deployable's platform** (`descriptorFor(platform).isFrontend`): a frontend-only platform lowers to `ui` (Playwright), a backend to `api` (vitest+fetch). Both magic receivers are always bound, so the body's `api.` / `ui.` root must simply match what the kind renders. Retargeting a test from `against api` to `against webApp` and swapping the receiver is the *only* change needed to move from fetch to Playwright; the call shapes are identical.

| Target platform | Kind | Lowers to | Call shape |
|---|---|---|---|
| `node` / `dotnet` / `java` / `python` | `api` | vitest + `fetch` | `POST`/`GET`/`DELETE` against `/api/<plural>` |
| `web` / `feliz` / `flutter` | `ui` | Playwright spec | generated page-object navigation |
| `elixir` (fullstack — may mount a HEEx ui) | either | decided per block by its call root: a `ui.…` body → Playwright, an `api.…` body → fetch | — |

## Matchers — the `expect(<actual>).<matcher>(…)` vocabulary

A bare `expect <bool>` is rejected: every `expect` **must** end in an intrinsic matcher (`checkExpectMatcher` — *"'expect' requires a matcher — write 'expect(<actual>).toBe(<expected>)' (or .toThrow(), .toHaveText(…), …), not a bare expression."*). The catalogue is a fixed table — adding one is a table entry plus a per-backend lowering, no renderer special-case.

| Matcher | Arity | Reads | Notes |
|---|---|---|---|
| `toBe(x)` | 1 | value | strict equality |
| `toBeGreaterThan(x)` / `…OrEqual(x)` | 1 | value | numeric comparison |
| `toBeLessThan(x)` / `…OrEqual(x)` | 1 | value | numeric comparison |
| `toHaveText(s)` | 1 | locator | auto-retrying DOM-text assertion (ui) |
| `toHaveCount(n)` | 1 | locator | auto-retrying row/element count (ui) |
| `toBeVisible()` | 0 | locator | element is visible (ui) |
| `toBeSameInstant(iso)` | 1 | value | two ISO-8601 timestamps compared as instants (forgives `…00.0000000Z` vs `…00Z`); **`test e2e` only** — in a unit test it is rejected (*"'toBeSameInstant' compares wire timestamps and is only valid in a 'test e2e' block"*) |
| `toBeNull()` | 0 | value | the value is the language's one absence value (below) |
| `toBeAbsent()` | 0 | value | the KEY is not in the payload; **`test e2e` only** (below) |
| `toContain(x)` | 1 | value | collection membership or substring, by the subject's type (below) |
| `toThrow()` / `toThrow(<status>)` / `toThrow(<kind>)` | 0–1 | value | the throw assertion (below) |
| `toBeCached()` | 0 | value | a by-id read was answered from the cache; **`test e2e` only** (below) |

Each `on: "locator"` matcher is **web-first**: against a UI it asserts on the live, auto-retrying Playwright locator rather than a snapshotted value — `expect(read.status).toHaveText("Confirmed")` lowers to `await expect(read.field("status")).toHaveText("Confirmed")`, and `expect(read.lines).toHaveCount(1)` to `await expect(read.linesRows()).toHaveCount(1)`. A `not.` prefix negates any `negatable` matcher (every matcher except `toThrow`). Arity is enforced by `checkMatcherArity`; `toThrow` is exempt (variable arity) and validated separately.

### Absence — `toBeNull()` / `toBeAbsent()`

Loom has **one** absence value. The wire has **two spellings of it**: an empty
`int?` can be sent as `"estimate": null` or by omitting the key. The pair lets a
test pin the spelling deliberately:

```ddd
expect(read.estimate).toBeNull()      // present, explicitly null
expect(read.estimate).toBeAbsent()    // the key is not in the payload at all
```

```ts
// generated (api e2e) — the second is rewritten onto the RECEIVER, because a
// value that has already evaluated to `undefined` cannot tell you whether its
// key was there.
expect(read.estimate).toBeNull();
expect("estimate" in read).toBe(false);
```

What stops that from being backend-roulette is not the author's care but the
**conformance gate**: every behavioural leg diffs its recording against the
committed wire golden with `diffBodies`, which unions both key sets and raises
a `key-set` divergence. The enforced contract is **explicit null on all
five backends** — [RS-35](../conformance-semantics.md) — so `toBeNull()`
asserts the gated reality, and `toBeAbsent()` has **no passing subject on any
backend**. It is deliberately *not* special-cased into passing: a matcher that
says "this backend omitted the key" is how the next divergence gets caught.

`toBeAbsent()` is **`test e2e` only** (`loom.unit-absent-invalid`). "The key is
not in the payload" needs a payload to be about; a unit `test` asserts against
an in-memory aggregate, where a declared field always exists — on three of the
five backends (C# `int?`, Java `Integer`, an Elixir struct's `nil` default)
in-process absence is not observable at all. Lowering it there could only
degrade it to a null check — making it a silent synonym for `toBeNull()`, one
name carrying two strengths of claim — or emit an assertion that can never
pass. Use `toBeNull()` in a unit test; in-process, that is the whole of Loom's
absence.

Its subject must be a **field read** (`loom.absent-receiver-invalid`): the
generated form needs an object and a key to look for.

**Neither absence matcher is legal in a ui `test e2e` body**
(`loom.e2e-ui-absence-invalid`) — the same ruling `loom.e2e-ui-throw-invalid`
makes for `toThrow`, for the same reason. A ui assertion lowers onto
`(await <row>.field("…").innerText())`, which is always a string: `toBeNull()`
can never hold there, and `toBeAbsent()` is not a matcher the test runtime
defines at all, so the emitted spec would fail to run before asserting
anything. Assert what the page actually shows — `toHaveText("")` for an empty
cell, `toBeVisible()` for a field that should or should not be there — or move
the absence claim to a block targeting a backend deployable.

`toContain` is deliberately NOT swept up by that refusal: a substring of the
text the page rendered is a real, useful claim, so it stays legal in all three
tiers.

### Cache status — `toBeCached()`

`expect(api.<aggregates>.getById(<id>)).toBeCached()` issues the by-id read
and asserts it was answered from the [by-id read cache](../resources.md#the-by-id-read-cache--kind-cache)
(the route's `x-cache-status: hit`); `.not.toBeCached()` asserts a `miss` — read
from the database and stored.  The subject must be a by-id api read of an
aggregate the target deployable caches; anything else is
`loom.cached-subject-invalid`, because the claim could never hold.

```ddd
let lamp = api.items.create({ name: "Lamp", cost: 40 })
expect(api.items.getById(lamp)).not.toBeCached()   // first read stores
expect(api.items.getById(lamp)).toBeCached()       // second is a hit
api.items.update(lamp, { name: "Desk lamp", cost: 45 })
expect(api.items.getById(lamp)).not.toBeCached()   // the write evicted it
```

```ts
// generated e2e
expect(await cacheStatus(`${base}/api/items/${lamp.id}`)).toBe("miss");
expect(await cacheStatus(`${base}/api/items/${lamp.id}`)).toBe("hit");
```

### `toContain()` — membership or substring

One matcher, two lowerings, chosen by the **subject's type**:

```ddd
expect(read.tags).toContain("urgent")   // collection membership
expect(read.title).toContain("Ship")    // substring
```

```elixir
# generated (elixir) — the one backend where the two lowerings are genuinely
# two different calls:
assert "urgent" in read.tags
assert String.contains?(read.title, "Ship")
```

Most targets spell both the same way — `in` in Python, `.contains(...)` in
Java, `Contain` in AwesomeAssertions, and vitest's own `toContain` dispatches
at run time — so only Elixir has to branch, and it *must*: `in` on a binary
raises `Protocol.UndefinedError` and `String.contains?/2` on a list raises
`FunctionClauseError`, so the wrong choice crashes the generated suite rather
than returning a wrong answer. The dispatch reads the subject's resolved type
off the IR, which phase ⑤ has already fully resolved.

Any other subject type is refused at the author's own source span
(`loom.contain-receiver-invalid`) — there is no third lowering, and without the
refusal each backend would invent its own answer.

### `toThrow()` — the throw assertion

`expect(<call>).toThrow()` asserts the call rejects. The lowering rewrites the `expect` into an `expect-throws` IR node, so every backend renders its own throw assertion. The bare form is valid in unit, context-integration and **api** e2e bodies. `toThrow(<status>)` pins an HTTP status, takes an integer literal and is legal only in a `test e2e` body.

#### What a bare `toThrow()` accepts

In a unit or context-integration `test`, the call must be **refused by the domain**: a `precondition`, an aggregate, part or value-object `invariant`, an operation's `when` state gate, or a `requires`. A `ReferenceError`, `TypeError` or `NameError` out of broken code is a defect, not a rejection, so the test fails on it.

```ddd
test "a fresh order cannot be confirmed empty" {
  let o = Order.create(customerId: "c-1", status: Draft)
  expect(o.confirm()).toThrow()
}
```

::: tabs backend
== node
```ts
// a file-local helper: any other error is rethrown, so it fails the test
function expectDomainRejection(call: () => unknown, kind?: "precondition" | "invariant"): void { /* … */ }
expectDomainRejection(() => { o.confirm(); });
```
== dotnet
```csharp
var exception = Assert.ThrowsAny<Exception>(() => { o.Confirm(); });
Assert.True(exception is DisallowedException or DomainException or ForbiddenException,
    $"expected the domain to reject this call, but it threw: {exception}");
```
== java
```java
RuntimeException thrown = assertThrows(RuntimeException.class, () -> o.confirm());
assertTrue(thrown instanceof DisallowedException || thrown instanceof DomainException || thrown instanceof ForbiddenException,
    "expected the domain to reject this call, but it threw: " + thrown);
```
== python
```python
with pytest.raises((DisallowedError, DomainError, ForbiddenError)):
    o.confirm()
```
== elixir
```elixir
assert_raise D.Kernel.GuardError, fn -> D.Sales.Order.confirm(o, %{}) end
```
::: end

A value-object construction can only be refused by its invariant, so there python asserts `DomainError`, Java `DomainException` and .NET `ValueObjectInvariantException` (which .NET also adds to the family above when the context has value objects). On elixir a refused `create` or value-object construction is an `{:error, _}` result, asserted with `assert {:error, _} = …`.

```ddd
// unit test — wrap the mutating call
expect(order.addLine("…", 0)).toThrow()
// api e2e — the negative path, pinned to a status
expect(api.orders.getById(ord)).toThrow(404)
```

**A returned declared error is not a throw.** An operation that answers a declared error by returning it (`operation checkOpen(): string or Closed`) gives the caller a value on every backend. A unit test asserts which arm came back with `toBe` and the error's bare name; the arm's fields are not compared, and `toBe(Closed { … })` is `loom.union-read-undiscriminated`. A `toThrow()` over a call that can only answer that way — nothing on its path throws — is `loom.test-throw-returned-error`.

```ddd
test "a returned declared error is asserted by its arm" {
  let o = Order.create(code: "a", status: "closed")
  expect(o.checkOpen()).toBe(Closed)
  let p = Order.create(code: "b")
  expect(p.checkOpen()).not.toBe(Closed)
}
```

```ts
// node — <ctx>/order.test.ts
expect(o.checkOpen().type).toBe("Closed");
expect(p.checkOpen().type).not.toBe("Closed");
```

Python asserts `o.check_open()["type"] == "Closed"`, .NET `o.CheckOpen().Should().BeOfType<stringOrClosed_Closed>()`, Java `assertInstanceOf(stringOrClosed_Closed.class, o.checkOpen())`, elixir `assert match?({:error, "Closed", _}, D.Selling.Order.check_open(o, %{}))`. Over the wire, a `test e2e` block asserts the arm at its mapped status:

```ddd
api A has routes(of: S) { httpStatus Closed -> 409 }

test e2e "closing a closed order answers its declared error" against n {
  let o = api.orders.create({ status: "closed" })
  expect(api.orders.close(o)).toThrow(409)
}
```

A not-found never reaches `toThrow`: a repository read inside `expect(…)` must be let-bound first (`loom.integration-find-must-bind`), and a test asserts absence with `find` and `toBeNull()`.

**Neither form is legal in a UI e2e body** — a `test e2e` block whose target is a frontend deployable, which lowers to a Playwright spec driven through the generated page objects. `loom.e2e-ui-throw-invalid` rejects it at parse time. There is no HTTP response there to assert against: the emitted form validates **client-side** against a schema derived from the aggregate's own invariants, so an invalid submit issues no request at all — and the page object's `submit()` awaits the detail page's testid, which an invalid form never renders, so a throw assertion could only ever settle on a timeout.

This is a deliberate permanent refusal, not a gap: an HTTP status and a form-error DOM state are different assertions, and `toThrow` names the first. Assert the UI's negative path as the DOM state it actually is —

```ddd
// ui e2e — assert the rendered state, not a status
let read = ui.orders.getById(ord)
expect(read.status).toHaveText("Draft")
```

— or move the status assertion to a block written `against <backend-deployable>`, where a real response carries one.

#### `toThrow(precondition)` / `toThrow(invariant)` — which rule rejected

A bare `toThrow()` accepts any domain rejection, and the domain has more than one rung. A test that means "a fresh work order cannot be **completed**" keeps passing when the rule it names is deleted and another rule rejects in its place. Name the rung to catch that.

The single-argument **kind** form pins the rung. It is legal only in a unit `test`. The rung is **structural** on every backend — the domain error carries it as a field (`DomainError.kind` on node / python, `DomainException.getKind()` on java, `DomainException.Kind` on .NET, `GuardError.kind` on elixir), never inferred from the message text — so a named rule is asserted exactly like an unnamed one, and the HTTP answer is unchanged (the 422 problem's `detail` is the rule's text).

```ddd
test "a fresh work order cannot be completed" {
  let wo = WorkOrder.create(reference: "WO-1", customerName: "Ada", status: Draft)
  expect(wo.complete()).toThrow(precondition)
}
```

`precondition` and `invariant` are **keywords, not values** — they parse through a dedicated grammar slot and are legal only in this one argument position. Anywhere else (`expect(x).toBe(invariant)`, `wo.complete(precondition)`) the word would be silently dropped in lowering, so `loom.throw-kind-outside-tothrow` rejects it at the source span. `requires` is deliberately **not** a rung here: it is an authorization gate (403) needing a principal the unit tier has no vocabulary for.

**Two refusals bound the form**, each for a different reason:

| Code | When | Why |
|---|---|---|
| `loom.e2e-throw-kind-invalid` | in a `test e2e` body | Over HTTP both rungs answer **422**, and their only discriminator is the RFC 7807 `detail` sentence — which the rule's name-keyed text (a `locales/en` override) replaces. The e2e body keeps `toThrow(<status>)`. |
| `loom.throw-kind-integration-unsupported` | in a context-integration `test` | That rung renders through each backend's separate `integration-tests.ts`, which carries no rung — the argument would be dropped and the test would quietly assert only that something threw. |

::: tabs backend
== node
```ts
// the file-local helper: a DomainError whose `kind` is the rung, else expect.fail naming both
expectDomainRejection(() => { wo.complete(); }, "precondition");
```
== python
```python
with pytest.raises(DomainError) as rejected:
    wo.complete()
assert rejected.value.kind == "precondition", str(rejected.value)
```
== java
```java
DomainException thrown = assertThrows(DomainException.class, () -> wo.complete());
assertEquals(DomainException.Kind.PRECONDITION, thrown.getKind(), thrown.getMessage());
```
== dotnet
```csharp
var exception = Assert.Throws<DomainException>(() => { wo.Complete(); });
Assert.Equal(DomainErrorKind.Precondition, exception.Kind);
```
== elixir
```elixir
rejected1 = assert_raise D.Kernel.GuardError, fn -> D.Work.WorkOrder.complete(wo, %{}) end
assert rejected1.kind == :precondition
```
::: end

**What a unit test observes on elixir.** The elixir unit tier runs against a pure domain core rather than the domain object, so an operation that returns nothing checks the aggregate's invariants through the same changeset the persisting path validates with, after its last statement. A broken invariant raises the `GuardError` with kind `:invariant`, so `toThrow(invariant)` and a bare `toThrow()` read it as on the other backends. An operation of a document-shaped aggregate does not reach that changeset (its pure record is the stored document), and a test that needs an invariant rejection from one is refused with `loom.test-throw-unsupported`.

::: tabs backend
== node
```ts
// unit: the actual is wrapped in a thunk so vitest can catch the throw
expect(() => { order.addLine("00000000-0000-0000-0000-000000000002", 0); }).toThrow();
// e2e: the pinned status becomes a status-match against the fetch helper's error message
await expect(async () => { await get(`${base}/api/orders/${ord.id}`); }).rejects.toThrow(/→ 404\b/);
```
== dotnet
```csharp
Assert.Throws<DomainException>(() => { order.AddLine(new ProductId(Guid.Parse("00000000-0000-0000-0000-000000000002")), 0); });
```
::: end

## Tracing tests back to requirements

The optional `verifies TC-xxx` clause on both `test` and `test e2e` links the spec to a `testCase`, which in turn `verifies` a `requirement`. `ddd generate system` emits the coverage/gaps rollup under `.loom/`, and `ddd verify --results <results.json>` joins an external test-results file onto that graph to produce per-requirement Definition-of-Done verdicts. The wiring (`requirement → solution → testCase → test`) is covered in [Requirements & traceability](19-requirements-traceability.md); cross-backend behavioral execution of these suites is [`../conformance.md`](../conformance.md).
