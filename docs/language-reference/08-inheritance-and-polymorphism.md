# 8. Inheritance & polymorphism

> **Grammar:** `abstract` prefix on `Aggregate`, `extends`, the `inheritanceUsing: { … }` map of `Resource` · **Validators:** `loom.extends-non-abstract`, `loom.extends-self`, `loom.extends-cycle`, `loom.inheritance-modifier-misplaced`, `loom.abstract-aggregate-behavior`, `loom.abstract-aggregate-contains`, `loom.abstract-repository`, `loom.polymorphic-id-ref-unsupported`, `loom.polymorphic-id-ref-mixed-strategy`, `loom.es-tph-forced-own-table`, `loom.tph-own-override-unsupported`, `loom.tph-backend-unsupported`, `loom.seed-abstract-aggregate`, `loom.tenancy-inherited-stance-conflict` · **Docs:** [`../inheritance.md`](../inheritance.md)

One aggregate may `extend` another so subtypes share a field set and can be read polymorphically. An `abstract aggregate` declares the base; concrete aggregates `extends` it; the `inheritanceUsing: { … }` map on the context's `resource` binding chooses how the hierarchy maps to tables. The whole chapter hinges on one fork: **`sharedTable` (TPH) — one table plus a `kind` discriminator — vs `ownTable` (TPC) — one table per concrete subtype.** That choice changes the emitted SQL, the polymorphic reader, and whether `<Base> id` references are legal; everything below shows both.

All examples are generated from one scratch `system` (`Parties` TPH + `Assets` TPC) once per backend pin; output is excerpted.

## `abstract aggregate` — the base

`abstract aggregate <Name>` is a base that is never instantiated. It declares **no repository of its own** and gets no write surface — only the shared fields the subtypes inherit. (It is not entirely invisible at the edges: under TPH the shared table is *named for the base* and .NET/Java/Elixir map it through a base entity/schema, and Phoenix additionally mounts read-only base routes — see the polymorphic reader below.) It may not declare lifecycle behaviour (`create` / `destroy` / `operation` → `loom.abstract-aggregate-behavior`), may not `contains` a part (`loom.abstract-aggregate-contains` — the base has no reader or writer for the part's table), and no `repository` may target it (`loom.abstract-repository`). A `seed` row on it is rejected too (`loom.seed-abstract-aggregate`).

```ddd
abstract aggregate Party {
  name: string
  email: string
  derived display: string = name
  invariant name.length > 0
}
```

**A subtype inherits the base's FIELDS and nothing else.** The enrichment pass merges the base's declared fields (and the root's id value type) into each concrete; a `derived`, an `invariant` or a `function` written on the base is **not** lowered onto the subtype — `Customer._assertInvariants()` is empty on every backend, and `display` reaches the subtype only where the host language has a real base class (.NET / Java inherit `Party.Display` / `display()`; node and Python emit no `display` on `Customer` at all). Declare invariants and derived fields on each concrete. Capabilities are the exception: a base's `with <Cap>` applies to every subtype — its column, filter, stamp and tenancy stance — so `ignoring <baseCap>` works on a subtype read ([`../inheritance.md`](../inheritance.md#capabilities-and-inheritance--a-bases-capabilities-apply-to-every-subtype)).

The base materialises as a host-language type carrying the shared fields — but no persistence of its own:

::: tabs backend
== node
```ts
// <context>/party.ts — a type alias over the concretes, no class of its own
// Polymorphic Party — the tagged union of its concrete subtypes
// (discriminated by the shared table's `kind` column at the data layer).
export type Party = Customer | Supplier;
```
== dotnet
```csharp
// <Context>/Domain/Parties/Party.cs (TPH) — abstract class, the concretes derive from it
// Abstract TPH base — the whole hierarchy maps to one table named
// for this base; it owns the shared Id + a 'kind' discriminator.
public abstract class Party
{
    public PartyId Id { get; internal set; } = default!;
    public string Name { get; internal set; } = default!;
    public string Email { get; internal set; } = default!;
    public int Version { get; internal set; } = default!;

    public string Display => this.Name;
}
```
== java
```java
// parties/domain/Party.java (TPH) — a JPA SINGLE_TABLE entity
@Entity
@Table(name = "parties", schema = "parties")
@Inheritance(strategy = InheritanceType.SINGLE_TABLE)
@DiscriminatorColumn(name = "kind")
public abstract class Party {
    @EmbeddedId protected PartyId id;
    @Column(name = "name") protected String name;
    @Column(name = "email") protected String email;
    public String display() { return this.name; }
}
// (TPC: `@MappedSuperclass public abstract class Asset { … }` — no table of its own)
```
== python
```python
# app/<context>/domain.py — a union alias, like node
Party = Customer | Supplier
```
== elixir
```elixir
# lib/d/parties/party.ex (TPH) — a base Ecto schema over the SHARED table,
# carrying every concrete's column; used only by the polymorphic reader.
defmodule D.Parties.Party do
  use Ecto.Schema
  @schema_prefix "parties"
  schema "parties" do
    field :kind, :string
    field :name, :string
    field :email, :string
    field :version, :integer, default: 1
    field :credit_limit, :decimal
    field :rating, :integer
  end
end
```
::: end

## `extends` — a concrete subtype

`aggregate <X> extends <Base>` is a concrete subtype. `<Base>` must be an `abstract aggregate` in the **same context** (`loom.extends-non-abstract`, `loom.extends-self`; a longer loop is `loom.extends-cycle`). The subtype gets an ordinary repository, routes, and DTO; the enrichment pass merges its `wireShape` as **`id` → base fields (declaration order) → own fields → `version`**, so every backend's DTO for a subtype is the same shape. A like-named own field shadows the base field (the own declaration simply wins — no override semantics).

```ddd
aggregate Customer extends Party with crudish {
  creditLimit: decimal
}
aggregate Supplier extends Party with crudish {
  rating: int
}
```

The merged wire shape, on `Customer`, is `id, name, email, creditLimit, version`:

::: tabs backend
== node
```ts
// <api>/customer.routes.ts — id → base (name, email) → own (creditLimit) → version
export const CustomerResponse = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  creditLimit: z.number(),
  version: z.number().int(),
}).openapi("CustomerResponse");
```
== dotnet
```csharp
// <Context>/Domain/Customers/Customer.cs — derives from the base, inherits Name/Email
public sealed class Customer : Party
{
    public decimal CreditLimit { get; private set; } = default!;
    // …
    private void AssertInvariants() { _ = this; }   // the base's invariant is NOT inherited
}
```
== java
```java
// customers/domain/Customer.java — a derived SINGLE_TABLE entity
@DiscriminatorValue("Customer")
public class Customer extends Party {
    @Column(name = "credit_limit") BigDecimal creditLimit;
    public void _assertInvariants() { }   // the base's invariant is NOT inherited
}
// customers/application/responses/CustomerResponse.java — the merged wire shape
public record CustomerResponse(UUID id, String name, String email, double creditLimit, int version) { }
```
== python
```python
# app/<context>/domain.py — a plain class; no base class, no inherited `display`
class Customer:
    def __init__(self, *, id: CustomerId, name: str, email: str, credit_limit: float, version: int, ...):
        ...
    def _assert_invariants(self) -> None:
        pass
```
== elixir
```elixir
# lib/d/parties/customer.ex (TPH) — its own schema over the SAME table
schema "parties" do
  field :kind, :string
  field :name, :string
  field :email, :string
  field :credit_limit, :decimal
  field :version, :integer, default: 1
end
```
::: end

## `inheritanceUsing: …` — the storage strategy

`inheritanceUsing: { <Agg>: sharedTable|ownTable }` is a **per-aggregate map on the context's `kind: state` `resource` binding**, naming the abstract base (and optionally each concrete). An entry is legal only for an abstract base or a subtype (`loom.inheritance-modifier-misplaced`) and never for a `persistedAs: eventLog` aggregate (`loom.resource-layout-on-event-sourced`); with no entry a hierarchy defaults to **`sharedTable`**. The layout is a storage fact, so the aggregate header takes no such clause (`loom.removed-aggregate-layout-header`; `node scripts/codemod-binding-layout.mjs <files…>` moves old clauses onto the binding). This single entry is the whole fork — the same aggregates produce fundamentally different schemas:

```ddd
abstract aggregate Party { … }
abstract aggregate Asset { … }

resource registryState { for: Registry, kind: state, use: pg,
  inheritanceUsing: { Party: sharedTable, Asset: ownTable } }   // Party → TPH, Asset → TPC
```

The SQL the migration emitter derives from the shared `MigrationsIR` is the clearest contrast. (Postgres SQL is byte-identical across node/Hono, Python, and Java — all three consume the same `sql-pg.ts` renderer; .NET wraps the same SQL in an EF `migrationBuilder.Sql(…)` call, and Elixir maps it to an Ecto migration, both shown after.)

::: tabs inheritance
== TPH
```sql
-- migrations/…_registry_initial.sql
-- sharedTable: ONE table named for the base + a `kind` discriminator.
-- Every concrete's columns live here; per-concrete columns are forced NULL.
CREATE SCHEMA IF NOT EXISTS "parties";
CREATE TABLE "parties"."parties" (
  "id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "credit_limit" DECIMAL NULL,   -- Customer's, NULL for a Supplier row
  "rating" INTEGER NULL,         -- Supplier's, NULL for a Customer row
  PRIMARY KEY ("id")
);
```
== TPC
```sql
-- ownTable: ONE table per concrete, no base table, no discriminator.
-- Each table carries base + own columns, all NOT NULL.
CREATE SCHEMA IF NOT EXISTS "assets";
CREATE TABLE "assets"."machines" (
  "id" UUID NOT NULL,
  "label" TEXT NOT NULL,
  "serial" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY ("id")
);
CREATE TABLE "assets"."vehicles" (
  "id" UUID NOT NULL,
  "label" TEXT NOT NULL,
  "plate" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY ("id")
);
```
::: end

The two differences that follow from the table shape:

- **Nullability.** TPH forces every per-concrete column nullable (a `Customer` row has no `rating`); TPC keeps them `NOT NULL` because each table is homogeneous.
- **Discriminator.** TPH adds a non-null `kind` column that every concrete repo stamps and filters on (`where: record.kind == "Customer"` in the Ecto reads, `put_change(:kind, "Customer")` on insert); TPC has none — the table name *is* the type.

### `sharedTable` beats the binding's `shape:`

A concrete carries its own storage declarations (a `shape:` entry on the binding, `persistedAs:` on its header), and under `sharedTable` they collide with the strategy: the concrete owns no table of its own, so there is nowhere to put a document column. The rule is **TPH wins** ([D-TPH-BEATS-SHAPE](../decisions/D-TPH-BEATS-SHAPE.md)), and the language refuses a `document` or `embedded` shape under a TPH base, and gives an event-sourced concrete its own storage:

| concrete declares | under a `sharedTable` base |
|---|---|
| `shape: relational` (default) | the ordinary TPH concrete — columns on the shared table, containments as child tables FK'd to it |
| `shape: embedded` | **refused**, same code and same remedy — an embedded aggregate is stored as a whole-aggregate document, so it cannot share the base table |
| `shape: document` | **refused** — `loom.es-tph-forced-own-table`: a whole-aggregate jsonb blob has no queryable root row to share. Add `<Concrete>: ownTable` to the binding's `inheritanceUsing:` map. |
| `persistedAs: eventLog` | **`ownTable`, derived** — an event stream is not a row at all, so it never shares the base table. No entry is written: an `inheritanceUsing:` entry for an event-sourced aggregate is `loom.resource-layout-on-event-sourced` |

```ddd
abstract aggregate Shipment { reference: string }

aggregate Container extends Shipment {
  harbour: string
}

resource shipmentState { for: Shipping, kind: state, use: pg,
  shape: { Container: embedded },
  inheritanceUsing: { Shipment: sharedTable, Container: ownTable } }   // the explicit ownTable is what makes it legal
```

Phase ⑨ is the authority here — `MigrationsIR` decides what tables exist, and it tests the inheritance strategy before the saving shape — so every backend's schema and repository emission is measured against that DDL, not against the modifier.

### .NET — `HasDiscriminator` vs `Ignore<Base>`

.NET maps the hierarchy through EF Core, so the strategy shows up in the entity configuration, not just the raw SQL.

::: tabs inheritance
== TPH
```csharp
// <Context>/Infrastructure/Configurations/PartyConfiguration.cs
// EF native TPH: the base maps the shared table + discriminator; the
// concretes are derived entities sharing it — no per-concrete config.
public void Configure(EntityTypeBuilder<Party> builder)
{
    builder.ToTable("parties", "parties");
    builder.HasKey(x => x.Id);
    builder.Property(x => x.Name).HasColumnName("name");
    builder.Property(x => x.Email).HasColumnName("email");
    builder.Property(x => x.Version).HasColumnName("version").IsConcurrencyToken();
    builder.HasDiscriminator<string>("kind")
        .HasValue<Customer>("Customer")
        .HasValue<Supplier>("Supplier");
}
// AppDbContext.cs: public DbSet<Party> Parties => Set<Party>();
```
== TPC
```csharp
// Infrastructure/Persistence/AppDbContext.cs — the abstract base is
// excluded from the model; each concrete maps its own table standalone.
modelBuilder.Ignore<Asset>();

// <Context>/Infrastructure/Configurations/MachineConfiguration.cs
public void Configure(EntityTypeBuilder<Machine> builder)
{
    builder.ToTable("machines", "assets");
    builder.HasKey(x => x.Id);
    builder.Property(x => x.Label).HasColumnName("label");
    builder.Property(x => x.Serial).HasColumnName("serial");
}
```
::: end

### Elixir — shared table vs own table

Each concrete gets its own `Ecto.Schema` either way; under TPH they point at the **same** `table` and self-filter on the discriminator in every read, under TPC each names its own table.

::: tabs inheritance
== TPH
```elixir
# lib/d/parties/customer.ex — shared table, discriminator field
schema "parties" do
  field :kind, :string
  # …
end
# lib/d/parties/customer_repository.ex — every read self-filters on `kind`
from(record in D.Parties.Customer, where: record.kind == "Customer")
```
== TPC
```elixir
# lib/d/assets/machine.ex — its own table, no discriminator
@schema_prefix "assets"
schema "machines" do
  field :label, :string
  field :serial, :string
  field :version, :integer, default: 1
end
```
::: end

## `find all <Base>` — the polymorphic reader

The reader is routed as `GET /api/<bases>` (plus `GET /api/<bases>/{id}` under TPH). Before it loads it checks every concrete's own list-read gate and answers 403 if the caller fails any of them; each concrete's `mask unless` fields are redacted per row ([`inheritance.md`](../inheritance.md#polymorphic-reads-find-all-base) has the per-backend readers).

`find all <Base>` is a **name for the emitted reader, not surface syntax** — there is no `find all` production in the grammar, and a `repository … for <Base>` is rejected outright (`loom.abstract-repository`). The abstract base therefore owns no repository, but a polymorphic read home returning the **union of every concrete subtype** is emitted per backend as infrastructure — read-only; writes go through the per-concrete repos. Where a backend emits one, it **delegates to each concrete repository and concatenates** (so every aggregate loads its full tree and through its own capability filters); the exceptions are the backends whose ORM makes the shared TPH table natively polymorphic. Not every backend emits a reader — **Java emits none** (the base is a JPA `SINGLE_TABLE` entity or a `@MappedSuperclass`, nothing more), and **.NET emits none under TPH** (EF's `DbSet<Party>` is already polymorphic through `HasDiscriminator`).

::: tabs backend
== node
```ts
// <context>/party.repository.ts — same shape under TPH and TPC:
// delegate to each concrete repo, union the results
export class PartyRepository {
  constructor(db: Db, events: DomainEventDispatcher) {
    this.customerRepo = new CustomerRepository(db, events);
    this.supplierRepo = new SupplierRepository(db, events);
  }
  async findById(id: Ids.PartyId): Promise<Party | null> {
    const customerRepoHit = await this.customerRepo.findById(id as unknown as Ids.CustomerId);
    if (customerRepoHit) return customerRepoHit;
    const supplierRepoHit = await this.supplierRepo.findById(id as unknown as Ids.SupplierId);
    if (supplierRepoHit) return supplierRepoHit;
    return null;
  }
  async findAll(): Promise<Party[]> {
    const results = await Promise.all([this.customerRepo.all(), this.supplierRepo.all()]);
    return results.flat();
  }
}
```
== dotnet
```csharp
// TPC only — Infrastructure/Repositories/AssetRepository.cs (findAll only, no findById)
public async Task<IReadOnlyList<Asset>> FindAllAsync(CancellationToken cancellationToken = default)
{
    var result = new List<Asset>();
    result.AddRange(await _machineRepo.All(cancellationToken));
    result.AddRange(await _vehicleRepo.All(cancellationToken));
    return result;
}
// TPH: no PartyRepository is emitted — `DbSet<Party>` reads the shared table polymorphically.
```
== java
```java
// No polymorphic reader is emitted on Java — the ONLY artifact for the base is
// the entity itself (parties/domain/Party.java @Inheritance(SINGLE_TABLE) under
// TPH, assets/domain/Asset.java @MappedSuperclass under TPC).  There is no
// PartyRepository, no PartyService and no PartiesController: read the base
// through JPA's own polymorphic `Party` query, or read each concrete repository.
```
== python
```python
# TPH — app/<context>/repository.py: reads the shared table once,
# then dispatches each row to its concrete loader by `kind`
async def all(self) -> list[Party]:
    rows = (await self._session.execute(select(PartyRow))).scalars().all()
    return [await self._dispatch(row) for row in rows]

async def _dispatch(self, row: PartyRow) -> Party:
    if row.kind == "Customer":
        return await CustomerRepository(self._session, self._events).get_by_id(CustomerId(row.id))
    elif row.kind == "Supplier":
        return await SupplierRepository(self._session, self._events).get_by_id(SupplierId(row.id))
    raise ValueError(f"unknown Party kind: {row.kind}")

# TPC — asset_repository.py: delegate + concatenate
async def all(self) -> list[Asset]:
    out: list[Asset] = []
    out.extend(await MachineRepository(self._session, self._events).all())
    out.extend(await VehicleRepository(self._session, self._events).all())
    return out
```
== elixir
```elixir
# TPH — lib/d/parties/party_repository.ex: one read over the base schema
def list, do: {:ok, Repo.all(D.Parties.Party)}
def find_by_id(id) when is_binary(id) do
  case Repo.get(D.Parties.Party, id) do
    nil -> {:error, :not_found}
    record -> {:ok, record}
  end
end
# lib/d/parties.ex:  defdelegate list_partys(), to: D.Parties.PartyRepository, as: :list

# TPC — lib/d/assets/asset_repository.ex: reduce over the concrete repos
def list do
  Enum.reduce_while([D.Assets.MachineRepository, D.Assets.VehicleRepository], {:ok, []},
    fn repo, {:ok, acc} ->
      case repo.list() do
        {:ok, rows} -> {:cont, {:ok, acc ++ rows}}
        {:error, _} = err -> {:halt, err}
      end
    end)
end
```
::: end

**Only Phoenix exposes the base over HTTP.** The Elixir backend mounts a read-only base controller (`GET /parties`, `GET /parties/:id` → `DWeb.<Api>.PartyController`, with its own `PartyResponse`/`PartyListResponse` OpenAPI schemas) and delegates it from the context module (`defdelegate list_partys(), to: D.Parties.PartyRepository, as: :list`). node, .NET, Python and Java emit **no routes and no controller** for the base — their readers are internal infrastructure only.

## `<Base> id` references — TPH only

A `<Base> id` cross-aggregate reference is an FK to the base. Under **TPH** the shared table carries a single identity, so the FK target is unambiguous and the reference is allowed:

```ddd
aggregate Order with crudish { payer: Party id }   // Party is sharedTable
```

```sql
CREATE TABLE "parties"."orders" (
  "id" UUID NOT NULL,
  "payer" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY ("id"),
  FOREIGN KEY ("payer") REFERENCES "parties"."parties" ON DELETE RESTRICT
);
CREATE INDEX "orders_payer_idx" ON "parties"."orders" ("payer");
```

Under **TPC** identity stays per-concrete; there is no shared `<Base>Id` and the FK would be ambiguous across the N concrete tables — so it is rejected at IR-validate time:

```ddd
abstract aggregate Asset { label: string }              // inheritanceUsing: { Asset: ownTable } on the binding
aggregate Machine extends Asset { serial: string }
aggregate Order { asset: Asset id }   // ← rejected under ownTable
```

```
error  loom.polymorphic-id-ref-unsupported
'Asset id' references the abstract base 'Asset', which uses `inheritanceUsing: { Asset: ownTable }`
(TPC) — there is no single table to key against, so the foreign-key target is ambiguous
across the per-concrete tables. Reference a concrete subtype's id (e.g. 'Customer id'),
or change 'Asset' to sharedTable (TPH) in the binding's `inheritanceUsing:` map to allow polymorphic references.
```

## Backend gating & validation

Both strategies emit on **all five backends** (node/Hono, .NET, Phoenix, Python, Java). The one storage gate (`loom.tph-backend-unsupported`) fires only when a `sharedTable` hierarchy's context is hosted on **no DB backend** — there is no emission target — and suggests a DB host or `inheritanceUsing: ownTable`.

**Tenancy stance is per concrete.** A base's `with tenantOwned` contributes the `tenant_id NOT NULL` column to every subtype's row, but the *stance* is read off each aggregate's own capability list: nothing stamps or filters until the concrete says `with tenantOwned` too (a silent subtype is `loom.tenancy-stance-unmarked`; one that says `crossTenant` against a `tenantOwned` base is `loom.tenancy-inherited-stance-conflict`, an error — the column would be NOT NULL with nothing writing it).

**.NET EF hosts TPH filters on the root.** EF Core registers a query filter on the **root** entity type only, so under TPH the .NET backend hosts every `filter` in the hierarchy on the root config — a subtype's own one type-guarded (`!(x is Car) || !((Car)x).IsDeleted`) and name-prefixed — and reads every concrete from the root set (`_db.Vehicles.OfType<Car>()`), where EF translates the guard. A subtype filter may read a column only that subtype declares.

| Code | Fires when |
|---|---|
| `loom.extends-non-abstract` | `extends` names an aggregate that is not `abstract` |
| `loom.extends-self` / `loom.extends-cycle` | an aggregate `extends` itself / an `extends` loop (`A extends B extends A`) |
| `loom.inheritance-modifier-misplaced` | an `inheritanceUsing:` entry for an aggregate that is neither an abstract base nor a subtype |
| `loom.abstract-aggregate-behavior` | an abstract base declares `create` / `destroy` / `operation` |
| `loom.abstract-aggregate-contains` | an abstract base declares `contains` — the part would have no reader and no writer |
| `loom.abstract-repository` | a `repository` targets an abstract base |
| `loom.seed-abstract-aggregate` | a `seed` row names an abstract base (no create factory, no repository) |
| `loom.polymorphic-id-ref-unsupported` | a `<Base> id` reference to an `ownTable` (TPC) base |
| `loom.polymorphic-id-ref-mixed-strategy` | a `<Base> id` reference into a hierarchy with an `ownTable` override concrete |
| `loom.es-tph-forced-own-table` | a `shape: document` / `shape: embedded` concrete under a TPH base must carry an explicit `<Concrete>: ownTable` entry in the binding's `inheritanceUsing:` map (an event-sourced concrete is `ownTable` by derivation; D-ES-TPH + D-EMBEDDED-TPH) |
| `loom.tph-own-override-unsupported` | a *voluntary* per-concrete `ownTable` override under a TPH base (mixed strategy) |
| `loom.tenancy-inherited-stance-conflict` | a subtype takes the opposite tenancy stance (`crossTenant`) from its `tenantOwned` base |
| `loom.tph-backend-unsupported` | a TPH hierarchy whose context no TPH-capable backend deployable hosts (all five backends are TPH-capable, so in practice: no backend host at all) |

Mixed-strategy hierarchies (a per-concrete `ownTable` override of a TPH base and the `UNION ALL` reader it would need) are deferred; `contains` on a TPH **concrete** is supported (the part table FKs the shared row). See [`../inheritance.md`](../inheritance.md) for the full strategy comparison and the deferred patterns.
