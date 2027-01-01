# 23. Domain services & seeds

Two smaller context-level declarations that sit *beside* the aggregates rather than inside them. A `domainService` is a stateless, named container of `operation`s for a cross-aggregate computation or decision that belongs to the domain layer but to no single aggregate — pure by default, with an opt-in *reading* tier (read-only repository queries). It changes nothing: a command handler calls the aggregates' operations. A `seed` is declarative first-boot data: typed records that lower through each aggregate's canonical `create` (so invariants hold), plus a `raw` opt-out for table-level inserts the domain model does not own. Reach for the first when a calculation spans aggregates and has no `this`; reach for the second when the app must boot with rows instead of empty lists.

> **Grammar:** `DomainService`, `DomainServiceOperation`, `Seed`, `SeedRow` · **Validators:** `loom.domain-service-no-emit`, `loom.domain-service-no-mutation`, `loom.domain-service-changes-aggregate`, `loom.domain-service-no-repo-write`, `loom.domain-service-no-workflow-start`, `loom.domain-service-no-principal`, `loom.domain-service-cross-context-read`, `loom.domain-service-read-unsupported`, `loom.domain-service-infra-call-from-aggregate`, `loom.domain-service-single-aggregate`, `loom.resource-op-outside-workflow` (`src/ir/validate/checks/domain-service-checks.ts`); `loom.seed-foreign-aggregate`, `loom.seed-duplicate-field`, `loom.seed-id-needs-raw`, `loom.seed-raw-column-invalid`, `loom.seed-dataset-name-collision`, `loom.seed-raw-document-shape`, `loom.seed-raw-eventsourced`, `loom.seed-eventsourced-no-create`, `loom.seed-abstract-aggregate`, `loom.seed-tenant-owned-needs-raw` ([`src/language/validators/seed.ts`](../../src/language/validators/seed.ts)), plus `loom.seed-raw-column-invalid` / `loom.seed-raw-non-literal-column` / `loom.seed-gate-unsatisfiable` again at IR level (`src/ir/validate/checks/`) · **Docs:** [`../domain-services.md`](../domain-services.md) · [`../old/proposals/database-seeding.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/database-seeding.md)

Every tab below is from one five-deployable generation (node / dotnet / python / java / elixir) of the corpus fixtures `test/fixtures/corpus/domain-services.ddd` and `test/fixtures/corpus/seeding.ddd`.

## `domainService` — a stateless calculator

`domainService Name { operation op(params): Type { stmts } }` declares a named container of operations. Each operation takes aggregates / value objects / primitives **by value** (`account: Account` — a plain aggregate name, not `Account id`), returns a value (or an `or`-union — see [Payloads & unions](09-payloads-and-unions.md)), and has no `this` to mutate. Operations are classified by the phase-⑦ validator from their body (derived, never stamped) into two tiers:

| Tier | The body may… | Callable from |
|---|---|---|
| **pure** | params only; `let`, branch, `match`, call other pure services | anywhere — aggregate ops, workflows, other services |
| **reading** | + read-only aggregate reads of the **same context** (`Account.find(AccountsByHolder(h))`, `get`, `getBy`/`findBy`, `all`) | application orchestrators only (workflow / handler) |

```ddd
context Accounts {
  aggregate Account is optimisticallyConcurrent, has crud {
    holder: string
    balance: Money
    operation withdraw(amount: Money) { balance := balance - amount }
    operation deposit(amount: Money)  { balance := balance + amount }
  }
  criterion AccountsByHolder(holder: string) of Account = this.holder == holder

  domainService FeeQuote {                        // pure
    operation forAmount(amount: Money): Money { return amount }
  }
  domainService Registration {                    // reading
    operation isHolderFree(holder: string): bool { return Account.find(AccountsByHolder(holder)) == null }
  }
}
```

The pure tier is a stateless static/module function everywhere; the reading tier diverges by idiom — a read-repository **parameter** on node/python, a **DI'd** class/bean on .NET/Java, a **context function** over the ambient `Repo` on Elixir:

::: tabs backend
== node
```ts
// <context>/services.ts — one namespace per service
export namespace FeeQuote {
  export function forAmount(amount: Money): Money {
      return new Money(amount.amount, amount.currency);
  }
}

export namespace Registration {                   // reading: the repository port is a parameter
  export async function isHolderFree(accounts: AccountRepositoryPort, holder: string): Promise<boolean> {
      return ((await accounts.findByHolder(holder))[0] ?? null) === null;
  }
}
```
== dotnet
```csharp
// <Context>/Domain/Services/FeeQuote.cs — pure: constructor-less static class
public static class FeeQuote
{
    public static Money ForAmount(Money amount)
    {
        return new Money(amount.Amount, amount.Currency);
    }
}
```
```csharp
// <Context>/Domain/Services/Registration.cs — reading: a DI'd class over the scoped repository (AsNoTracking)
public sealed class Registration
{
    private readonly IAccountRepository _accounts;
    public Registration(IAccountRepository accounts) { _accounts = accounts; }

    public async Task<bool> IsHolderFreeAsync(string holder, CancellationToken cancellationToken = default)
    {
        return ((await _accounts.FindByHolderAsync(holder, cancellationToken: cancellationToken)) switch { [var first, ..] => first, _ => null }) == null;
    }
}
```
== java
```java
// <context>/domain/Registration.java — reading: a @Service bean, read-only transaction
@Service
public class Registration {
    private final AccountRepository accountRepository;
    public Registration(AccountRepository accountRepository) { this.accountRepository = accountRepository; }

    @Transactional(readOnly = true)
    public boolean isHolderFree(String holder) {
        return accountRepository.findByHolder(holder).stream().findFirst().orElse(null) == null;
    }
}
```
`FeeQuote.java` is a static utility class with a private constructor.
== python
```python
# app/<context>/domain.py — reading: the repository port is a parameter
from app.<context>.domain import AccountRepositoryPort

async def is_holder_free(accounts: AccountRepositoryPort, holder: str) -> bool:
    return ((lambda rows: rows[0] if rows else None)(await accounts.find_accounts_by_holder(holder))) is None
```
```python
# app/<context>/domain.py — pure: bare module functions, no class, no self
def for_amount(amount: Money) -> Money:
    return Money(amount.amount, amount.currency)
```
== elixir
```elixir
# lib/<app>/domain/services/fee_quote.ex — pure: a plain module (value objects arrive as maps)
defmodule DElixir.Domain.Services.FeeQuote do
  @spec for_amount(map()) :: map()
  def for_amount(amount) do
    %{amount: Map.get(amount, :amount, Map.get(amount, "amount")), currency: Map.get(amount, :currency, Map.get(amount, "currency"))}
  end
end
```
```elixir
# lib/<app>/accounts.ex — reading: a context function over the ambient Repo
@doc "Reading-tier domain service `Registration.isHolderFree` (ambient Repo — domain-services.md rev. 4)."
@spec is_holder_free(String.t()) :: boolean()
def is_holder_free(holder) do
  is_nil((case find_accounts_by_holder(holder) do
    {:ok, [value | _]} -> value
    _ -> nil
  end))
end
```
::: end

The frontends consume only the wire shape and never run domain logic, so they emit nothing here — there is no `frontend` group.

### Calling one

A member call resolves to the `domainService` declaration and lowers to a `Call` with `callKind: "domain-service"` (carrying `serviceRef: { service, op }`), so every backend renders a real call without re-resolving. A **pure** service is callable from anywhere — an aggregate operation included; a **reading** service only from a workflow / handler (`loom.domain-service-infra-call-from-aggregate` otherwise). The handler that loads the aggregates asks the service, then calls their operations itself:

```ddd
domainService Limits {
  operation canPay(src: Account, amount: Money): bool { return src.balance.amount >= amount.amount }
}

command MoveMoney { source: Account id  dest: Account id  amount: Money }

commandHandler MoveMoneyHandler(cmd: MoveMoney) {
  let src = Account.get(cmd.source)
  let dst = Account.get(cmd.dest)
  precondition Limits.canPay(src, cmd.amount)     // the service decides
  src.withdraw(cmd.amount)                        // the handler changes
  dst.deposit(cmd.amount)
}
```

```ts
// <context>/dispatch.ts (node), inside the handler's transaction (logging left out)
const src = await accounts.getById(cmd.source);
const dst = await accounts.getById(cmd.dest);
if (!(Limits.canPay(src, cmd.amount))) throw new DomainError("Business rule violated", "precondition");
src.withdraw(cmd.amount);
dst.deposit(cmd.amount);
await accounts.save(src);
await accounts.save(dst);
```

### The no-infra contract (phase ⑦ IR validator)

| Forbidden in a body | Diagnostic |
|---|---|
| `emit` an event | `loom.domain-service-no-emit` |
| A `this`-rooted write (`:=` / `+=` / `-=`) — there is no `this` (`a.n := 2` on a param included) | `loom.domain-service-no-mutation` |
| Calling an aggregate's `operation` (`src.withdraw(amount)`), whoever holds the row — a `function` or a derived read is allowed | `loom.domain-service-changes-aggregate` |
| A **write** (`save`/`insert`/`update`/`delete`/`add`/`remove`/`commit`) | `loom.domain-service-no-repo-write` |
| Start a workflow in the same context | `loom.domain-service-no-workflow-start` |
| A read of `currentUser` / `currentTenant` | `loom.domain-service-no-principal` |
| A parameter or return type that is a **row** of another context's aggregate (`of: Customers.Customer`) — take its values, or its id | `loom.domain-service-foreign-aggregate` |
| Read an aggregate of **another context** — the reading tier is scoped to the service's own context | `loom.domain-service-cross-context-read` |
| A read used as a member **receiver** (`Account.getBy(n: n).n`) — bind it first (`let x = …`) | `loom.domain-service-read-unsupported` |
| A resource op (`files.put(…)`, `mail.send(…)`) — outbound I/O belongs to the orchestrator | `loom.resource-op-outside-workflow` |
| Calling a reading service from an aggregate operation | `loom.domain-service-infra-call-from-aggregate` |

Plus an **anemic-domain warning** (`loom.domain-service-single-aggregate`) when every operation takes exactly one aggregate parameter — that behaviour could be an `operation` on the aggregate instead. The cross-context gate is permanent by design: another context's data crosses at its public surface (a `resource { kind: api }` call or a projection over its published events, both from a workflow) — see [`../domain-services.md`](../domain-services.md) § "Cross-context data".

A `domainService` may also carry unit `test` blocks (see [Testing](18-testing.md)); statement bodies only (no `= expr` shorthand), and no `private` / `extern` / `when` modifiers.

## `seed` — declarative first-boot data

`seed [dataset] [raw] { Agg { field: value, … } … }` declares typed rows for a context's aggregates. Each row lowers through the aggregate's canonical `create` (per **D-SEED-PATH**), so constructor invariants run — a bad seed throws at boot rather than writing a corrupt row. An unnamed block is the `default` dataset; `default` always runs, other datasets opt in via the `SEED_DATA` env var (comma-separated); same-named blocks merge. Seeding is **idempotent** (per **D-SEED-IDEMPOTENCY**): a `__seed` marker table records each applied dataset under the key `<Context>/<dataset>`, and a present marker makes the dataset a no-op. The key carries the context because deployables bound to one `storage` share its database and marker table: each context's `default` seeds once, however many contexts declare one. A bare `<dataset>` row, as a database seeded before the key carried the context holds, still counts as applied. A row may carry a label (`Org acme { id: "…", name: "Acme" }`): a `test e2e` names a seeded tenant by it (`in { tenant: acme }`), and a label no registry row carries is `loom.tenancy-test-tenant-unknown`.

```ddd
seed default {
  Widget { name: "Alpha", size: 1, tier: Free }
  Widget { name: "Beta", size: 2, tier: Pro }
}
seed demo { Widget { name: "Gamma", size: 3, tier: Pro } }
```

Each backend emits a runner that creates the marker table, reads `SEED_DATA`, and per dataset checks `enabled? && !alreadySeeded` before saving rows through the repository and marking the dataset applied. Field values render through the shared expression path, so enum refs (`Tier.Free`), value objects, `money("…")` and `now()` all render correctly. On node a seed runs as the system principal ([`../auth.md`](../auth.md#the-system-principal--currentuserissystem)), so a `requires` gate on the `create` admits it only through `currentUser.isSystem`; in an app without a sign-in it runs as nobody. A row that is refused stops the start, and the error names the dataset and the row. A dataset is one transaction on node, its marker included, so a start that failed leaves none of its rows and the next one seeds it whole.

::: tabs backend
== node
```ts
// host/seed.ts
async function seedDefault(db: Db, requested: Set<string>): Promise<void> {
  if (!datasetEnabled("default", requested)) return;
  if (await alreadySeeded(db, "Catalog/default")) return;
  await withWork(db, reactionTo(null, "seed Catalog/default"), unheard, async (work) => {
    const widgetRepo = new WidgetRepository(work);
    await atRow("Catalog/default", 1, "Widget", async () => widgetRepo.insert(await newWidget(work, { name: "Alpha", size: 1, tier: Tier.Free })));
    await atRow("Catalog/default", 2, "Widget", async () => widgetRepo.insert(await newWidget(work, { name: "Beta", size: 2, tier: Tier.Pro })));
  });
  await markSeeded(db, "Catalog/default");
}
```
== dotnet
```csharp
// Infrastructure/Persistence/Seed.cs
private static async Task SeedDefault(
    AppDbContext db, IServiceProvider sp, HashSet<string> requested, CancellationToken cancellationToken)
{
    if (!DatasetEnabled("default", requested)) return;
    if (await AlreadySeeded(db, "default", cancellationToken)) return;
    var widgetRepo = sp.GetRequiredService<IWidgetRepository>();
    await widgetRepo.SaveAsync(Widget.Create(name: "Alpha", size: 1, tier: Tier.Free), cancellationToken);
    // …
}
```
== java
```java
// <context>/persistence/CatalogSeedRunner.java
private void seedDefault(Set<String> requested) {
    if (!datasetEnabled("default", requested)) return;
    if (alreadySeeded("default")) return;
    widgetRepository.save(Widget.create("Alpha", 1, Tier.Free));
    widgetRepository.save(Widget.create("Beta", 2, Tier.Pro));
    markSeeded("default");
    StructuredLog.event("seed_applied", "info", "dataset", "default");
}
```
== python
```python
# app/host/seed.py
async def _seed_default(session: AsyncSession, requested: set[str]) -> None:
    if not _dataset_enabled("default", requested):
        return
    if await _already_seeded(session, "default"):
        return
    widget_repo = WidgetRepository(session, NoopDomainEventDispatcher())
    await widget_repo.save(Widget.create(name="Alpha", size=1, tier=Tier.Free))
    await widget_repo.save(Widget.create(name="Beta", size=2, tier=Tier.Pro))
    await _mark_seeded(session, "default")
```
== elixir
```elixir
# lib/<app>/catalog/seeds.ex — a supervised child (runs at boot); priv/repo/seeds.exs just calls Catalog.Seeds.run()
if dataset_enabled?("default", requested) and
     not already_seeded?("default") do
  # …create_widget!/1 per row…
  mark_seeded("default")
end
```
::: end

A row referencing an aggregate from another context is `loom.seed-foreign-aggregate`; a duplicate field in one row is `loom.seed-duplicate-field`; an explicit `id` on the domain path is `loom.seed-id-needs-raw` (the create path mints ids).

## `seed … raw` — table-level inserts

Suffix a dataset with `raw` to **bypass** the domain `create` and emit a direct `INSERT`. This is the escape hatch for data the domain model does not own, or where you need an explicit `id` and a literal cross-aggregate foreign key (per **D-SEED-XREF**). A `raw` row sets `id` explicitly, and a later row may reference that same literal id as an FK (author-ordered, parent first); no `@handle` indirection. Raw columns are scalar / enum / id literals (or `now()`) only — a value object is `loom.seed-raw-column-invalid`, a computed value `loom.seed-raw-non-literal-column`. The row names every required column that has no constant default, among them the ones `create`, a capability or a stamp would have set (`isDeleted`, `createdAt`); one left out is `loom.seed-missing-field`.

```ddd
seed wired raw {
  Widget { id: "11111111-1111-1111-1111-111111111111", name: "Anchor", size: 4, tier: Free }
  Gadget { id: "22222222-2222-2222-2222-222222222222", widgetId: "11111111-1111-1111-1111-111111111111", label: "g1" }
}
```

The shared `renderSeedRowInsert` ([`src/generator/sql-pg.ts`](../../src/generator/sql-pg.ts) — Postgres SQL, schema-qualified) produces the same `INSERT` text on every backend; only the execution call differs.

::: tabs backend
== node
```ts
// host/seed.ts — raw rows are direct SQL, importing no domain class
await db.execute(sql.raw("INSERT INTO \"catalog\".\"widgets\" (\"id\", \"name\", \"size\", \"tier\") VALUES ('11111111-1111-1111-1111-111111111111', 'Anchor', 4, 'Free')"));
await db.execute(sql.raw("INSERT INTO \"catalog\".\"gadgets\" (\"id\", \"widget_id\", \"label\") VALUES ('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111', 'g1')"));
```
== dotnet
```csharp
// Infrastructure/Persistence/Seed.cs
await db.Database.ExecuteSqlRawAsync(@"INSERT INTO ""catalog"".""widgets"" (""id"", ""name"", ""size"", ""tier"") VALUES ('11111111-1111-1111-1111-111111111111', 'Anchor', 4, 'Free')", cancellationToken);
```
== java
```java
// <context>/persistence/CatalogSeedRunner.java
jdbc.execute("INSERT INTO \"catalog\".\"widgets\" (\"id\", \"name\", \"size\", \"tier\") VALUES ('11111111-1111-1111-1111-111111111111', 'Anchor', 4, 'Free')");
```
== python
```python
# app/host/seed.py
await (await session.connection()).exec_driver_sql("INSERT INTO \"catalog\".\"widgets\" (\"id\", \"name\", \"size\", \"tier\") VALUES ('11111111-1111-1111-1111-111111111111', 'Anchor', 4, 'Free')")
```
== elixir
```elixir
# lib/<app>/catalog/seeds.ex
Repo.query!("INSERT INTO \"catalog\".\"widgets\" (\"id\", \"name\", \"size\", \"tier\") VALUES ('11111111-1111-1111-1111-111111111111', 'Anchor', 4, 'Free')")
Repo.query!("INSERT INTO \"catalog\".\"gadgets\" (\"id\", \"widget_id\", \"label\") VALUES ('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111', 'g1')")
```
::: end

> A seed block holds rows only: there is no imperative (workflow-shaped) seed body and no per-row natural-key upsert.

### What a seed row may not be

Each of these is one rule every backend inherits, raised before any emitter runs.

| Crossing | Code | Why, and what to write instead |
|---|---|---|
| Two datasets in one context whose names collide once cased into a seeder function (`default` + `Default`, `demoSet` + `demo_set`) | `loom.seed-dataset-name-collision` | Each backend derives the function name by casing (`snake` on elixir/python, PascalCase on node/java/.NET) with no uniquifier, so the two datasets emitted one duplicated function — a compile error on three backends, a silently-dropped dataset on the other two. Rename one, or merge them into a single block (same-named blocks already merge). |
| `raw` row on a `shape: document` aggregate | `loom.seed-raw-document-shape` | The table is `(id, data, row_version)` — there are no per-field columns for the INSERT to target, so first boot answers `42703`, and on elixir the supervision-tree seeder takes the application down with it. Use the **domain** path, which writes a document aggregate correctly everywhere. |
| `raw` row on an aggregate `persistedAs: eventLog` | `loom.seed-raw-eventsourced` | Its truth is the append-only `<context>_events` stream (stream_type, stream_id, version, type, data, occurred_at), which has no per-field columns either. Use the **domain** path — see below. |
| Domain-path row on an aggregate `persistedAs: eventLog` with **no** `create` action | `loom.seed-eventsourced-no-create` | Zero `create` actions is a legitimate event-sourced shape (constructed only out-of-band), but then there is no creation event for a seed row to append. Add a canonical `create(...)`, or drop the row. |
| Domain-path row on an aggregate that declares no `create` and has an invariant over more than the create input (`invariant n >= 0` with `protected n: int = 0`) | `loom.seed-not-constructible` | Such an aggregate gets no derived `create`, so the row has nothing to run. Declare a `create(...)`, or use a `raw` row. |
| A field the aggregate does not declare (`Thing { nme: "a" }`) | `loom.seed-unknown-field` | Every seeder reads a row by the aggregate's own field names, so any other name is dropped. A row may name a field, a containment, an event-sourced `create`'s parameter, and on the `raw` path `id`. |
| Domain-path row that sets a `protected`, `stamped`, `internal` or `token` field | `loom.seed-server-field` | The row is built as `create` builds it, and no `create` takes a field the server owns. Remove the field, or use a `raw` row, which writes every column itself. |
| Domain-path row whose `create` gate can never admit the system principal (`requires currentUser.role == admin`) | `loom.seed-gate-unsatisfiable` | A seed has no request user, so the app would refuse its own row at first boot. Admit it in the gate (`requires currentUser.isSystem \|\| …`), or write the row with `seed … raw`. |
| Row on an `abstract` inheritance base | `loom.seed-abstract-aggregate` | A base has no create factory and no repository, so every backend drops the row (elixir again keeping the marker). Seed a concrete subtype. |
| Domain-path row on a `tenantOwned` aggregate | `loom.seed-tenant-owned-needs-raw` | The capability keeps `tenant` `internal` and stamps it **from the principal**; a first-boot seeder has none, so the row lands with an empty/NULL tenant against a `NOT NULL` column and the capability's own read filter (`tenant_id = NULL`) can never match it. Use the `raw` path and spell the tenant column: |

A **domain-path row on an event-sourced aggregate that DOES declare a `create`** is accepted — the seed appends the aggregate's creation event through the same command seam an ordinary create request uses, on all five backends:

```ddd
event Opened { account: Account id, owner: string }
aggregate Account persistedAs: eventLog {
  owner: string
  balance: int
  create open(owner: string) { emit Opened { account: id, owner: owner } }
  apply(e: Opened) { owner := e.owner  balance := 0 }
}

seed default { Account { owner: "seeded-alice" } }
```

The row's fields must name the `create` action's own declared parameters (`owner` here) — not every field the aggregate happens to carry (`balance` is folded by the applier, never a seed input).

```ddd
seed wired raw {
  Invoice { id: "11111111-1111-1111-1111-111111111111", tenant: "00000000-0000-4000-8000-0000000000a1", label: "Seeded", amount: 5 }
}
```

The tenant column a `tenantOwned` aggregate carries is described in [`../tenancy.md`](../tenancy.md).
