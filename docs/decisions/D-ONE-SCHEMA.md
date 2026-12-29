# D-ONE-SCHEMA — every backend maps the one schema the shared migrations derive

**Reference:** [ch 03 § `valueObject`](../language-reference/03-domain-modeling.md#valueobject)

**Status:** PINNED.

**Problem.** Deployables bound to one postgres `storage` share its database,
and only the first of them applies migrations; every other deployable reads and
writes tables a different backend created. That is sound only if every backend
maps the same physical layout. The SQL backends render the schema through one
renderer, but the Ecto emitter projected it onto a layout of its own (bundled
`timestamps()` columns, a synthetic id on value-collection rows, its own index
names, a value object folded into one json column), so a Phoenix deployable
beside any other backend failed every read and write on the other side's
tables.

**Decision.** In the relational shape there is ONE schema per database, derived
once as `MigrationsIR` in phase ⑨. Every backend and persistence adapter maps it
exactly: the same tables, columns, column types, keys, constraints and index
names, and no extra columns. A value object is its prefix-named leaf columns; a
value-object collection is a child table keyed by `(parent_fk, ordinal)`; an
index carries the shared name. An emitter whose ORM wants a different layout
adapts its mapping, never the schema.

json columns appear only where the model asks for them: a `shape: document`
aggregate's tree, an embedded aggregate's parts and its root's collections
(a value-object list, a reference list; it has no child tables), the `json` field type, the audit
before/after snapshots and file references. A single value object on an embedded
root is its leaf columns, as on a relational one. Those columns are part of the one
schema too, so every backend creates them identically; the shared-database leg
measures `shape: embedded` and `shape: document` cases like any other.

One name depends on who owns the tables: a schema a live backend owns calls the
column of an `X id` field `<name>_id`, and one a frozen backend owns keeps the
field's name (`columnNamingOf`, `src/ir/util/column-name.ts`).  A context is
hosted by exactly one backend (`loom.deployable-shares-context`), so no two
backends read one table under two names.

An adapter that did not map the shared schema would be honest about it: a
`loom.<adapter>-shared-database` diagnostic would refuse it beside a deployable
of another layout, as a tracked gap, not a supported variant.  None does.  The
two node adapters apply the same migration files against the same ledger
(MikroORM through its EntityManager, so a MikroORM project carries no Drizzle
dependency), and an adapter whose tables are named unqualified reaches the
chain's schemas through the connection's `search_path`.

A mapping without an ORM type that spans several columns composes a value
object from its leaf columns itself: the Dapper repositories read the leaves
into their row and build the value through the record's `FromStored`, which
skips the invariants (a stored row is trusted).  An ORM whose schema type cannot
span several columns maps a value object as its
leaf columns plus an in-memory value composed from them: Ecto declares the leaf
fields and a virtual value-object field, and the generated `<App>.Platform.RepoRecords`
composes it on every read and decomposes it on every write.  `<App>.Repo` stays
the plain Ecto repo; the seam is a module of its own, so nothing about the repo
behaves differently from what a Phoenix developer expects.  Hand-written Elixir
beside the generated code (an `extern` body, an ejected file) reads and writes
an aggregate through `<App>.Platform.RepoRecords` for the same reason the emitters do:
a raw `Repo.all` returns the struct with its value objects unset, and a raw
`Repo.insert` of a changed value object writes none of its columns.

Reading an optional value object back from its leaf columns, a reader takes
it as absent exactly when every required leaf is NULL (when it has no required
leaf, when every leaf is NULL).  The shared null-consistency CHECK makes that
exact: when the required leaves are NULL, so is every other leaf of the value
object.  The node, Dapper, Python and Elixir readers take the leaves to probe
from one function, `absenceProbe` (`src/ir/plan/value-object-columns.ts`); EF
Core and Hibernate take a value object as absent when every leaf is NULL, which
answers the same on every row the CHECK admits.

**Mechanism.**

- `OWN_LAYOUT_PERSISTENCE` (`src/platform/adapter-metadata.ts`) lists the
  adapters that lay tables out their own way, each with its
  `loom.<adapter>-shared-database` refusal; it is empty.
- `test/system/shared-database-layout-census.test.ts` reads every
  database-bearing backend and persistence adapter off the registry. An adapter
  not in the list must emit the shared DDL statement for statement; one in it
  must have its refusal.
- `test/system/frozen-emitter-census.test.ts` holds the elixir emitters, which
  read and write only through `<App>.Platform.RepoRecords`, the one place a stored
  value object is composed from and decomposed into its leaf columns.
- The multi-backend leg (`npm run test:multi-backend`) boots every backend and
  adapter on one database and one cache, rotates the owner of the migrations,
  and has every member read every other member's writes; it also writes the
  optional value object's rows straight to the table — required leaf set,
  every leaf NULL — and requires every member to read them alike, and the
  database to refuse a row whose required leaf is NULL while an optional one
  is set.
- The booted shared-database leg (`LOOM_BH_ELIXIR_SCHEMA=shared`,
  `test/behavioral/shared-schema.mjs`) runs every elixir behavioural case as a
  non-owner on the schema a python deployable's migrations create, and requires
  the elixir migrations to create the identical catalog — every table, the
  machinery tables (outbox, audit and provenance history, timer claim, consumer
  inbox) included; only each migrator's own bookkeeping table is left out.

**Affects.** `docs/migrations.md`,
`docs/language-reference/02-systems-and-topology.md`, the Ecto migration and
schema emitters, `src/ir/validate/checks/orm-adapter-checks.ts`.

**Enforced by:** `test/system/shared-database-layout-census.test.ts`, `test/system/frozen-emitter-census.test.ts`, `test/system/value-object-absence-census.test.ts`
