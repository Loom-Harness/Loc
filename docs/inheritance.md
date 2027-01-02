# Aggregate inheritance

Loom lets one aggregate **extend** another so subtypes share a common field set
and can be queried polymorphically. An `abstract aggregate` declares the shared
base; concrete aggregates `extends` it; the `inheritanceUsing: { … }` map on the
context's `resource` binding picks how the hierarchy maps to tables.

> Design rationale, the full strategy comparison, and the deferred patterns live
> in [`proposals/aggregate-inheritance.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/aggregate-inheritance.md).
> This page is the reference for what ships today.

## Declaration surface

```ddd
context Parties {
  // The abstract base: shared fields, no table/repo/routes of its own.
  abstract aggregate Party is optimisticallyConcurrent {
    name: string
    email: string
  }

  // Concrete subtypes inherit Party's fields and add their own.
  aggregate Customer extends Party is optimisticallyConcurrent {
    creditLimit: decimal
  }
  aggregate Supplier extends Party is optimisticallyConcurrent {
    rating: int
  }
}

// The table layout is a storage fact: it is written on the binding, per aggregate.
resource partiesState {
  for: Parties, kind: state, use: pg,
  inheritanceUsing: { Party: ownTable, Customer: ownTable, Supplier: ownTable }
}
```

- **`abstract aggregate <Name>`** — a base that is never instantiated directly.
  It owns no table, controller, or routes. It may declare fields
  (and derived getters); it may **not** declare lifecycle behaviour
  (`create` / `operation`, `loom.abstract-aggregate-behavior`).
- **`aggregate <X> extends <Base>`** — a concrete subtype. `<Base>` must be an
  `abstract aggregate` in the same context (`loom.extends-non-abstract`,
  `loom.extends-self`).
- **`inheritanceUsing: { <Agg>: sharedTable|ownTable }`** — the table-mapping
  strategy, a per-aggregate map on the context's `kind: state` `resource`
  binding. An entry names the base (and optionally a concrete). It is allowed
  only for an abstract base or a concrete subtype
  (`loom.inheritance-modifier-misplaced`), and never for a
  `persistedAs: eventLog` aggregate (`loom.resource-layout-on-event-sourced`).
  An aggregate with no entry takes its base's layout, else **`sharedTable`**
  (TPH). The header spelling (`aggregate X inheritanceUsing: ownTable`) is
  refused with `loom.removed-aggregate-layout-header`;
  `node scripts/codemod-binding-layout.mjs <files…>` rewrites a model.
  A layout refusal that a binding entry causes (`loom.tph-backend-unsupported`,
  `loom.saving-shape-unsupported`) points at the binding.

### Field inheritance

A concrete's inherited fields are merged into its `wireShape` by the enrichment
pass: `id`, then the base fields (in declaration order), then the concrete's own
fields. An own field shadows a like-named base field (no override semantics — the
own declaration simply wins). Under `sharedTable`, two subtypes may declare one
field name: they share its column, so its type must be stored the same way in both, or
`loom.column-name-collision` refuses it. Because the merge is backend-neutral, every backend
DTO for `Customer` carries the same `name` / `email` / `creditLimit` shape.

A `derived` getter on a base is inherited the same way, through the whole
`extends` chain: each concrete has it, carries it on its response record after
the containments (base getters first), and may redeclare it. A base
`derived display: string` is therefore the label of every `X id` that points at a concrete below it.

A base's rules bind every concrete below it: each `invariant` and field `check`
of the chain runs beside the concrete's own.  A rule is keyed by the aggregate
that declares it, so two rules of one name both hold.  A base's `function`s are
members of the concrete too, callable from its own bodies and on a loaded row
(`d.loud()`); a nearer function of the same name wins.  The scaffolded list and
detail pages show the inherited fields and getters, and an inherited `display`
is the list's label.

```ddd
abstract aggregate Person is optimisticallyConcurrent { name: string  invariant longEnough: name.length > 3 }
aggregate Driver extends Person is optimisticallyConcurrent, has crud { license: string }
```

```ts
// node — driver.ts
if (!([...this._name].length > 3)) throw new DomainError("Long enough", "invariant", "C.Person.rule.longEnough", "/name", { name: this._name });
```

## Storage strategies

| | `ownTable` — TPC (Table-per-Concrete) | `sharedTable` — TPH (Table-per-Hierarchy) |
|---|---|---|
| Tables | one per concrete (`customers`, `suppliers`); no base table | one shared table named for the base (`parties`) |
| Columns | base + own columns duplicated on each concrete table | base columns + every concrete's columns, per-concrete columns forced nullable |
| Discriminator | none (the table identifies the type) | a non-null `kind` column; each repo filters/stamps it |
| Backends | **all five** (node/Hono, .NET, Phoenix, Python, Java) | **all five** (node/Hono, .NET, Phoenix, Python, Java) |
| `<Base> id` references | rejected (`loom.polymorphic-id-ref-unsupported` — ambiguous FK across N tables) | allowed (unambiguous single-table FK) |

The default is `sharedTable`, so a hierarchy whose binding has no `inheritanceUsing:` entry is TPH.

A `sharedTable` base with **no** shared-table subtype — declared before any
subtype, or whose only concretes are `ownTable` (a document / embedded
concrete by its entry, an event-sourced one by derivation) — owns an ordinary table with no `kind` column,
and no backend maps a discriminator on it:

```ddd
abstract aggregate Asset is optimisticallyConcurrent { label: string }   // no subtypes, layout sharedTable
```

```sql
CREATE TABLE "c"."assets" ("id" UUID NOT NULL, "label" TEXT NOT NULL, "row_version" INTEGER NOT NULL DEFAULT 1, PRIMARY KEY ("id"));
```

The first subtype that shares the table brings the discriminator, and the
migration chain adds it; dropping the last one drops it again:

```ddd
aggregate Lathe extends Asset is optimisticallyConcurrent, has crud { spindles: int }
```

```sql
ALTER TABLE "c"."assets" ADD COLUMN "kind" TEXT NOT NULL;
ALTER TABLE "c"."assets" ADD COLUMN "spindles" INTEGER NULL;
```

The `kind` add needs no `--allow-destructive`: until the first subtype arrives
nothing can write the base's table, so it is empty. The add carries no default,
so a row written out of band fails it rather than being stamped with a subtype it
never was. Dropping the last subtype drops `kind` and the subtype's columns, which
is destructive (its rows lose their type), so it needs `--allow-destructive`.

### Polymorphic reads (`find all <Base>`)

Both strategies provide a polymorphic read home that returns the union of all
concrete subtypes. The abstract base has no rows of its own, so the reader is emitted
per backend as infrastructure.

The contract is **one native read**: every row comes back as
its real subtype, a row filtered by the base's restriction or by its own
subtype's is absent, and the order (`id`) and the page window are global across
subtypes — never per-subtype reads concatenated. The IR fact every backend
renders is `polymorphicReadFor` (`src/ir/enrich/read-scope.ts`): under TPH the
root's restrictions plus each concrete's own, root-hosted and guarded by its
discriminator (`kind <> 'Car' OR <pred>`); under TPC each concrete's full scope,
unioned or merged in the global order.

A base in the middle of a shared table (`abstract aggregate Company extends Party`) is
read as the rows of the concretes below it (`baseReadFor`): each concrete's own read
applies its whole scope, `kind` included, and the reader merges them. A frozen backend
has no reader for it: it derives no route, and a written one, or a test or page that
calls one, is refused (`loom.target-frozen-unsupported`).

```ddd
abstract aggregate Party { name: string }
abstract aggregate Company extends Party { size: int }
aggregate Firm extends Company { vat: string  create(name: string, size: int, vat: string) { … } }
```

```ts
// node: company.repository.ts, findPage(), serving GET /api/companies
const found = await Promise.all([
  this.#query(async (conn) => ({ total: …, ids: (await conn.select({ id: schema.parties.id }).from(schema.parties).where(firmScope({ by: this.#work.caller }))…).map((r) => r.id) })),
]);
```
<!-- gate: `test/fixtures/corpus/base-reference.ddd` -->

On the wire the read is `GET /api/<bases>?page=&pageSize=` answering the paged
envelope (`items`, `page`, `pageSize`, `total`, `totalPages`), each item the
tagged-union shape of [`payloads.md`](payloads.md): `{ "type": "Car", …Car's own
wire fields }`. Under TPH `GET /api/<bases>/{id}` answers one tagged row, or 404
when a restriction hides it.

Authorization rides the base read the way it rides each concrete's own. Before
it loads, the base read checks every concrete's list-read gate (a `requires`, a
`policy { read … }` line, or the `denyByDefault` one) and answers **403** if the
caller fails any of them — the same pre-load, no-existence-oracle 403 the
concrete's own route answers, on the list and the by-id read alike. A caller who
may read only one subtype therefore gets 403 from the base read, not a list of
that subtype's rows. A concrete's
`mask unless` fields are redacted per row through that concrete's own masked
serializer, under the caller's principal, and row `filter`s still drop rows (404
by id). The gates are `polymorphicReadGates` and the masked concretes
`polymorphicReadMasked`, beside `routedPolymorphicRead`
(`src/ir/plan/repo-polymorphic.ts`); the operations a routed base serves are
`polymorphicReadOperations` there, and a page's or a test's call of them (`FleetApi.listVehicles()`, and
`FleetApi.getVehicleById(id: …)` for TPH) resolves against them.

In a model the base read is a `queryHandler` whose whole body is the one read,
`Party.all()` or `Party.get(id)`, routed at `GET /<bases>` or
`GET /<bases>/{id}`; `routes(of:)` writes it, and the base reader above serves
it under the handler's name (`listParties`). Any other read of a base is `loom.repository-base-read`.

A concrete's own list read, `GET /api/<concretes>`, pages like any relational
aggregate under either layout: one `kind`-scoped query over the shared table, or
one over the subtype's own. Where a frozen backend hosts the context, a TPC
subtype's list answers the whole scoped read as a bare array on every host: the
frozen base reader merges those reads in the global order before it pages.

| Backend (`platform:`) | polymorphic base reader |
|---|---|
| `node` (Hono / Drizzle) | a read-only `<Base>Repository`. TPH: one select over the shared table carrying the root's and every subtype's kind-guarded restrictions, ordered by `id`, paged in SQL, each row hydrated as its `kind`. TPC: a page asks each concrete's table for its count and its first ids in `id` order, merges the ids and loads the rows of the page through the concrete repos; a document or event-sourced concrete is read whole, since its restrictions run in memory. Routed as `GET /api/<bases>` (+ `/{id}` under TPH) with a `<Base>Response` discriminated union. A query-time projection `from <TPH base>` that aggregates applies the same guarded subtype restrictions; a per-row projection `from` either kind of base, or a `join` onto one, merges each concrete repo's own read in `id` order |
| `node` (Hono / MikroORM 7) | a read-only `<Base>Repository` with the same `findById` / `findPage` as the Drizzle one, routed the same way. TPH is **native single-table inheritance**: an abstract root `EntitySchema` with `discriminatorColumn: "kind"` + `discriminatorMap`, and an `extends` schema per concrete, so the read is ONE `em.find(<Root>Row, {}, { orderBy: { id: "asc" }, limit, offset })` that the ORM hydrates as each row's subclass. The read scope is declared once on the schemas as named `default: true` filters (below), so the reader states no restriction. TPC: as on Drizzle |
| `dotnet` (.NET / Dapper, TPH) | a read-only `I<Base>Repository` / `<Base>Repository`: one `SELECT` over the shared table under the root's and every subtype's kind-guarded restrictions (the base's generated `<Base>Scope.Polymorphic`), `ORDER BY id LIMIT/OFFSET` plus a `COUNT(*)` for `total`, and `reader.GetRowParser<BaseRow>(typeof(<Concrete>Row))` switching the row parser per `kind`. A concrete with contained parts or `X id[]` references cannot hydrate from its root row, so its ids are loaded in order through its own repository (same scope). Routed as `GET /api/<bases>` (+ `/{id}`) answering the concrete's own `<Concrete>Response` plus the `type` tag. Dapper TPC shares the EF merged-in-`Id`-order reader |
| `dotnet` (.NET / EF Core) | a read-only `I<Base>Repository` / `<Base>Repository`. TPH: one query over `DbSet<Base>`, where EF applies the root's filters and every subtype's type-guarded ones, `OrderBy(Id)` + `Skip`/`Take`, each row materialised as its concrete type. TPC (the base excluded via `modelBuilder.Ignore<<Base>>()`): each concrete repo's own read, merged in `Id` order, then paged. Routed as `GET /api/<bases>` (+ `/{id}` under TPH), each item the concrete's `<Concrete>Response` plus `type`. The Dapper TPH reader is the row above |
| `phoenix` (Ecto) | a read-only `<Base>Repository`. TPH: one query from the root schema's `base_query/0` — the root's schema hosts its own restrictions and every subtype's, kind-guarded, and `Repo.prepare_query/3` applies them — ordered by `id`, paged in SQL, each row projected onto its concrete schema by `kind` (then its associations preloaded). TPC: each concrete's scoped read (`base_query/0` + `prepare_query`) up to the page window, merged in `id` order, then paged; a `shape: document` concrete's in-app filtered repository stands in. `list(page, page_size, current_user)` / `find_by_id(id, current_user)`; the controller tags each row with its concrete's `serialize_<concrete>/1` + `"type"`. A projection `from <TPH base>` reads the root's scoped `base_query/0` |
| `python` (FastAPI / SQLAlchemy) | native SQLAlchemy single-table inheritance: the root row class is mapped `polymorphic_on` its `kind` (`polymorphic_abstract`), each concrete is a mapped subclass with its `polymorphic_identity`, and every restriction rides the read-scope hook (`app/host/read_scope.py`, a `do_orm_execute` listener adding `with_loader_criteria`), each subtype's own root-hosted and kind-guarded. TPH: a read-only `<Base>Repository` whose reads are one `select(<Base>Row)` ordered by `id` and paged in SQL, each row hydrated as its subclass. TPC: each concrete repo's own read, merged in `id` order, then paged. Routed as `GET /api/<bases>` (+ `/{id}` under TPH) with a `<Base>Response` discriminated union. A query-time projection `from <TPH base>` gets the guarded subtype restrictions from the same hook |
| `java` (Spring Boot / JPA) | a `<Bases>Controller` serving `GET /api/<bases>` (+ `/{id}` under TPH). TPH: one JPQL `select e from <Base> e order by e.id`, paged with `setFirstResult`/`setMaxResults`. Hibernate hydrates each row as its `@DiscriminatorValue` subclass. Every restriction of the hierarchy is hosted on the root entity, kind-guarded (`@SQLRestriction`, or an auto-enabled `@Filter` when some read `ignoring`s it or it reads the principal), so the query applies the base's restrictions and each row's own subtype's. The by-id read is a query, not `EntityManager.find`. TPC (`@MappedSuperclass`, which JPQL cannot select from): each concrete repository's scoped `findAll()`, merged in `id` order, then paged. Each item is the concrete's own response body plus `type`, through its `fromMasked` mapper when it masks fields. Every concrete's list-read gate runs before the load and answers the concrete's own 403. Tenancy is one of those root-hosted filters (its claims per-query `@ParamDef` parameters), so a tenant-scoped hierarchy is routed too |

**Read scope helpers (drizzle and Dapper).** Neither has a global query filter or
an inheritance mapping, so the `kind` scope and every capability / tenancy / deny
predicate must be applied by every read *and* write statement. Both adapters render
the read-scope fact once per aggregate into a generated helper and every statement
calls it: drizzle's `<ctx>/read-scopes.ts` exports `<agg>Scope({ ignoring?, write?, by })`
(`forkliftScope()` for a read, `forkliftScope({ ignoring: ["softDeletable"] })` for an
`ignoring` read, `forkliftScope({ write: true })` for the `kind` scope alone on a
save / delete; a scope that compares with the user requires `by`, the caller of the
repository's `work`); Dapper emits an `internal static class <Agg>Scope` beside each
repository (`"… WHERE id = @id AND " + ForkliftScope.Where`, a `Where…Ignoring_<cap>`
constant per `ignoring` clause, `Runtime(FilterBypass)` for a retrieval whose clause
arrives at runtime). Only a capability-contributed restriction is droppable by
`ignoring`; the `kind` scope, a `deny` carve-out and a bare `filter` never are.
`test/generator/hono/drizzle-read-scope-census.test.ts` and
`test/generator/dotnet/dapper-read-scope-census.test.ts` pin that no other generated
statement spells a scope predicate.

Under TPC, identity stays **per-concrete** (each concrete keeps its own
strongly-typed `<Concrete>Id`); there is no shared `<Base>Id`, and a polymorphic
`<Base> id` reference is rejected — so the readers expose `findAll` only, with no
polymorphic `findById` target. Under TPH the shared table does carry a
single identity, so `<Base> id` refs and a `findById` on the base reader are
available there.

### MikroORM: schema filters, not hand-ANDed predicates

`persistence: mikroorm` declares an aggregate's read scope **once**, on its
`EntitySchema` (`src/generator/typescript/emit/mikroorm-schema-filters.ts`,
rendered from `readScopeFor`), and the repositories state only their own `where`:

```ddd
abstract aggregate Vehicle is tenantOwned, optimisticallyConcurrent { plate: string }
aggregate Car extends Vehicle is tenantOwned, softDeletable, optimisticallyConcurrent has softDelete {
  seats: int
  filter this.seats > 0
}
criterion CarsByPlateAll(p: string) of Car = this.plate == p
criterion CarsByPlate(p: string) of Car = this.plate == p
```

```ts
// <ctx>/entities.ts — the root hosts its own AND every concrete's restrictions
export const VehicleRowSchema = new EntitySchema<VehicleRow>({
  class: VehicleRow, tableName: "vehicles", abstract: true,
  discriminatorColumn: "kind",
  discriminatorMap: { "Car": CarRow, "Truck": TruckRow },
  properties: { /* id, kind, plate, tenant … */ },
  filters: {
    "tenantOwned":  { name: "tenantOwned", cond: () => ({ tenant: userOf(this.#work.caller).operatingTenant }), default: true },
    "softDeletable": {
      name: "softDeletable", args: false, default: true,
      cond: (_args, _type, _em, _options, entity) => {
        const parts: object[] = [];
        if (entity === "VehicleRow" || entity === "CarRow") parts.push({ $or: [{ kind: { $ne: "Car" } }, { isDeleted: false }] });
        return parts.length === 0 ? {} : { $and: parts };
      },
    },
    "loom.filter": { /* Car's bare `filter this.seats > 0`, guarded the same way */ },
  },
});
export const CarRowSchema = new EntitySchema<CarRow, VehicleRow>({ class: CarRow, extends: VehicleRow, properties: { seats: { … } } });

// <context>/car.repository.ts — no `kind`, no capability conjunct
em.findOne(CarRow, { plate: p })
em.findOne(CarRow, { plate: p }, { filters: { "softDeletable": false } })   // ignoring softDeletable
```

- **Named by provenance.** A capability's filter is named after the capability, so
  `ignoring X` is `{ filters: { X: false } }`. A bare `filter` and a `policy`
  deny have fixed names (`loom.filter`, `loom.deny`) no `ignoring` can name.
- **Root-hosted, kind-guarded.** MikroORM applies a filter declared on a subclass
  only to queries *of* that subclass, so a retired `Car` would leak from
  `find(Vehicle)`. The root therefore hosts every concrete's restrictions, guarded
  by its discriminator. A concrete's predicate may name a column only that
  concrete has, and MikroORM rejects a condition on a property the queried entity
  lacks, so the guarded condition joins the filter only for a query of the root
  or of that concrete (the `entity` argument of the `cond`).
- **Fail closed.** A principal predicate is a function `cond`: it reads the
  caller the query's manager was given (`managerFor(em, work.caller)`), so a query
  that names no caller throws instead of reading unscoped.
- **Writes.** Filters also apply to `nativeUpdate` / `nativeDelete` and to the
  versioned save's existence probe. Those statements are scoped by id (and
  version) alone — the caller already loaded the row through the read scope — so
  they pass `{ filters: false }`: a soft-deleted row is still found as existing
  (else the save would INSERT a duplicate key) and an `ignoring`-loaded aggregate
  stays savable. The UPDATE runs through the concrete's Row, so a foreign-subtype
  id matches nothing and raises `ConcurrencyError`. The discriminator is only
  *stamped* on an insert/upsert payload (a native insert does not set it).
- **QueryBuilder reads** (query-time projection aggregations) are not filtered by
  themselves: they call `await qb.applyFilters({ … })` (the same `ignoring` map).
- **Not filtered:** `shape: document` / event-sourced aggregates, which have no
  queryable columns and evaluate their scope in the app.

## Backend gating

TPC emission is wired on every backend. TPH emission ships on all five backends
(node/Hono, .NET, Phoenix, Python, Java) — the gate fires only when **no DB
backend** hosts the context, which is an **IR-validate error** (not a warning):
there is no implemented emission target. The error names the offending
platform(s) and suggests either hosting the context on a DB backend deployable
or switching to `inheritanceUsing: { <Agg>: ownTable }` on the binding (which works everywhere).

> Platform-literal note (D-PHOENIX-SURFACE / D-NODE-PLATFORM): the canonical
> backend literals are `node` (the JS runtime, ex-`hono`), `dotnet`, and
> `phoenix` (ex-`phoenixLiveView`). The legacy spellings still parse as aliases.

## Unique keys on a TPC base — `loom.unique-tpc-not-hierarchy-wide`

A `unique (…)` key on an abstract base follows the base's table layout:

- **`sharedTable` (TPH):** the hierarchy has one table, so it gets one index
  (`parties_email_uq`), and the key is unique across every subtype. The enrich
  pass still copies the key onto each concrete, because the concrete's write
  surface has to know a duplicate can happen. The Hono per-router `23505` →
  409 arm and the Ecto `unique_constraint` gate on it. The Ecto constraint
  names the shared table's index. Without the copy, a duplicate posted
  through `/customers` answered 500.
- **`ownTable` (TPC):** the base owns no table. The enrich pass copies the key
  onto each concrete, beside the merged fields. Each concrete table then gets
  its own index, named for that table. Every per-table consumer of the key sees
  it: the migration on all five backends, the .NET Dapper `DbSchema` bootstrap,
  the Hono per-router `23505` → 409 arm, and the Ecto `unique_constraint`.

Both layouts are checked at runtime, on every SQL backend, by the
migration-evolution tier (`runUniqueIndexEvolutionGate`).

```ddd
abstract aggregate Party is optimisticallyConcurrent {
  name: string
  email: string
  unique (email)
}
aggregate Customer extends Party is optimisticallyConcurrent, has crud { creditLimit: decimal }
aggregate Supplier extends Party is optimisticallyConcurrent, has crud { rating: int }
// resource … { …, inheritanceUsing: { Party: ownTable, Customer: ownTable, Supplier: ownTable } }
```
```sql
CREATE UNIQUE INDEX "customers_email_uq" ON "parties"."customers" ("email");
CREATE UNIQUE INDEX "suppliers_email_uq" ON "parties"."suppliers" ("email");
```

Each subtype rejects its own duplicates: a second `Customer` with the same
`email` answers 409. A `Customer` and a `Supplier` can still share an `email`,
because no index spans the two tables. When a TPC base with two or more
concretes declares a key, it raises a warning:

```text
loom.unique-tpc-not-hierarchy-wide warning: `unique (email)` on abstract aggregate 'Party' (`inheritanceUsing: { Party: ownTable }`) is enforced per concrete table (customers, suppliers) — each subtype rejects its own duplicates, but the same value can still exist once in EACH sibling table.  If the key must be unique across the whole hierarchy, map it to one shared table: `inheritanceUsing: { Party: sharedTable }`.
```

If the key must be unique across the whole hierarchy, use `inheritanceUsing:
{ Party: sharedTable }`. A concrete's own `unique (…)` keys stay as they are, and a
concrete that redeclares the same column list does not get a second copy. Before
this, a TPC base's keys reached no table, so no backend enforced them.

### A key declared on a TPH concrete

A `unique (…)` that a `sharedTable` **concrete** declares itself is an index on
the shared table, partial on the concrete's `kind` discriminator, and named
with it (`<table>_<kind>_<cols>_uq`):

```ddd
abstract aggregate Machine is optimisticallyConcurrent { serial: string  unique (serial) }   // layout sharedTable
aggregate Lathe extends Machine is optimisticallyConcurrent, has crud { model: string  unique (model) }
aggregate Press extends Machine is optimisticallyConcurrent, has crud { model: string }
```
```sql
CREATE UNIQUE INDEX "machines_serial_uq" ON "floor"."machines" ("serial");
CREATE UNIQUE INDEX "machines_lathe_model_uq" ON "floor"."machines" ("model") WHERE kind = 'Lathe';
```

A second Lathe with the same `model` answers 409 on every backend (the Ecto
changeset names the scoped index). A `Press` may reuse a Lathe's `model`.

The index is partial because the table, and any column two concretes both
declare, is shared. `Lathe.model` and `Press.model` are the same `model`
column, so a full index would also refuse a Press whose model matches a
Lathe's, and nobody declared that constraint. `WHERE kind = 'Lathe'` limits the
index to the rows the declaration covers. A key declared on the **base** stays a
full index, because the base declared it for the whole hierarchy. (On a
`softDeletable` hierarchy the predicate gains `AND is_deleted = false`.)

Before this, only the base's keys were read, so a concrete's own key reached no
index and a duplicate answered 201. The migration-evolution tier checks both
the 409 and the cross-concrete 201 on all five SQL backends.

## Validation rules

| Code | Fires when |
|---|---|
| `loom.extends-non-abstract` | `extends` names an aggregate that is not `abstract` |
| `loom.extends-self` | an aggregate `extends` itself |
| `loom.inheritance-modifier-misplaced` | an `inheritanceUsing:` entry for an aggregate that is neither an abstract base nor a subtype |
| `loom.abstract-aggregate-behavior` | an abstract base declares `create` / `operation` lifecycle behaviour |
| `loom.repository-base-read` | a read of an abstract base that is not a one-read `queryHandler` at the base's own route (see [Polymorphic reads](#polymorphic-reads-find-all-base)) |
| `loom.abstract-aggregate-contains` | an abstract base holds entity parts, written with `contains` or as a plain field of the part's type — the base owns no repository and concretes do not inherit its parts, so the part's table would have no reader and no writer. Declare the containment on each concrete instead |
| `loom.polymorphic-id-ref-unsupported` | a `<Base> id` reference to an `ownTable` (TPC) base |
| `loom.unique-tpc-not-hierarchy-wide` | **warning** — an `ownTable` (TPC) base with two or more concretes declares `unique (…)`. Each concrete table enforces the key on its own, but nothing spans the sibling tables (see [below](#unique-keys-on-a-tpc-base--loomunique-tpc-not-hierarchy-wide)) |
| `loom.es-tph-forced-own-table` | a document / embedded concrete under a TPH base must carry an `ownTable` entry (D-EMBEDDED-TPH); an event-sourced concrete is `ownTable` by derivation |
| `loom.inheritance-shared-below-own` | a `sharedTable` entry below an `ownTable` root: the shared table of a hierarchy is its root's, and this root has none |
| (storage gate) | a `sharedTable` (TPH) hierarchy whose context has no node/Hono, .NET, Phoenix, Python, or Java host |

## Capabilities and inheritance — a base's capabilities apply to every subtype

A `Car` is a `Vehicle`. When the abstract base applies a capability, every
concrete subtype gets all of it, not just its columns: the enrich pass merges
the base's fields, capability `filter`s and bare `filter` declarations, stamps,
capability tags (`tenantOwned` included) onto each concrete (D-INHERITED-CAPABILITIES). Under `ownTable`, its `unique (…)` keys are merged too
([above](#unique-keys-on-a-tpc-base--loomunique-tpc-not-hierarchy-wide)).

```ddd
abstract aggregate Vehicle is softDeletable, optimisticallyConcurrent { name: string  plate: string }
aggregate Car   extends Vehicle is optimisticallyConcurrent { seats: int }
aggregate Truck extends Vehicle is optimisticallyConcurrent { payload: int }
criterion TrucksByPlate(plate: string) of Truck = this.plate == plate
// … let all = Truck.all(TrucksByPlate(plate)) ignoring softDeletable
```

```ts
// node — truck-repository.ts: every Truck read hides soft-deleted rows…
.where(and(eq(schema.vehicles.kind, "Truck"), not(eq(schema.vehicles.isDeleted, true))))
// …and `ignoring softDeletable` lifts exactly that filter
.where(and(eq(schema.vehicles.plate, plate), eq(schema.vehicles.kind, "Truck")))
```

- **`ignoring <baseCap>` works on a subtype.** The capability is the subtype's
  own as far as the bypass validator is concerned.
- **`tenantOwned` is inherited too.** `abstract aggregate Vehicle is tenantOwned` makes every subtype tenant-owned (column, filter and stamp) with
  no marker of its own.
- **Repeating the base's capability on a subtype is harmless.** The inherited
  filter is applied once, not twice.
- **A subtype's `filter` reads through the hierarchy.** `criterion Live of Car =
  !this.retired` works when `retired` lives on the abstract base — the predicate
  is typed and lowered against the merged field set on every backend.

### A `policy` line on a base

`policy { read Vehicle requires … }` and `policy { write Vehicle requires … }`
hold for the base and for every concrete below it, through a base in the middle
too. A concrete's own line is added to the base's with "and"; it never replaces it.

```ddd
policy {
  read Vehicle requires currentUser.role == agent or currentUser.role == clerk
  read Truck requires currentUser.role == agent      // a clerk reads a Car and no Truck
}
```

```ts
// node: truck's GET /trucks/{id} asks both lines
if (!((currentUser.role === "agent" || currentUser.role === "clerk") && currentUser.role === "agent")) throw new ForbiddenError("Forbidden: find byId");
```
<!-- gate: `test/fixtures/corpus/policy-on-base.ddd` -->

The gate of each aggregate is asked of `readGateLine` / `writeGateLine`
(`src/ir/util/policy-lines.ts`).

`deny on Vehicle` and `deny write on Vehicle` close every concrete below the
base in the same way. A level or row rule (`allow … on`), `has sharing` and
`exists` on a member of a hierarchy are refused
(`loom.policy-scope-inheritance-unsupported`, `loom.exists-unsupported`).

### What a subtype may change

| Written on the base | For a subtype |
|---|---|
| `policy { read \| write … requires }`, `deny`, `filter`, a capability | holds; the subtype's own is added |
| `is changeAudited` | each subtype is audited under its own name and has its own history |
| `mask unless`, `secret`, `internal`, `sensitive(…)` on a field | holds; a subtype that declares the field again repeats it (or says `internal` for the base's `protected` or `stamped`, `secret` for any), or is `loom.inherited-field-unprotected` |
| a getter or a function | a subtype may declare it again. A projection over the base masks it under what the base's version and every subtype's version read |
| the tenancy registry | `loom.tenancy-registry-abstract`: name a concrete aggregate |

```ddd
abstract aggregate Person { name: string  derived tag: string = this.name }
aggregate Staff extends Person has crud {
  ssn: string mask unless currentUser.role == agent
  derived tag: string = this.ssn
}
projection Tags requires true { tag: string  from Person as p  select tag = p.tag }
```

```ts
// node: a caller who may not read `ssn` is not shown it as a Person's `tag`
const seesTag = currentUser !== null && (currentUser.role === "agent");
return wire({ tag: seesTag ? r.tag : null });
```
<!-- gate: `test/ir/rules-on-base.test.ts`, `test/fixtures/corpus/audit-on-base.ddd` -->

### How .NET EF hosts TPH filters (D-EF-TPH-ROOT-READS)

EF Core registers a query filter on the **root** entity type of a hierarchy
only. Loom therefore hosts every TPH filter on the root config. A filter the
root declares (and every subtype inherits) is registered once, unguarded, and
an `ignoring` on any subtype names that root filter. A subtype's own filter is
type-guarded so it constrains that subtype's rows alone — its predicate may read
a column only that subtype has — and prefixed (`Car_IsDeletedFilter`) so two
subtypes carrying the same capability cannot overwrite each other's key. Every
read of a concrete starts from the root set, the one query source over which EF
translates the guard; the `AppDbContext` exposes no `DbSet<Car>` at all, so a
read naming one does not compile.

```ddd
abstract aggregate Vehicle is tenantOwned, optimisticallyConcurrent { plate: string }   // inheritanceUsing: { Vehicle: sharedTable } on its state binding
aggregate Car extends Vehicle is softDeletable, optimisticallyConcurrent has softDelete { seats: int }
criterion CarsByPlateAll(p: string) of Car = this.plate == p
```

```csharp
// VehicleConfiguration.cs — Car's own filter, hosted on the root
builder.HasQueryFilter("Car_IsDeletedFilter", x => !(x is Car) || (!((Car)x).IsDeleted));
// AppDbContext.cs — the base's tenancy filter, per request
modelBuilder.Entity<Vehicle>().HasQueryFilter("TenantIdFilter", x => x.TenantId == _currentUser.User.TenantId);
// CarRepository.cs — every Car read starts from the root; `ignoring` names the filter
_db.Vehicles.OfType<Car>().IgnoreQueryFilters(["Car_IsDeletedFilter"]).Where(x => x.Plate == p)
```

```sql
WHERE v."TenantId" = @tenant AND (v.kind <> 'Car' OR NOT (v."IsDeleted")) AND v.kind = 'Car' AND v.plate = @p
```

TPC hierarchies keep `modelBuilder.Ignore<Base>()`: each concrete is a
standalone entity type with filters of its own.

## Deferred (gated, not emitted)

- **Mixed strategy (proposal Pattern 3)** — a per-concrete `inheritanceUsing: { <Agg>: ownTable }` entry
  override of a TPH base, and the `UNION ALL` polymorphic read it would require,
  are rejected (`loom.tph-own-override-unsupported`,
  `loom.polymorphic-id-ref-mixed-strategy`).
- **`contains` on a TPH concrete (proposal Pattern 4)** — **supported**: the
  part emits its own table FK'd to the shared base table (TPT-via-`contains`,
  since a TPH concrete's id is the shared-table row id). TPC concretes are unaffected — each is a standalone table
  and its parts join normally.
- **TPH on React** — N/A; the frontend consumes the concrete wire shapes, it
  does not own storage. TPH ships on node/Hono (`kind` column), .NET (EF Core
  `HasDiscriminator`), Phoenix (Ecto shared-table schemas self-filtering on
  the `kind` column), Python, and Java; see backend gating above.
