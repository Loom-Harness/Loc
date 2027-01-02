# Migrations

`MigrationsIR` is the schema delta a generated stack applies to bring its
Postgres database in line with the `.ddd` source. It is the **only secondary IR
in the compiler** — `emitProject` (`src/platform/surface.ts`) hands each
platform the enriched `LoomModel` contexts for everything else, but schema
migration is the one place where (a) the table layout is a pure
function of the enriched IR that every DB backend needs identically, and (b) the
output is *stateful* (it diffs against the schema the committed migration
chain already builds). Deriving it
once in phase ⑨ and handing the same `MigrationsIR[]` to Drizzle, EF Core, Ecto,
Flyway, and the Python runner gives each of them one source for its schema
rather than five hand-kept emitters. The rendering is per adapter: the SQL
adapters share one Postgres renderer, Ecto translates the steps into its own
DSL, and an adapter that keeps its own layout refuses to share a database with
another one. `test/system/shared-database-layout-census.test.ts` holds that
split: every canonical adapter emits the shared DDL statement for statement,
and every own-layout adapter carries its `loom.<adapter>-shared-database`
refusal.

> Builder: [`src/system/migrations-builder.ts`](../src/system/migrations-builder.ts).
> Type: [`src/ir/types/migrations-ir.ts`](../src/ir/types/migrations-ir.ts).
> SQL renderer: [`src/generator/sql-pg.ts`](../src/generator/sql-pg.ts).

## The shape

One `MigrationsIR` is produced **per generation of a migration chain** — one per
entry of the [migration chains](#the-migration-chain--migrations-beside-the-source).
A system records one chain per context (its schema-stamped tables) and one per
backend deployable (its runtime tables) — `migrationChains`
(`src/ir/plan/migration-chains.ts`):

```ts
interface MigrationsIR {
  chain: "context" | "deployable";
  module: string;        // the chain's name: the context's or the deployable's
  storageName: string;   // physical storage binding (pg, analyticsDb), or ""
  baseline: SchemaSnapshot | null;   // the chain's schema before; null for its Initial
  next: SchemaSnapshot;              // the chain's schema after
  steps: MigrationStep[];            // ordered ops baseline → next
  version: string;       // version — unique across every chain, increasing along each
  name: string;          // "Initial", or the `migrate add` name ("AddOrderStatus")
}
```

A `SchemaSnapshot` is an alphabetically-sorted list of `TableShape`s
(`{ name, schema?, columns, primaryKey, foreignKeys, indexes, checks? }`).
`MigrationStep` is a closed union of `createTable` / `dropTable` / `renameTable` /
`addColumn` / `dropColumn` / `renameColumn` / `alterColumnNullable` /
`alterColumnType` / `alterColumnDefault` / `addIndex` / `dropIndex` /
`renameIndex` / `addCheck` / `dropCheck` / `addForeignKey` / `dropForeignKey` / `sqlComment` /
`backfillColumn` / `sqlExec`. Backends only translate steps to native syntax —
they never re-derive the schema from the IR.

**Every delta step carries a `schema?`** — the owning bounded context's Postgres
schema, exactly as `createTable` carries it on the nested `TableShape`. Without it
an `ALTER`/`DROP`/`CREATE INDEX` on a schema-qualified system targets the wrong
relation or fails (`ALTER TABLE "sales"."orders" …`, not a bare `orders`). The
SQL renderer and the Ecto emitter both qualify the relation from the step's
schema.

## Phase ⑨ derivation

`buildMigrations(sys, snapshots)` (called by `ddd migrate add` and by the
system orchestrator, not by `ir/`) walks every chain `migrationChains(sys)`
names — per needsDb backend deployable in declaration order, its deployable
chain, then one chain per context it hosts (a context no backend hosts records
nothing):

1. Build `next = schemaFromModule(…)` — the table list the current source
   describes: a context chain's tables are every table its context owns (each
   stamped with the context's schema, its `audit_records` and
   `provenance_records` included), a deployable chain's are the runtime tables
   its hosted contexts need (the outbox, the inbox, the timer claim — none of
   them carries a context schema; where they live is the deployable's
   [system-table placement](#system-tables)).
2. Read `baseline` from the `SnapshotStore` — the chain's schema at its head
   (`headSnapshots`, keyed `<kind>:<name>`), or nothing when the chain has no
   entry.
3. `steps = diffSchema(baseline, next)` — a pure diff. Same snapshot in ⇒ empty
   steps.

The result is a `MigrationDelta` — a `MigrationsIR` without a version. Only the
chain numbers a generation, when `ddd migrate add` records it (see
[The migration chain](#the-migration-chain--migrations-beside-the-source)).

`diffSchema` emits an **FK-safe global order**: rename tables first (the diff
pairs a renamed table with its new self, so every later step — a dropped
`CHECK`, column or index included — names it by its NEW name) → drop
indexes/columns (which unblocks table drops) → drop tables in **reverse-topological (child-first)** order
so a parent is never dropped while a child still references it → create tables in
**topological (parent-first)** order (Kahn's sort with an alphabetical tiebreak) so
an inline `REFERENCES` never points at a not-yet-created table (when two aggregates
refer to each other, node adds the key that points forward as an `ALTER TABLE` once
every table exists) → add columns (their
FK targets now exist) → alter columns → add indexes. `CHECK` constraints bracket
the column work — dropped first (a Postgres constraint keeps its columns alive,
so it must go before they can be dropped or renamed) and added last (every column
it names then exists under its final name). Tables are matched by
schema-qualified name (`sales.orders` ≠ `billing.orders`); an old snapshot whose
tables predate schema-qualification (no `schema` field) is reconciled by bare name
against a single same-named next table, so a format bump reads as "same table, now
qualified" rather than drop+recreate.

Between the diff and the emitted steps, `applyDestructivePolicy` classifies the
delta and enforces the **destructive-change gate** (see below).

## Destructive changes — the `--allow-destructive` gate

A delta can silently destroy data. `applyDestructivePolicy` classifies each step
and, unless `ddd migrate add` is run with `--allow-destructive`, **aborts** with a
`loom.migration-destructive` error naming the offending steps. A module's
`Initial` is always exempt — nothing pre-exists to destroy. The decision is made
once, when the generation is recorded, and the chain entry records it
(`"allowDestructive": true`); `generate system` replays the chain and takes no
such flag.

The flag accepts losing data. It does not record SQL that cannot run: a NOT NULL
column add with no backfill and no default fails on any table with rows, and an
optional column made required fails on any row that holds NULL. Either leaves the
service restarting, so it is refused with or without the flag, and the message
spells out the block to add:

```ddd
migration "backfill-priority" { Task.priority := 0 }
```

For a column made required, the backfill fills only the rows that hold NULL. A
backfill names an aggregate's own field, a value object included; for a column of
an entity part, write the statement yourself, and naming the column clears the
refusal:

```ddd
migration "backfill-memo" { sql before "UPDATE sales.line SET memo = '' WHERE memo IS NULL" }
```

Making the field optional clears either refusal, and a default clears an added
column's: it says nothing about rows that already hold NULL.

- **A removed context.** A context whose chain is recorded but which the model no
  longer declares derives a `dropTable` for each table its chain's head holds, and
  the same gate refuses it: `ddd diff` classes it breaking-for-data, `ddd migrate
  add` aborts with `loom.migration-destructive`, and `generate system` refuses with
  the unrecorded-change error. `ddd migrate add <name> <file.ddd> --allow-destructive`
  records the drop as the chain's next entry, which leaves its head empty and closes
  the chain. The chain stays under `migrations/contexts/<Context>/` and keeps
  rendering — its create and its closing drop — on the deployable its newest entry
  names (`host`), so an applied database replays the drop and a fresh one replays both.
  A chain recorded before entries named a host is rendered by the system's one database
  host, and refused when there is more than one.

- **Explicit rename intent (M-T2.1).** A top-level `migration "<name>" { Agg.old
  -> new }` block declares a rename directly, so the diff emits a
  `renameColumn` (plus an `alterColumnType`/`alterColumnNullable` when the column
  also changed) instead of drop+add — including the cases the heuristic below
  **cannot** collapse: **two renames on one table at once** and a
  **rename that also changes type**. The block is isolated from the domain model
  and ledger-style: it stays in source permanently and becomes a no-op once the
  rename is baked into the baseline snapshot (the next diff finds no old column to
  rename). Structural checks reject
  a self-rename and duplicate rename source/target (`loom.rename-*`,
  `loom.migration-duplicate-name`). See
  [#3340](https://github.com/Loom-Harness/Loc/issues/3340).

  ```ddd
  migration "rename-order-qty" {
    Order.qty       -> quantity
    Order.shippedAt -> fulfilledAt
  }
  ```
  ```sql
  ALTER TABLE "orders" RENAME COLUMN "qty" TO "quantity";
  ALTER TABLE "orders" RENAME COLUMN "shipped_at" TO "fulfilled_at";
  ```

  The model may declare a **new field under the old name**. The step then moves
  the old column, and the old name is added as a new, empty one:

  ```ddd
  aggregate Order has crud { cust: string?  buyer: string? }   // was: cust: string
  migration "buyer" { Order.cust -> buyer }
  ```
  ```sql
  ALTER TABLE "orders"."orders" RENAME COLUMN "cust" TO "buyer";
  ALTER TABLE "orders"."orders" ALTER COLUMN "buyer" DROP NOT NULL;
  ALTER TABLE "orders"."orders" ADD COLUMN "cust" TEXT NULL;
  ```

  The columns alone cannot say whether such a step has run, so a settled step is
  recorded in the snapshot's `appliedDataMigrations` ledger
  (`<block>#rename:<Aggregate>.<old>-><new>`) and does not run again; a step a later
  one undoes (`x -> y`, then `y -> x`) moves nothing. In a `sharedTable` hierarchy
  the column may also store another subtype's field of that name; the step is then
  refused with `loom.migration-shared-table-rows`, which spells the `sql` step that
  moves one subtype's rows.

  A **value-object field** renames by its field name too. The relational
  backends store it as one column per leaf, so the rename becomes one
  `renameColumn` per leaf (`home_road → residence_road`, …), Ecto's included; Dapper
  stores it as one json column, so it renames that column. A leaf the value
  object gained in the same generation is an add. The per-leaf spelling
  (`Person.homeRoad -> residenceRoad`) renames that one leaf column and still
  works, but the field form is the one to write.

  ```ddd
  valueObject Address { road: string  city: string }
  aggregate Person { name: string  residence: Address }   // was `home: Address`

  migration "res" { Person.home -> residence }
  ```
  ```sql
  ALTER TABLE "people"."persons" RENAME COLUMN "home_road" TO "residence_road";
  ALTER TABLE "people"."persons" RENAME COLUMN "home_city" TO "residence_city";
  ```
  ```elixir
  rename table(:persons, prefix: "people"), :home, to: :residence
  ```
- **Table / aggregate rename (M-T2.1).** A bare `OldName -> NewName` step in
  the same block renames a whole aggregate's table (the same step renames a
  workflow's or projection's table, and its qualified form moves tables to
  another context — see
  [Table steps](#table-steps--renames-and-cross-context-moves)); the diff emits a `renameTable` for the
  root table plus the full **owned-child cascade** — value-collection child
  tables and association join tables (each a `renameTable`), and the owner FK
  column on every child + contained-part table (each a `renameColumn`). The whole
  set is non-destructive; Postgres/Ecto keep FK constraints valid across a table
  rename, so no FK is re-emitted. Guarded on baseline existence, so it is a no-op
  once baked in. Derived FK-index names embed the renamed table/column, so the
  diff renames them **in place** via a `renameIndex` step (`ALTER INDEX … RENAME
  TO`; Ecto `execute/1`) — the same index (columns/uniqueness/predicate/access method
  match after mapping through the generation's column renames), just a new name,
  zero drop/create (M-T2.1 a). Renaming an aggregate that is the **target** of a
  *sibling* aggregate's reference collection (`Other.xs: Old id[]`) also renames
  that sibling join table's `targetFk` column (`old_id → new_id`), even when the
  sibling lives in another module (M-T2.1 b). A `persistedAs: eventLog` aggregate
  has no own table — its rename emits a ledgered `sqlExec` fix-up rewriting the
  stranded `stream_type` rows in `<ctx>_events` (M-T2.1 c), mirroring the TPH
  `kind` fix-up. The whole rename stays non-destructive across the system.

  ```ddd
  migration "rename-order" {
    Order -> PurchaseOrder
  }
  ```
  An entity part, and a list field with a table of its own (`Tax[]`, `X id[]`),
  are renamed on their aggregate: `Shopper.Note -> Memo`, `Basket.friends ->
  buddies`. Two fields that trade names in one block (`Shopper.first -> last
  Shopper.last -> first`) have their values exchanged.
  The old table name is read from the chain, so the old name needs no term.
  A [changed plural](language-reference/24-language-dictionary.md#renaming-and-changing-a-plural)
  is a table rename too, derived with no step.
  ```sql
  ALTER TABLE "orders" RENAME TO "purchase_orders";
  ALTER TABLE "order_charges" RENAME TO "purchase_order_charges";
  ALTER TABLE "order_tags" RENAME TO "purchase_order_tags";
  ALTER TABLE "lines" RENAME COLUMN "order_id" TO "purchase_order_id";
  ALTER TABLE "purchase_order_charges" RENAME COLUMN "order_id" TO "purchase_order_id";
  ALTER TABLE "purchase_order_tags" RENAME COLUMN "order_id" TO "purchase_order_id";
  ```
  ```elixir
  rename table(:orders), to: table(:purchase_orders)
  ```
  The `renameTable` steps lead the generation, so anything else the diff emits
  for the renamed table runs against its new name. An enum field's `CHECK` is
  named after the table, so it is dropped under its old name on the renamed
  relation and re-added under the new one:

  ```sql
  ALTER TABLE "people"."employees" RENAME TO "staffs";
  ALTER TABLE "people"."staffs" DROP CONSTRAINT IF EXISTS "employees_grade_enum";
  -- …
  ALTER TABLE "people"."staffs" ADD CONSTRAINT "staffs_grade_enum" CHECK (…) NOT VALID;
  ```
- **Rename detection (heuristic fallback).** With no explicit block, a table with
  *exactly one* `dropColumn` and *one* `addColumn` of **identical type *and*
  nullability** is an unambiguous rename → the pair collapses into a single non-destructive
  `renameColumn` (`ALTER TABLE … RENAME COLUMN a TO b`). Any other drop/add mix on
  one table — the two shapes the heuristic **cannot** collapse (a rename that also
  changes type, or two renames at once) — is *rename-shaped* but ambiguous. Rather
  than silently degrade to a data-losing drop+add, it **aborts** with the dedicated
  **`loom.migration-ambiguous-rename`** error, which names the drop/add columns and
  points at the explicit `migration "…" { Agg.old -> new }` block (the non-lossy
  remedy) — and says where it goes: at the **top level** of the `.ddd` file, a
  sibling of `system { … }`, never inside it (inside it is a parse error).
  As with every destructive step, `--allow-destructive` is the deliberate opt-in
  that accepts the drop+add (and its data loss).

  **The heuristic yields to the author.** It is a *guess*, and structurally it
  cannot be anything else: a rename (`binLocation` → `binCode`) and an unrelated
  drop+add (drop `binCode`, add `supplierRef`) produce a byte-identical diff —
  one `dropColumn`, one `addColumn`, same type, one table. Guessing wrong is not
  a failed migration but **silent misattribution**: every row's bin code becomes
  its supplier reference. So the collapse fires only where the author has given
  **no contrary signal**, and any contrary signal wins. Three signals count —
  the first says the two columns aren't even the same *shape*; the other two are
  the author positively asserting the added column is NEW (a renamed column
  arrives carrying its own data, so neither statement would mean anything about
  it):

  1. a **nullability change** between the two columns — a rename leaves a
     column's shape alone, so `binCode: string` becoming `note: string?` is a
     shape change on top of a name change, the same family as a rename that
     changes type. (It matters more than it looks: that shape needs neither a
     backfill nor a default to clear every other gate, so it was the last one
     that could collapse silently.)
  2. a **declared backfill** on the added column — `migration "…" { Agg.newField
     = <expr> }`. *A backfilled add is an explicit new column, never treated as
     a rename.*
  3. a **scalar-literal field default** on the added column — `supplierRef:
     string = "NO-SUPPLIER"` (§ Field defaults).

  No signal costs data when the author really did mean a rename: the uncollapsed
  `dropColumn` is destructive, so the run **aborts** and names the
  explicit-rename remedy rather than writing anything.

  **And when the collapse does fire, it says so** — `loom.migration-rename-inferred`,
  a warning naming the table and both columns (§ The inferred rename announces
  itself). The signals narrow the guess; the warning is what makes the guess
  it still has to make audible.

  **Expressing a genuine drop + unrelated add in one change** is therefore the
  ordinary destructive path — declare the new column's value and pass
  `--allow-destructive`:

  ```ddd
  migration "add-supplier-ref" { Part.supplierRef := "NO-SUPPLIER" }
  aggregate Part { sku: string  supplierRef: string }   // binCode deleted
  ```
  ```sql
  ALTER TABLE "ops"."parts" DROP COLUMN "bin_code";
  ALTER TABLE "ops"."parts" ADD COLUMN "supplier_ref" TEXT NOT NULL DEFAULT 'NO-SUPPLIER';
  ALTER TABLE "ops"."parts" ALTER COLUMN "supplier_ref" DROP DEFAULT;
  ```

  The flag is doing exactly what it says — the old column's data is dropped,
  deliberately — and the new column is populated from the declared backfill
  rather than from the dropped column's rows.
- **Drops.** A `dropColumn` or `dropTable` that survives rename-collapse is
  destructive → blocked unless `--allow-destructive`.
- **Column type changes.** An `alterColumnType` is destructive (`USING col::t`
  can fail or truncate at apply time) — with one carve-out since money's DDL
  became `NUMERIC(19,4)` (#2575): a provably-total **decimal widening** (bounded
  → unbounded, or fractional *and* integer digits both grow) can neither fail
  nor change a value, so it needs no flag. The reverse — including the one-time
  **pre-#2575 money catch-up**, where an unbounded column becomes
  `NUMERIC(19,4)` — rounds >4-dp rows and stays behind `--allow-destructive`
  as a deliberate, reviewed step. Note `(19,4) → (19,8)` is a *narrowing in
  disguise*: scale grows but integer digits shrink 15 → 11, so it is gated too.
  The refusal names the column and both types, and prints a query that lists the
  stored values that do not read as the new type, plus the `sql before` line
  that rewrites them.
- **Required-column adds.** A NOT-NULL `addColumn` with no default on a
  previously-existing table fails on any populated table → blocked unless a
  **backfill step** covers it (see § Data migrations — add-with-DEFAULT for a
  constant value, the safe sequence with a real `UPDATE` for an expression) or
  the field carries a **scalar-literal default** (below). `--allow-destructive`
  does not record it.
- **The first TPH subtype's `kind`.** A `sharedTable` base with no shared-table
  subtype owns a plain table with no `kind` column ([inheritance](inheritance.md#storage-strategies)).
  When the first subtype arrives, `kind TEXT NOT NULL` is added with no flag and
  no default: until then nothing could write that table, so it is empty, and a
  row written out of band fails the add instead of acquiring a subtype. Dropping
  the last subtype drops `kind` again, a destructive drop like any other.
- **Value collections add empty.** A NOT-NULL inline collection column —
  `tags: string[]`, `skills: Skill[]`, any primitive or enum array — needs no
  backfill, no default and no flag: its empty value is derivable from the type,
  and an empty collection is the only value every existing row can honestly
  hold. It rides the add-WITH-DEFAULT → DROP DEFAULT pair, the one add that does not
  keep its default (a declared field default, below, does): `migrations-builder.ts` decides the `'{}'` default once, the
  shared Postgres renderer writes it, and Ecto passes it through `fragment("'{}'")`:

  ```sql
  ALTER TABLE "ticketing"."tickets" ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT '{}';
  ALTER TABLE "ticketing"."tickets" ALTER COLUMN "tags" DROP DEFAULT;
  ```

  A `migration` block backfill of such a field is refused with
  `loom.backfill-target-invalid`, whose message says the step is unnecessary.
  Value-object, entity and `X id` collections live in child / join tables, so
  adding one adds a table, never a column.
- **Field defaults.** A declared default — `status: string = "pending"` —
  makes the add above non-destructive on its own, with no `migration` block to
  write, and the column **keeps that default in the database permanently**:

  ```sql
  ALTER TABLE "ord"."orders" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'pending';
  ```

  Postgres fills the existing rows from the DEFAULT as part of the ADD. A
  column has a database default exactly when the model declares a constant one,
  on a fresh `CREATE TABLE` too, so a database grown by migration and one built
  from scratch are the same database. The owner's ruling (#6489, 13 Dec): *"Keep
  it (Recommended)"* — only writers outside Loom (an old pod during a rolling
  deploy, raw SQL, an import script) rely on the default. Consequences:

  - an `INSERT` that omits the column takes the model's own default instead of
    failing, so pods still running the previous version keep inserting while a
    rolling deploy replaces them;
  - editing the default on a column that already exists emits an
    `alterColumnDefault` (`SET DEFAULT` / `DROP DEFAULT`);
  - a required add with no constant default (a `migration` block backfill, a
    reference, a unique value) is not covered by this: it goes in as optional
    first, or passes `--allow-destructive` for a stop-the-world deploy.

  Restricted to the **scalar-literal** subset a column default can hold:
  string / int / long / decimal / money / bool literals and enum values.
  `now()`, `currentUser.*`, sibling-field references and value-object leaves
  are excluded — a column default is evaluated with no row in scope, so
  Postgres forbids any reference to another column. Those belong in a
  `migration` block backfill, whose subset is wider for exactly that reason.
  A backfill step **wins** where both could apply: it is the author's explicit
  statement about this one migration, and it is the only one of the two that
  can express a per-row value.
- **Capability columns on a populated table.** A built-in capability added to
  an aggregate whose table already holds rows adds columns the source never
  spells. Each is handled by whether its value for the EXISTING rows is
  knowable:

  | Capability | NOT NULL column | Existing rows | On a populated table |
  |---|---|---|---|
  | `softDeletable` | `is_deleted` | `false`, unambiguously (no row was ever soft-deleted before the capability) | a real `DEFAULT FALSE` column, never blocking. No flag, no block |
  | `optimisticallyConcurrent` | `row_version` | `1` | a real `DEFAULT 1` column, never blocking |
  | `tenantOwned` | `tenant_id` | unknown: which tenant owns a pre-tenancy row is a business fact, and a wrong guess leaks it | **refused**, with a line naming the capability and why |
  | `timestamped` / `attributed` | `created_at`/`updated_at` / `created_by`/`updated_by` | unknown: the real times and author are lost | **refused**, same |

  The nullable one (`deleted_at`) needs nothing. A declared
  `migration "…" { Agg.field := <value> }` block still wins over the automatic
  `softDeletable` fill, and is the remedy for the two refused ones:

  ```text
  - ADD COLUMN l.accounts.tenant_id NOT NULL (no default) — contributed by `is tenantOwned`. Loom cannot infer which tenant owns a row written before tenancy, and a wrong guess hands it to another tenant, so there is no automatic backfill. Declare what the existing rows hold in a migration block (`migration "…" { <Agg>.<field> := <value> }`), or add the capability before the table holds data.
  ```

  The block names the aggregate only. Its parts, value lists and `X id[]` joins hold the
  tenant too, and each stored child row takes it from its owner's row:

  ```ddd
  migration "own" { Doc.tenant := org }        // Doc contains lines: Line[]
  ```

  ```sql
  UPDATE "work"."line" SET "tenant_id" = (SELECT "owner"."tenant_id" FROM "work"."docs" AS "owner"
    WHERE "owner"."id" = "work"."line"."doc_id") WHERE "tenant_id" IS NULL;
  ```

  The key of a child names the tenant and its owner's id, so it is added last, behind the
  owner's unique `(tenant_id, id)` index.

- **NULL → NOT NULL flips** (M-T2.3). Making an existing column required
  fails at apply time on any row holding NULL, so the flip is classified
  destructive too — unless a backfill step covers the column, in which case
  it becomes `UPDATE … WHERE … IS NULL` → `SET NOT NULL`, non-destructive.
  `--allow-destructive` does not record one without it.
- **Default changes.** An `alterColumnDefault` (G2.5) — a column's default
  literal added, removed, or edited with its type/nullability unchanged — is
  **never destructive**: it only changes what future `INSERT`s without an
  explicit value pick up (`SET DEFAULT <expr>` / `DROP DEFAULT`), so it needs
  no flag and touches no existing row.

```bash
ddd migrate add drop-legacy app.ddd                       # aborts on a destructive delta
ddd migrate add drop-legacy app.ddd --allow-destructive   # records it (drops)
```

### The inferred rename announces itself — `loom.migration-rename-inferred`

The three contrary signals above narrow the guess; they cannot eliminate it,
because nothing can. A rename and an unrelated drop+add of the same shape reach
`applyDestructivePolicy` as a byte-identical diff, so whichever way the
heuristic jumps, one of the two authors is not being served. Collapsing is the
right default — the author who *did* rename would otherwise lose the column —
but it leaves a residual: the author who did **not** rename gets the old
column's rows under the new column's name.

What made that residual dangerous was not the guess, it was the **silence**.
The collapse used to fire and the run to report `0 error(s), 0 warning(s)`, so
nothing ever told that author to look. It now emits
**`loom.migration-rename-inferred`** every time it fires, naming the table, both
column names, and the way to declare the intent either way:

```
loom.migration-rename-inferred warning: migration for module "Cat": inferred a RENAME of
  shop.products.title -> description (one dropped column, one added column, same type and
  nullability, no backfill and no default). If these are unrelated columns, the old column's
  data will land under the new name. Declare the intent either way:
    migration "rename-…" { <Aggregate>.<oldField> -> <newField> }   // yes, a rename
    migration "backfill-…" { <Aggregate>.<newField> := <value> }     // no — a new column, and this is what its existing rows get
```

It is a **warning**, deliberately, and it does not gate the exit code: the
inference is load-bearing, so an error would break every model that relies on
it, and the migration *is* written. Declaring the intent — either way — silences
it, because both declarations are contrary signals the collapse already yields
to:

- `migration "…" { Agg.old -> new }` — yes, a rename. The explicit intent feeds
  `diffSchema`, so no drop+add pair ever reaches the heuristic and there is
  nothing left to guess.
- `migration "…" { Agg.new := <value> }` — no, a new column. The declared
  backfill is contrary signal 2, so the pair stays drop+add and falls under
  `--allow-destructive` (§ Rename detection, *Expressing a genuine drop +
  unrelated add in one change*).

A scalar-literal field default on the added column (contrary signal 3) silences
it for the same reason as the backfill. A nullability difference (signal 1)
never reaches the warning either — it raises
`loom.migration-ambiguous-rename` instead, which is an error.

## Table steps — renames and cross-context moves

One step shape keeps a table's rows when the declaration that owns it is
renamed, or moved to another bounded context. The left side names the
declaration as it was, the right side as it is now:

```ddd
migration "evolve" {
  Order -> PurchaseOrder             // rename in place (an aggregate)
  Tracker -> Watcher                 // a workflow's correlation-state table
  OrderTotal -> OrderSum             // a materialized projection's read model
  Leases.LeaseLedger -> Ledgers.LeaseLedger   // move to another context
  A.Note -> B.Memo                   // move and rename at once
}
```

The qualified form qualifies **both** sides (`Ctx.Name -> Name` reads as a
column rename). The right side may be an aggregate, a workflow or a projection,
declared in any file of the project; it is resolved on the merged model, and a
bad one is a phase-⑦ error:

- **`loom.migration-step-unknown-context`** — the move names a context the model
  does not declare.
- **`loom.migration-step-target-missing`** — no aggregate, workflow or projection
  of that name (in that context).
- **`loom.migration-step-ambiguous`** — an unqualified name that more than one
  context declares; qualify the step.
- **`loom.migration-move-across-databases`** — a move between two contexts
  hosted by different deployables: each deployable migrates its own database,
  so the target's database never held the source's tables (see
  [Databases and who migrates them](#databases-and-who-migrates-them)).
- **`loom.migration-move-across-deployable-databases`** — a move between two
  contexts of one deployable whose state lives in two of its databases: a move
  is a schema change inside one database, so the target database has nothing
  to move. Move the rows in three steps instead: add the declaration to the
  target context as a new table, copy the rows across, and drop the old one in
  a later release.

What each target takes along:

- **Aggregate** — the root table and its owned children (contained parts and
  their value collections, value-collection child tables, association join
  tables; a TPH base also its concretes' part and join tables). A rename also
  renames the owner FK columns, the derived indexes, and a sibling join table's
  `targetFk`, as above.
- **Workflow** — its correlation-state table.
- **Projection** — its read-model table when it is materialized (a query-time
  projection has none). A fold projection that moves with its event-sourced
  aggregate is a declaration of its own, so it takes its own step.
- **Event-sourced aggregate or workflow** — no table of its own: its rows live in
  the per-context `<ctx>_events` log under `stream_type = "<Name>"`. A rename
  rewrites them (a ledgered `UPDATE`). A move takes the **whole log** along
  (`SET SCHEMA` + rename to `<newctx>_events`, then the `stream_type` rewrite)
  when no stream is left in the old log and the new context has none yet.
  Otherwise it **copies** the stream's rows (`INSERT … SELECT … ORDER BY seq`,
  then `DELETE`) — after the generation's DDL when the new log is created by it,
  ahead of it when the old log is dropped by it. The drop of an old log is still
  destructive-gated: it may hold streams the model no longer declares.

A move renders as `ALTER TABLE … SET SCHEMA` (creating the target schema first,
like a create-table) and then a rename in the new schema when the name changes
too. Postgres carries the table's indexes, constraints and owned sequences
along. The `renameTable` step records the old schema in `fromSchema`:

```ddd
migration "move-note" { A.Note -> B.Memo }
```
```sql
CREATE SCHEMA IF NOT EXISTS "b";
ALTER TABLE "a"."notes" SET SCHEMA "b";
ALTER TABLE "b"."notes" RENAME TO "memos";
CREATE SCHEMA IF NOT EXISTS "b";
ALTER TABLE "a"."note_charges" SET SCHEMA "b";
ALTER TABLE "b"."note_charges" RENAME TO "memo_charges";
CREATE SCHEMA IF NOT EXISTS "b";
ALTER TABLE "a"."lines" SET SCHEMA "b";
ALTER TABLE "b"."lines" RENAME COLUMN "note_id" TO "memo_id";
ALTER TABLE "b"."memo_charges" RENAME COLUMN "note_id" TO "memo_id";
ALTER INDEX "b"."lines_note_id_idx" RENAME TO "lines_memo_id_idx";
ALTER INDEX "b"."note_charges_note_id_idx" RENAME TO "memo_charges_memo_id_idx";
```
```elixir
execute "CREATE SCHEMA IF NOT EXISTS b"
execute("ALTER TABLE \"a\".\"notes\" SET SCHEMA \"b\"")
rename table(:notes, prefix: "b"), to: table(:memos, prefix: "b")
```

**A move between contexts is recorded in the target context's chain** — the
chain whose schema gains the tables. Its generation (an `Initial` when the
context is new) carries the `SET SCHEMA` steps; on Ecto, a first generation that
takes tables over writes them to a `<context>_take_over_tables` file ahead of
its per-table creates. The source context's chain records a generation too,
holding one comment per table it hands off, so its schema in the chain stops
listing them; it never drops them.

**A foreign key follows the table it points at.** A context can be split while
what stays behind still references the moved aggregate: Postgres keeps the
constraint on the table through `SET SCHEMA` and a rename, so no key is dropped
or re-added, no row is checked again, and the step needs no
`--allow-destructive`. A chain whose table holds such a key records one comment,
so its schema names the target where it now is:

```ddd
context A has handlers { aggregate Ord has crud { cust: B.Cust id } }   // was: cust: Cust id
context B has handlers { aggregate Cust has crud { name: string } }
```
```ddd
migration "split" { A.Cust -> B.Cust }
```
```sql
-- contexts/A
-- a.custs moves to context B (b.custs), whose migration moves it
-- a.ords.cust keeps its foreign key: a.custs is now b.custs
-- contexts/B
ALTER TABLE "a"."custs" SET SCHEMA "b";
```

<!-- gate: `test/system/migration-context-split.test.ts`, `test/e2e/migration-evolution.test.ts` -->

**A table that goes releases the keys into it.** When an aggregate is removed
in the same step as another context's reference to it, the aggregate's own
chain drops that foreign key first, whichever chain applies first; the drop
does nothing where the key is gone already. A whole context goes the same way.
When the table is [reshaped](#reshape-detection--the-loommigration-shape-change-gate-m-t24)
and the reference stays, the key is added again on the fresh table with the
stored rows unchecked, because the backup still holds the rows they name.

```sql
-- contexts/A: Cust is removed; Ord in B no longer references it
DO $$ … ALTER TABLE "b"."ords" DROP CONSTRAINT … $$;   -- the key of b.ords.cust
DROP TABLE "a"."custs";
```

<!-- gate: `test/system/migration-released-keys.test.ts`, `test/e2e/migration-evolution.test.ts` -->

A move can only find tables that a chain of the current model records, so keep the source context in the model until the
move is recorded.

Without the step, a rename or a move is a drop + create, and the destructive
gate refuses it. Its message names the table step as the remedy whenever a
table is dropped. The step is ledger-inert like a column rename: once the
baseline holds the new relation and not the old, it emits nothing.

## Data migrations (M-T2.3)

Structural DDL moves the *schema*; the `migration` block's **data steps** move
the *data* — through the same migration chain, versioned and history-tracked
like every DDL step. Two steps exist, both deliberately minimal:

**Backfill — `Agg.field := <expr>`** (keyword-free, like the `->` rename). The
expression is validated against a SQL-renderable subset (literals, enum
values, sibling *scalar* fields as column refs, arithmetic/comparison/boolean
operators, `?:`, `??`, `now()`, and `datetime ± days/hours/minutes(n)` — the
full table is below; codes
`loom.migration-expr-invalid`,
`loom.backfill-type-mismatch`, `loom.backfill-target-invalid`) and fires
whenever the diff adds that column or flips it NOT NULL:

```ddd
aggregate Order { placedAt: datetime  qty: int  status: string  rank: int }   // status, rank added this generation
migration "order-status" { Order.status := "pending"  Order.rank := qty + 1 }
```
```sql
ALTER TABLE "sales"."orders" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE "sales"."orders" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "sales"."orders" ADD COLUMN "rank" INTEGER NULL;
UPDATE "sales"."orders" SET "rank" = ("qty" + 1) WHERE "rank" IS NULL;
ALTER TABLE "sales"."orders" ALTER COLUMN "rank" SET NOT NULL;
```

The two shapes differ on purpose. A **constant** value — one that reads no
column: a literal, an enum value, `now()`, constant arithmetic — is the same for
every row, so the column is added carrying it as its DEFAULT and the default is
dropped again in the same migration (the same add-then-drop pair a capability's constant uses). On PG11+ that ADD
is catalog-only: existing rows read the stored default without being rewritten,
and the column is NOT NULL from the moment it exists. An **expression** that
reads a sibling column needs a real per-row `UPDATE`, so the column is added
nullable, filled, then set NOT NULL. See § Locks on a populated table for what
each costs on a live table. On a NULL → NOT NULL flip of a column that already
exists, every backfill is an `UPDATE`.

A duration is admitted in exactly one shape — a direct `days(n)` / `hours(n)` /
`minutes(n)` operand of `+`/`-` on a datetime — and renders as Postgres
interval arithmetic, which adds the same absolute span every backend's runtime
adds. A bare duration, `duration ± duration`, or a duration on a non-datetime
stays refused (there is no duration column to write it to):
<!-- gate: `test/fixtures/corpus/temporal.ddd` -->

```ddd
migration "sla-deadline" { Ticket.dueAt := createdAt + hours(24) }
```
```sql
UPDATE "ticketing"."tickets" SET "due_at" = ("created_at" + make_interval(hours => 24)) WHERE "due_at" IS NULL;
```

**A required column needs a non-NULL value.** The type check runs before
anything is recorded, and it knows that NULL propagates through every SQL
operator. A backfill into a required column that can return an optional
sibling's NULL is refused with `loom.backfill-type-mismatch`, because the
UPDATE would write the NULL and the `SET NOT NULL` after it would fail at boot.
Give it a fallback with `??`, which renders as a `CASE`. A presence-tested
ternary (`label == null ? "untitled" : label`) works the same way:

```ddd
aggregate Contract { label: string?  title: string }   // title added this generation
migration "titles" { Contract.title := label ?? "untitled" }
```
```sql
UPDATE "legal"."contracts" SET "title" = (CASE WHEN ("label" IS NULL) THEN 'untitled' ELSE "label" END) WHERE "title" IS NULL;
```

**Inherited fields are backfilled on the base.** Write the step on the
aggregate that declares the field, and it reaches every table that stores the
field. For a TPH base that is the one shared table. A TPC (`inheritanceUsing:
{ Asset: ownTable }`) base has no table, so the step fans out to every concrete's own
table, and each UPDATE reads that table's sibling columns. Moving `owner` up
from `Laptop` to the TPC base `Asset`:

```ddd
migration "owner-moves-up" { Asset.owner := "it" }
```
```sql
ALTER TABLE "hr"."phones" ADD COLUMN "owner" TEXT NOT NULL DEFAULT 'it';
ALTER TABLE "hr"."phones" ALTER COLUMN "owner" DROP DEFAULT;
```

`laptops` already has the column, so it gets nothing. The concrete spelling
(`Phone.owner = …`) is refused with `loom.backfill-unknown-field`, and the
message names the base to write it on.

**The backfill subset is a permanent limit.** A backfill is a
`backfillColumn` step of the shared chain — one SQL `UPDATE`, which Ecto runs
through `execute/1` — so its expression is limited to what
`src/generator/sql-pg-expr.ts` renders to Postgres. These are admitted:

| Shape | Renders as |
|---|---|
| literals: string, int/long/decimal/money, bool, `null`, `now()` | the SQL constant (`now()` stays a call) |
| a UUID string literal into a `guid` (or `X id`) column | the quoted constant, read as `uuid` |
| enum value | its stored text |
| a sibling scalar field (primitive / enum / `X id`) | the quoted column |
| `( … )`, unary `-` / `!` | the same, `!` as `NOT` |
| `+ - * / %`, comparisons, `and` / `or` | SQL operators. String `+` is `\|\|`, `int / int` is cast to `numeric`, and `== null` / `!= null` is `IS [NOT] NULL` |
| `c ? a : b`, `a ?? b` | `CASE WHEN … THEN … ELSE … END` |
| `datetime ± days/hours/minutes(n)` | `make_interval(…)` arithmetic |

Everything else is refused with `loom.migration-expr-invalid`, which names
the offending kind. That covers calls and intrinsics, member access
(value-object leaves included), a constructor anywhere but in the backfill of a
value object, list and object literals,
`match`, conversions, `id`, `this`, and a bare duration. The workaround is a raw
`sql` step. Widening is not on a roadmap: a new shape is added only when a real
model needs it, and it comes with a migration-evolution e2e for that shape.

Naturally **ledger-inert** like renames: once the column is baked into the
baseline snapshot the step matches nothing. That inertness is the *only*
silent outcome a backfill has: if the column is **not** in the baseline — so
this migration is adding it — and nothing consumed the step, the derivation
aborts with **`loom.migration-backfill-discarded`** rather than writing a
migration in which the author's declared value never runs. (That is a compiler
invariant, not a model error: it is what the rename heuristic used to produce
when it swallowed the `addColumn` the backfill was waiting for.)

**A value object is backfilled part by part.** It is stored in a column per part,
so its step is a construction, and each column takes the part stored there. A part
left out takes its declared default, and an optional one stays NULL:

```ddd
valueObject Address { street: string  city: string = "Vilnius"  note: string? }
aggregate Warehouse { code: string  address: Address }   // address added this generation
migration "addresses" { Warehouse.address := Address { street: code } }
```
```sql
ALTER TABLE "stock"."warehouses" ADD COLUMN "address_street" TEXT NULL;
ALTER TABLE "stock"."warehouses" ADD COLUMN "address_city" TEXT NOT NULL DEFAULT 'Vilnius';
ALTER TABLE "stock"."warehouses" ALTER COLUMN "address_city" DROP DEFAULT;
ALTER TABLE "stock"."warehouses" ADD COLUMN "address_note" TEXT NULL;
UPDATE "stock"."warehouses" SET "address_street" = "code" WHERE "address_street" IS NULL;
```

The same step covers a required part added to a value object that is stored
already: the other columns are in the baseline, so only the new one is filled. A
required part with a constant default needs no step, also in a list of value
objects. An optional value object needs none either: it is absent in every row. A
frozen backend's context refuses the step (`loom.backfill-target-invalid`).

**Raw SQL — `sql "…"`** — the escape hatch for one-shot DML the backfill
subset can't express. Emitted **exactly once**: the snapshot records each
step's `"<block>#<index>"` key in `appliedDataMigrations` (raw SQL has no
structural condition to be naturally inert against). Runs *after* the
generation's structural steps, in declaration order, in the generation's
transactional unit — so it runs before an expression backfill, which fills its
column in the non-transactional unit after that commits (§ Locks on a
populated table). On Ecto both data steps render through `execute/1`;
everywhere else they ride the generation's migration files with the DDL
(`renderBackfillSql` is shared, so the DML is bit-identical).

```ddd
migration "clear-legacy-notes" { sql "UPDATE sales.orders SET note = '' WHERE note IS NULL" }
```

**`sql before "…"`** — the opt-in modifier that emits the step *ahead* of the
generation's structural steps instead. It exists for the fix-up the new DDL
would otherwise reject — the canonical case is a dedupe that must run before
a new `unique (…)` index is created over a populated table. Same exactly-once
ledger, same declaration order among the `before` steps, same file (Ecto:
`execute/1` first in `change/0`). On a module's **Initial** generation there is
nothing to precede — none of its tables exist yet — so `buildMigrations`
keeps `before` in the trailing position there. `before` is a placement word, not a
reserved keyword — it stays usable as a field, workflow or `let` name — and any
other placement is rejected (`loom.migration-sql-placement`).

```ddd
aggregate Account { number: string  unique (number) }   // unique added this generation
migration "dedupe-account-numbers" {
  sql before "UPDATE banking.accounts SET number = number || '-' || left(id::text, 4) WHERE id IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY number ORDER BY opened_at) rn FROM banking.accounts) x WHERE rn > 1)"
}
```
```sql
UPDATE banking.accounts SET number = number || '-' || left(id::text, 4) WHERE id IN (…);
--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_number_uq" ON "banking"."accounts" ("number");
```

Raw SQL is verbatim — **schema-qualify every relation** (`sales.orders`, not
`orders`): the generated DDL is schema-qualified, and the migration runners'
`search_path` does not include context schemas, so an unqualified name fails
at apply time (Flyway/Drizzle/psql alike).

**Moving data between tables is a raw `sql` step.** A backfill fills one column
from its *own* row, so a reshape that moves rows elsewhere — splitting a
contained collection into a new aggregate, say, or turning internal comments
into `InternalNote` rows — has no keyword form. Declare the new table, then
copy into it with `INSERT … SELECT` in the same generation (the raw step runs
after the generation's DDL, so the target exists), and drop the old column or
table in a later, destructive-gated generation:

```ddd
migration "split-internal-notes" {
  sql "INSERT INTO support.internal_notes (id, ticket_id, body) SELECT gen_random_uuid(), ticket_id, body FROM support.comments WHERE internal"
}
```

This is the intended pressure valve, not a gap awaiting syntax
(D-MIG-DSL-STEPS): a cross-table move is one-shot DML whose shape is specific
to the model, and the raw step is already a ledgered `sqlExec` step of the
shared chain, run once and in order.

A raw step is pinned to the context chain its block's *other* steps name; a
block with only `sql` steps targets the system's single context chain, and an
ambiguous scope (a block spanning contexts, or no affinity in a system with
several contexts) aborts with `MigrationSqlScopeError` — split the block per
context. A deployable chain never takes a raw step.

**No transform clause — expand→migrate→contract.** A type change with a value
mapping needs no dedicated syntax, because backfills may reference sibling
columns: generation 1 adds the new column and fills it from the old
(`Order.totalCents = total * 100`); generation 2 drops the old column
(destructive-gated, deliberate). An in-place `alterColumnType` keeps the
blind `USING col::type` cast — Postgres fails loudly on impossible casts.
A scalar that becomes a list of the same type (`note: string` →
`note: string[]`) is not cast but wrapped: each stored value becomes a
one-element list, NULL stays NULL, and no flag is needed.

**TPH concrete renames.** Renaming a TPH concrete changes no DDL, but its
rows keep the old `kind` discriminator — the rename cascade emits a ledgered
one-shot fix-up:

```ddd
migration "vendor-to-sponsor" { Vendor -> Sponsor }   // Vendor is TPH under Party
```
```sql
UPDATE "parties" SET "kind" = 'Sponsor' WHERE "kind" = 'Vendor';
```

### A spent block says so — `loom.migration-block-applied`

A `migration` block is never re-run — renames and backfills are inert once the
baseline reflects them, and `sql` steps are ledgered — so it may stay in the
source forever. Once **every** step is already recorded in the baseline
snapshot of every module it touches, `generate system` prints a
**suggestion** (it never gates the exit code and is not counted as a warning):

```
loom.migration-block-applied suggestion: migration "sla-deadline" is fully applied: every step is
  already recorded in the schema snapshot (its renames and backfills are reflected in the schema,
  its sql steps are in the applied ledger), so it has no further effect. You may remove it from
  the source; the migration files already emitted keep its SQL.
```

What counts as recorded is read off the snapshot, never guessed: a column
rename's new column exists and its old one does not; a table rename's new
relation exists and its old one does not; a backfill's column exists and this
generation emits no `UPDATE` for it; a `sql` step's key is in
`appliedDataMigrations`. It stays silent on a first run, in the generation that
runs the block, and while any one step still has work to do. Removing the block
is safe because the emitted migration files are immutable and already carry its
SQL — a database that has not applied them yet still gets it.

### A unique index on a populated table — `loom.migration-unique-on-existing-table`

A diff cannot see the data. Adding `unique (…)` to an aggregate whose table
already exists in the baseline emits a `CREATE UNIQUE INDEX CONCURRENTLY` (§
Locks on a populated table) that fails at boot if any stored rows collide — the
generation's non-transactional unit fails and stays unrecorded, the service does
not come up, and every later generation queues behind it. So `generate system`
warns, at derivation time, beside the other phase-⑨ advisories:

```text
loom.migration-unique-on-existing-table warning: migration for module "Retail": adds unique index accounts_number_uq on existing table banking.accounts (number). Rows already stored may violate it — … List the duplicates:
    SELECT "number", count(*) FROM "banking"."accounts" GROUP BY "number" HAVING count(*) > 1;
If there are any, dedupe them AHEAD of the index in this same generation (declaring one silences this warning):
    migration "dedupe-…" { sql before "UPDATE banking.accounts SET number = … WHERE …" }
1 warning(s) in derived migrations.
```

Declaring any `sql before` step for the module in the same generation is read
as "handled" and silences it; a plain (trailing) `sql` step does not — it runs
after the index. Not raised for a table created this generation (empty), a
module's first generation, or a rebuild of a unique index the baseline already
had over the same columns (the drop + add a column rename causes, or a full
unique narrowed to a partial one). A NEW partial unique (`softDeletable`'s
`WHERE is_deleted = false`) still warns — it is a uniqueness claim over the
live rows. A warning never changes the exit code.

### An enum that loses a member — `loom.migration-enum-narrowed`

Deleting (or renaming) a member of an `enum` that a persisted field uses
narrows the column's [value-set `CHECK`](#how-ir-maps-to-tables). The re-added
constraint is `NOT VALID`, so the migration itself would apply — but the rows
already holding the removed value stay, and the app cannot live with them:
python, java, .NET and elixir map the stored string onto the enum when they load
a row, so one such row fails the whole list route that reads it; node serves it
off-contract; and any `UPDATE` of the row is refused by the new check.

So a narrowing on a table the baseline already has is **breaking-for-data**:
`ddd diff` reports it as such, and `ddd migrate add` refuses it until something
says what the stored values become. Three things do:

- a declared [enum value rename](#enum-value-renames--enumold---new) of each
  removed value (`Status.Draft -> Pending`) — the usual fix;
- any `sql` step for the module in the same generation — `sql before` or a
  trailing one: the remapped row satisfies the new check either way;
- `--allow-destructive`, the author asserting no row can hold a removed value.

```ddd
enum EmploymentType { permanent }          // was { permanent, contractor }
aggregate Employee is optimisticallyConcurrent { kind: EmploymentType }
```

```text
main.ddd: migration for module "Hr": enum check employees_kind_enum on existing table employees no longer admits 'contractor' in column kind. Rows already stored may still hold a removed value: … Declare what the stored values become — a value rename updates every column that stores the enum:
    migration "rename-…" { EmploymentType.contractor -> <one of permanent> }
or remap them yourself with a `sql` step in the same generation, or — when no row can hold a removed value — record it with --allow-destructive.
```

Not raised for a widening (members only added), a module's first generation,
or a table created this generation. The check is matched by name, so a
narrowing that lands in the same generation as a rename of its table or column
is not compared. Turning a plain `string` column into an enum adds a check with
no baseline value set to compare against, so it is not refused either. A
column no value-set `CHECK` constrains — an enum **array** and the projection /
workflow-state columns — is compared on the member list the snapshot records for
it (`enumMembers`), and refused the same way. Such a column needs no DDL when its
enum gains or loses a member, so the generation records a comment step instead,
and the chain's baseline moves with the model. A baseline recorded before member
lists were kept has nothing to compare against, so its first generation is not
checked on those columns.

### Data stored as JSON changes like a column — `loom.migration-stored-json`

A `shape: document` aggregate is one JSONB value, and `shape: embedded` folds its
parts and value objects into JSONB columns. A chain's snapshot records the shape
of each such column (`storedJson`), and a change inside one is treated as the
same change to a relational column is:

| Change | What `migrate add` does |
|---|---|
| a new optional field | records it |
| a new field with a constant default, or a new list | records it, and fills the stored rows |
| `migration "…" { Receipt.store -> shop }` on a document's own field | records it, and moves the key in the stored rows |
| a new required field, a removed or renamed field, an optional one made required, a retype, an enum value removed | refuses, and prints the statement to complete |

```ddd
aggregate Receipt { store: string  till: int = 1  contains lines: Line[] … }   // shape: document
```
```sql
UPDATE shop.receipts SET data = jsonb_build_object('till', '1'::jsonb) || data WHERE data IS NOT NULL;
```

A `sql` step that names the table is the author's answer: the printed statement,
completed. A chain whose head predates the recorded shapes has them added by its
next entry, and `generate system` does not wait for that.

### A shared table's subtypes — `loom.migration-shared-table-rows`

Under `inheritanceUsing: { Base: sharedTable }` every concrete's own column is
nullable, and its rows are told apart by `kind`, so the table alone does not show
two changes the snapshot therefore records per concrete:

- a field a concrete newly requires is null in the rows it has: declare
  `migration "…" { Card.issuer := "bank" }`, or give the field a default;
- a concrete that is gone leaves rows no reader selects: declare the rename
  (`Giro -> Transfer`), or delete its rows in a `sql` step.

### A rename one migration cannot make — `loom.migration-rename-unmade`

The steps of one block happen at once, for a field, a `contains` clause and an
entity part alike, and blocks run in the order they are declared. So a chain
moves every value one step:

```ddd
migration "m" { Order.a -> b  Order.b -> c }
```
```sql
ALTER TABLE "orders"."orders" RENAME COLUMN "b" TO "c";
ALTER TABLE "orders"."orders" RENAME COLUMN "a" TO "b";
```

A declared step that cannot be carried out is refused, also under
`--allow-destructive`: one whose new name still holds other values, and steps
that trade names in a circle. Free a name first. Rename it to one nothing uses
and record that alone, then add and record the other steps:

```ddd
migration "m1" { Job.quote -> tmp }                          // recorded first
migration "m2" { Job.spare -> quote  Job.tmp -> spare }      // then this
```

Two plain columns of one type are the exception: one block that trades them
changes their values places.

### A `contains` clause that changes — `loom.migration-contained-rows`

A part has one table however often it is contained: a key column per entity that
contains it and, where one entity contains it twice, `contained_as` with the
clause's name. The snapshot records the clauses, so the diff can say what the
stored parts become:

| Change | What the migration does |
|---|---|
| a second clause of the same part (`contains spare: Quote?` beside `quote`) | adds `contained_as`, filled with the clause there was |
| a declared rename (`migration "…" { Job.spare -> reserve }`) | the clause's rows take the new name |
| another entity contains the part too | adds its key column; the first one becomes optional |
| a clause, or an owner, is gone | refused; `--allow-destructive` deletes its parts |
| a list becomes a single part (`contains quote: Quote[]` → `Quote?`) | builds the unique index that allows one, and deletes nothing: an owner with two stored parts fails it, and the generation is not applied. `loom.migration-unique-on-existing-table` announces it, with a `sql before` step that keeps one part of each owner |

A clause renamed without the declaration looks like one that is gone, and is
refused for the same reason. A step names a clause of the aggregate; a clause
of a part has no rename.

### A stored event changes only compatibly — `loom.migration-stored-event`

The events an event-sourced aggregate or an `eventSourced` workflow folds are
its history: no migration rewrites them, so the current model reads every
payload ever appended. A context's chain records the shape of each stored event
(`storedEvents` in the entry's `schema`), and a change under which a logged
payload no longer reads is **breaking-for-data**. `ddd diff` reports it, and
`ddd migrate add` refuses it.

Compatible:

- a new field that is optional, or that has a constant default;
- a new enum value, or a value object renamed with its fields unchanged.

Refused: a field removed, renamed or retyped; an optional field made required;
an enum value removed; a field added inside a stored value object that is not
optional; the default of an added field changed or removed; and an event that
is no longer declared and applied. The fix is a new event name, with the old
event still declared, with its `apply`, while the log holds it.

The log's rows also name their stream, the event-sourced aggregate or workflow
(`stream_type`), and the entry records those names (`eventStreams`). An
aggregate that is renamed without a table step leaves its history unread, so
that is refused too: write the step `Account -> Wallet` in a migration block,
which renames the rows.

```ddd
// release 1
event Deposited { account: Account id, amount: int }
// release 2 — compatible: a logged deposit reads `channel` as "legacy"
event Deposited { account: Account id, amount: int, note: string?, channel: string = "legacy" }
```

The node fold reads an absent field as its default:

```ts
return { type: "Deposited", account: Ids.AccountId(d.account), amount: d.amount,
  note: (d.note == null ? null : d.note),
  channel: d.channel === undefined ? "legacy" : d.channel } as Events.Deposited;
```

The default is what a stored payload lacking the field reads, and nothing else:
an `emit` still gives every field. It is a literal, an enum value or `[]`
(`loom.event-default-not-constant`), and only an event a log holds takes one
(`loom.event-default-unstored`). A compatible shape change has no DDL; `ddd
migrate add` still records it, as an entry with no step, so that later changes
are checked against it.

`--allow-destructive` records an incompatible change, the author asserting that
no log holds the old shape. A published event that no log holds is under no such
rule.

### A new folded projection states its initial fill — `loom.migration-projection-fill`

A folded projection sees the events raised from the deployment that adds it on.
Added to a context whose chain is already recorded, it would start empty beside
rows that exist, so `ddd migrate add` refuses it until a migration block says
what it starts with:

```ddd
migration "add-board" {
  OrderBoard := from Order as o where o.total > 0 select order = o.id, total = o.total
}
// or, on purpose:
migration "add-board" { OrderBoard empty }
```

The fill is one row per source row, copied once, in the migration that creates
the projection's table:

```sql
INSERT INTO "sales"."order_boards" ("order_id", "total")
  SELECT "id", "total" FROM "sales"."orders" WHERE ("total" > 0)
```

The source is one aggregate that keeps a table of its own fields (not an event
log, not an inheritance hierarchy), in the projection's database. `select` names
every field of the projection, and an optional one that starts empty is written
`field = null`; values are the source's scalar fields, literals, arithmetic,
comparisons and `? :`. A tenant-scoped fold takes
each row's tenant from its source row, which must therefore be tenant-owned.
The fields its shared events fill are left out of `select`: they are stored once
for every tenant, start with their start value, and `ddd migrate add` says so
(`loom.migration-projection-column-start`). A
key two source rows share fails the migration. A `mask unless` field is copied
only into a column with the same mask; a clear column that would take it, or the
result of a `where` over it, is refused (`loom.mask-flow`) unless the read is
written `exposed(…)`. The same holds for a field's backfill. A step that cannot
be honoured is `loom.projection-fill-invalid`. `--allow-destructive` does not
answer the refusal; `empty` does. A chain's first generation needs no fill.

### A new field on a folded projection

The rows already there fold no old event again, so `ddd migrate add` fills the
new column in the same migration:

```ddd
migration "add-board" {
  OrderBoard := from Order as o select order = o.id, total = o.total, doubled = o.total * 2
}
```

```sql
ALTER TABLE "sales"."order_board" ADD COLUMN "doubled" INTEGER NULL;
UPDATE "sales"."order_board" SET "doubled" = (SELECT ("total" * 2) FROM "sales"."order" AS "__src"
  WHERE ("id") = "sales"."order_board"."order_id" LIMIT 1) WHERE EXISTS (…);
UPDATE "sales"."order_board" SET "doubled" = 0 WHERE "doubled" IS NULL;
```

A field the projection's fill step selects is computed from the stored row under
the key. Every other row, and every field with no fill, gets what a new row
starts with (the field's default, else its type's zero), and the command says so
(`loom.migration-projection-column-start`): a counter that starts at 0 for old
rows is not the true count. An optional field with no default stays `NULL`. A
required field whose default has no SQL form is refused.

### Enum value renames — `Enum.Old -> New`

A stored enum value is the value's **name** (`status = 'Draft'`), so renaming a
value in the model is a data change. Declare it in a `migration` block, in the
same keyword-free form as a column rename — the left side names the enum
instead of an aggregate:

```ddd
enum Status { Pending, Placed }          // was { Draft, Placed }
aggregate Order {
  status: Status
  tags: Status[]
  spot: Spot?                            // valueObject Spot { status: Status? }
  contains lines: Line[]                 // entity Line { status: Status }
}
migration "rename-draft" { Status.Draft -> Pending }
```

Where several contexts declare the enum, the step names one of them, and only its
columns are updated: `Sales.Status.Draft -> Pending`. The bare name is refused
there (`loom.ambiguous-name`), as it is for the aggregate of a column rename or a
backfill (`Sales.Order.qty -> quantity`, `Sales.Order.total := 0`).

`ddd migrate add` records one `UPDATE` per column that stores the enum, after
the generation's structural steps (the old `CHECK` does not admit `Pending`;
the re-added one does):

```sql
ALTER TABLE "sales"."orders" DROP CONSTRAINT IF EXISTS "orders_status_enum";
ALTER TABLE "sales"."orders" ADD CONSTRAINT "orders_status_enum" CHECK ("status" IN ('Pending', 'Placed')) NOT VALID;
UPDATE "sales"."lines" SET "status" = 'Pending' WHERE "status" = 'Draft';
UPDATE "sales"."orders" SET "status" = 'Pending' WHERE "status" = 'Draft';
UPDATE "sales"."orders" SET "tags" = array_replace("tags", 'Draft', 'Pending') WHERE 'Draft' = ANY("tags");
UPDATE "sales"."orders" SET "spot_status" = 'Pending' WHERE "spot_status" = 'Draft';
```

The statements are `sqlExec` steps of the shared chain, so they are applied
unchanged by the node `.sql` migrations (Drizzle and MikroORM), EF and Dapper,
Alembic, Flyway, and Ecto's `execute/1` (one statement per call, which is why
each column gets its own).

**What is updated.** Every column the schema creates for the enum, decided by
the same column mapper that creates it: aggregate roots (TPH shared and TPC
tables included), part tables, flattened value-object leaves, value-collection
child tables, enum arrays (`TEXT[]`, element replaced in place), and the
projection and workflow-state tables.

**What is not, and why.**

- The audit and provenance logs: append-only history of what was written at
  the time. Rewriting it would falsify the record.
- JSON storage — a `shape: document` aggregate's `data`, an embedded
  containment or value-object list — and the payloads of an
  event-sourced stream's log. Their layout is each backend's serialisation, and
  an event log is the immutable history its state, folded from (it is read by
  stream, never queried by value). A rename whose enum reaches one is announced
  as `loom.migration-enum-value-unmigrated`, naming each place, so the author
  remaps it with a `sql` step or upcasts the value where the event is read.

**Rules.**

- It runs exactly once: the step's ledger key `"<block>#<index>"` lands in the
  snapshot's `appliedDataMigrations`, like a `sql` step. On a module's Initial
  generation no row exists, so the key is recorded with no `UPDATE`.
- A not-yet-applied rename covers its old value's removal from the `CHECK`, so
  the [narrowing refusal](#an-enum-that-loses-a-member--loommigration-enum-narrowed)
  does not fire for it. A removed value no rename names still does.
- The new value must be a value the enum declares
  (`loom.migration-enum-value-unknown`); the old one need not be — a ledger
  block outlives the rename. A value may be renamed from once
  (`loom.rename-duplicate-source`), never onto itself (`loom.rename-to-self`);
  two old values may merge into one new value. The `=` backfill form is for
  aggregate fields only (`loom.migration-enum-value-form`).
- The value's translated label is carried too: `ddd i18n sync` re-keys
  `<Ctx>.<Enum>.value.<Old>` to `<Ctx>.<Enum>.value.<New>`, exactly as a field
  rename re-keys its label. There is no rename syntax for labels themselves.

### A unique index follows a `softDeletable` flip (partial ↔ full)

Under `softDeletable` the `unique (…)` index is **partial** (`WHERE is_deleted =
false`), so a live row may reuse a soft-deleted row's key. The index name
(`<table>_<cols>_uq`) depends only on the table and the columns, so flipping the
capability keeps the name and changes only the predicate. The index diff
compares the whole index (columns after renames, uniqueness, predicate,
access method), not only the name: a same-named index whose shape changed is
**rebuilt**, as a `DROP INDEX` + `CREATE … INDEX`, because Postgres cannot alter
an index predicate. The drop rides the leading index-drop bucket and the create
the trailing index-add bucket, so a predicate that names `is_deleted` is created
after that column's `ADD COLUMN`, and dropped before its `DROP COLUMN`. Ecto
renders it as `drop index(…)` + `create index(…, where: …)`; the SQL adapters
render the shared Postgres SQL.

```ddd
// generation 1: aggregate Account has crud { number: string  unique (number) }
aggregate Account is softDeletable, optimisticallyConcurrent has crud { number: string  owner: string  unique (number) }
```
```sql
DROP INDEX "ledger"."accounts_number_uq";
--> statement-breakpoint
ALTER TABLE "ledger"."accounts" ADD COLUMN "is_deleted" BOOLEAN NOT NULL DEFAULT FALSE;
--> statement-breakpoint
ALTER TABLE "ledger"."accounts" ADD COLUMN "deleted_at" TIMESTAMP WITH TIME ZONE NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_number_uq" ON "ledger"."accounts" ("number") WHERE is_deleted = false;
```

- **Full → partial (adding `softDeletable`)** relaxes the constraint: every row
  the full index admitted, the partial one admits too. The flip is not
  destructive and raises no warning. The NOT NULL `is_deleted` column fills
  itself (§ Capability columns on a populated table).
- **Partial → full (dropping `softDeletable`)** tightens the constraint. The
  formerly soft-deleted rows now count, so a live row that reused a deleted
  row's key makes the `CREATE UNIQUE INDEX` fail at boot. This raises
  `loom.migration-unique-on-existing-table`. Dedupe the rows with a
  `sql before` step, as described in the previous section. Dropping
  `is_deleted` itself is a `dropColumn`, so it needs `--allow-destructive`.

Before this, the diff paired indexes by name only. The flip emitted no index
step, and the database kept whichever index the first generation created.

The migration-evolution tier runs both directions against a populated database
on every SQL backend (`runUniqueIndexEvolutionGate`, `npm run
test:migration-evolution{,-python,-java,-dotnet,-elixir}`):
- full → partial: the migration applies with no backfill block and no flag
  (the pre-existing row still reads 200, `is_deleted = false`, and the column
  has no default left), a soft-deleted row's key is reused (201), and a live
  duplicate gets 409;
- partial → full: a `sql before` dedupe runs, the index is rebuilt full, and a
  duplicate gets 409.

### Amending a generation that never applied

A recorded generation is frozen: it is a file in `migrations/`, and the next
`migrate add` diffs against the schema it leaves. If that generation then FAILS
at boot (the unique-index case above), recording the fix as a new generation
puts it BEHIND the one that fails, so it never runs. A failed generation was
never recorded by the migrator — each backend applies a generation inside a
transaction on Postgres (Drizzle, EF `Database.Migrate()`, Flyway, Ecto, the
python runner's `_migrations`), so a failure leaves no history row — and
it is therefore safe to **replace it**, as long as no database has applied it:

1. `ddd migrate remove app.ddd` — once per entry the failed generation
   recorded (one per chain it changed); each run deletes the newest.
2. Amend the `.ddd` (e.g. add the `sql before` dedupe).
3. `ddd migrate add <name>` again, then `ddd generate system`.

If any database DID apply the generation, do not replace it — record a new one
instead. The other way out — running the fix by hand
(`docker compose exec db psql -U postgres -d <db> -c "UPDATE …"`) and
restarting the service so the frozen generation re-runs — works, but leaves the
fix outside the model.

**A failed concurrent index is the exception.** An index added to an existing
table is built in the generation's second, non-transactional unit (§ Locks on a
populated table), so when *that* is what fails — the unique-index case on an
existing table — the generation's transactional half has already committed and
is recorded. Do not `migrate remove` it. Dedupe by hand and restart: the
concurrent unit is unrecorded, so it runs again, and its leading
`DROP INDEX CONCURRENTLY IF EXISTS` clears the INVALID index the failed build
left behind before rebuilding it.

**Down migrations are no-op by decision** (D-MIG-NO-DOWN): operators roll
forward; recovery is backup + roll-forward. And data steps live in the DSL,
not in per-backend stub files (D-MIG-DSL-STEPS) — one source, five backends.

## Locks on a populated table

Every runner applies each migration file inside a transaction (Drizzle, the
Python runner and Dapper hold a whole generation in one), so a lock a statement
takes is held until its transaction commits. Two statement shapes
used to make that a full-table outage on a live system: at 1M rows, an UPDATE
backfill plus two plain `CREATE INDEX` statements held the table for ~25 s, and
every concurrent read and write of it waited. Both are now rendered so they hold
no long lock:

| Step | Rendered as | Lock held while it runs |
|---|---|---|
| Column add backfilled with a **constant** (also an empty collection, `softDeletable`'s `false`; a field default is added the same way and keeps its `DEFAULT`) | `ADD COLUMN … DEFAULT <c> NOT NULL` + `ALTER COLUMN … DROP DEFAULT` | ACCESS EXCLUSIVE for milliseconds: on PG11+ a non-volatile default is stored in the catalog, and no row is rewritten |
| Column add (or a NOT NULL flip) backfilled with an **expression** | `ADD COLUMN … NULL` in the transactional unit; then, in the non-transactional unit, `UPDATE … WHERE … IS NULL` → `ADD CONSTRAINT … CHECK (… IS NOT NULL) NOT VALID` → the same UPDATE again → `VALIDATE CONSTRAINT` → `SET NOT NULL` → `DROP CONSTRAINT` | ACCESS EXCLUSIVE only for the catalog changes. The UPDATE holds row locks on the rows it rewrites until it commits, so reads go on and writes to other rows go on, while writes to those rows wait for it; it is one statement, not batched. `VALIDATE` scans under SHARE UPDATE EXCLUSIVE, and `SET NOT NULL` skips its scan because the validated CHECK proves it |
| Index added to a table that **already exists** (`resource … index:`, `unique (…)`, an FK's covering index) | `DROP INDEX CONCURRENTLY IF EXISTS` + `CREATE [UNIQUE] INDEX CONCURRENTLY`, in a unit of its own | none that blocks reads or writes. The build waits for transactions already open on the table |
| Index on a table **created** in the same generation | inline plain `CREATE INDEX` | none worth avoiding: the table is empty |

```ddd
aggregate Order { ref: string  status: OrderStatus  priority: int }   // priority + the index added this generation
resource storeState { for: Store, kind: state, use: primary, index: [Order.status] }
migration "priority" { Order.priority := 1 }
```
```sql
-- <version>_<module>_priority.sql: applied in one transaction
ALTER TABLE "store"."orders" ADD COLUMN "priority" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "store"."orders" ALTER COLUMN "priority" DROP DEFAULT;
-- <version>_<module>_priority_concurrent.sql: applied outside any transaction
DROP INDEX CONCURRENTLY IF EXISTS "store"."orders_status_idx";
CREATE INDEX CONCURRENTLY "orders_status_idx" ON "store"."orders" ("status");
```

**The non-transactional unit.** Postgres refuses `CONCURRENTLY` inside a
transaction block, and a multi-statement query counts as one; and a backfill
run inside the transaction that added its column would hold that column's
ACCESS EXCLUSIVE lock for the whole UPDATE. So the steps that must run outside
a transaction (`addIndex` with `concurrently`, and an expression backfill —
both chosen once by `src/ir/util/migration-steps.ts`) leave the generation's
file and become a second migration of the same generation. Every statement in
it is safe to re-run, so a unit that failed part-way is retried as a whole. It is ordered right after the first,
holds one statement per command, and goes into the runner's ledger on its own:

| Backend | Second unit | How the runner applies it |
|---|---|---|
| Hono / Drizzle | `migrations/<chain>/<tag>_concurrent.sql`, first line `-- migrate:no-transaction`, its own journal entry | the generated `platform/migrate.ts` (Drizzle's migrator; one watermark per chain, read from its rows in `__migrations`) runs a marked file statement by statement outside a transaction, then writes its ledger row. Consecutive unmarked files still share one transaction. `npm run db:migrate` runs the same runner out of band (`platform/migrate-cli.ts`); `drizzle-kit migrate`, which wraps everything in one transaction, is not wired |
| Python / FastAPI | `migrations/<chain>/<tag>_concurrent.sql`, same marker | `run_migrations()` applies a marked file on an `AUTOCOMMIT` connection, then records its tag in its chain's `_migrations`. Consecutive unmarked files share one transaction |
| Java / Flyway | `V<v>.1__<Mod>_<Name>Concurrent.sql` + its script config file `….sql.conf` (`executeInTransaction=false`) | Flyway runs every statement of the script outside a transaction, as the config file says; its own inference recognises only `CONCURRENTLY` |
| .NET / EF Core | `Migrations/<slug>_Concurrent.cs` | one `migrationBuilder.Sql(…, suppressTransaction: true)` per statement |
| .NET / Dapper | `Migrations/<slug>_Concurrent.cs`, `InTransaction => false` | `DbSchema.EnsureAsync` runs its statements without a transaction, then records its id |
| Phoenix / Ecto | `<version + 1>_<module>_<name>_concurrent.exs` with `@disable_ddl_transaction true` and `@disable_migration_lock true` | `ecto.migrate`; `drop_if_exists index(…, concurrently: true)` + `create index(…, concurrently: true)`, and a backfill as one `execute/1` per statement |

Ecto orders and records files by an integer version, so the migration chain
reserves `version + 1` after any generation that has such a unit: the next
`migrate add` numbers its entry at least two above it, and a chain whose entry
takes the reserved version is refused when it is read.

**Recovery.** A concurrent build that fails (duplicate keys under a new unique
index, a cancelled deploy) leaves an INVALID index of that name. It enforces
nothing, but it would make a plain retry fail with `already exists`. The unit
starts with `DROP INDEX CONCURRENTLY IF EXISTS`, and it is recorded only after
its last statement, so the next boot drops the leftover and rebuilds. The
generation's transactional half is already committed at that point; see
§ Amending a generation that never applied.

**Recorded generations do not change.** The `concurrently` flag is recorded
with the step in `migrations/`. A generation recorded before the flag existed
keeps its plain `CREATE INDEX` inside its one file, and keeps its UPDATE
backfill, so a migration a database has already applied renders byte-identically
and no Flyway checksum or Drizzle watermark moves.

## Reshape detection — the `loom.migration-shape-change` gate (M-T2.4)

Flipping an aggregate's binding `shape:` entry (`relational|embedded|document`) or its TPH/TPC
`inheritanceUsing:` entry **reshapes the physical table** — a full-table data move the
column diff can't express (a relational row becomes `(id, data, version)`; one
shared TPH table becomes one table per concrete). To detect it, the snapshot
`TableShape` carries two optional stamps: `savingShape` (aggregate root) and
`inheritance` (`{strategy, base}` on TPH-shared / TPC-concrete tables). Both are
optional — `schemaVersion` stays `1`, and an **unstamped pre-M-T2.4 baseline is
simply not compared** (the flip falls to the generic destructive gate, exactly as
before — backward-compatible grace).

`detectReshapes` finds a **saving-shape flip** (matched table, `savingShape`
changed) and an **inheritance-strategy flip** (TPH↔TPC, whose table *names*
change, grouped by root base across the drop/create sets). A flip raises the
dedicated **`MigrationShapeChangeError`** (`loom.migration-shape-change`) instead
of the generic destructive listing. Under `--allow-destructive` there is **no
drop**: the old table is renamed to `<table>__pre_reshape` (kept for the data
move), the new shape is created empty, and a `-- TODO reshape …` recipe marks the
`INSERT … SELECT` the operator runs.

**The backup waits for you.** It is recorded in the written snapshot and holds the
only copy of the rows, so its drop is never a pending change by itself and never
rides along with another entry, a destructive one included. Release the reshape,
copy the rows, then record the drop as an entry of its own:

```bash
ddd migrate add reshape app.ddd --allow-destructive       # release this
ddd migrate status app.ddd                                # "Held from a reshape: …"
# copy the rows on every database, then, with no other change pending:
ddd migrate add drop-backup app.ddd --allow-destructive   # and release that
```

A backup keeps no foreign key into a live table, so it does not refuse a delete
the running app makes meanwhile. Reshaping the same table again before the drop
names the second backup `<table>__pre_reshape_2`.

The same goes for every **owned child table** the new shape no longer has. A
relational aggregate keeps its parts, value collections and `X id[]` join tables
in tables of their own; `shape: document` / `embedded` folds them into the root,
so they fall out of the next schema. Each one holding an `ON DELETE CASCADE` FK
to a backed-up table (directly, or through another child) is renamed to
`<table>__pre_reshape` beside the root, with its own TODO recipe; the gate's
listing names them. Its FK follows the root's rename (Postgres and Ecto carry an
FK across `RENAME`), so the backups still join to each other for the copy, and
the entry that drops the backups drops the children before the root. An `X id`
reference is a `restrict` FK, not ownership, so another aggregate removed in the
same generation is still an ordinary `DROP TABLE`.

```ddd
aggregate Cart is optimisticallyConcurrent {
  owner: string
  lines: Line[]                    // value collection → cart_lines
  contains items: Item[]           // part → items
  entity Item { name: string }
}
// resource … { …, shape: { Cart: document } }   // was relational
```

```sql
-- relational Cart → `shape: { Cart: document }`, under --allow-destructive
DROP INDEX "cart_lines_cart_id_idx";
DROP INDEX "items_cart_id_idx";
ALTER TABLE "carts" RENAME TO "carts__pre_reshape";
ALTER TABLE "cart_lines" RENAME TO "cart_lines__pre_reshape";
ALTER TABLE "items" RENAME TO "items__pre_reshape";
CREATE TABLE "carts" ("id" UUID NOT NULL, "data" JSONB NOT NULL, "version" INTEGER NOT NULL, PRIMARY KEY ("id"));
-- TODO reshape (carts: saving shape relational → document): copy data from carts__pre_reshape into the new shape (e.g. INSERT … SELECT), then drop the backup with a `ddd migrate add <name> <file.ddd> --allow-destructive` of its own
-- TODO reshape (carts: saving shape relational → document): copy data from cart_lines__pre_reshape into the new shape (e.g. INSERT … SELECT), then drop the backup with a `ddd migrate add <name> <file.ddd> --allow-destructive` of its own
-- TODO reshape (carts: saving shape relational → document): copy data from items__pre_reshape into the new shape (e.g. INSERT … SELECT), then drop the backup with a `ddd migrate add <name> <file.ddd> --allow-destructive` of its own
```

## The migration chain — `migrations/` beside the source

Every generation a model has recorded lives beside its entry `.ddd`, in
`migrations/`: one directory per chain, one JSON file per generation of it.
[`src/system/migration-chain.ts`](../src/system/migration-chain.ts) owns the
format and every rule, `src/cli/migrate.ts` only moves the files. Each entry
carries the backend-neutral `steps` **and** its chain's schema after them, so
`generate system` renders the migration files — every chain, every run — from
`migrations/` alone. The output tree holds no migration state, can be deleted,
and regenerates byte-identically anywhere: CI, a fresh clone, a second
environment.

A chain starts at `version 1`: a database created by an earlier compiler is not
migrated, it is created anew.

The chains are the plan fact `migrationChains`
([`src/ir/plan/migration-chains.ts`](../src/ir/plan/migration-chains.ts)):

- **A context chain**, `contexts/<Context>/`, for every context a backend
  deployable hosts: every table stamped with the context's schema —
  aggregates, parts, joins, value collections, workflow state, projections,
  the `<ctx>_events` log, and the context's own `audit_records` and
  `provenance_records` (see [companion tables](#where-output-lands-and-boot-time-application)).
- **A deployable chain**, `deployables/<deployable>/`, for each needsDb
  deployable: every [system table](#system-tables) the migration chain creates
  — the outbox, the inbox, the timer claim, idempotency keys. A
  deployable with none of them records no entry.  A `node` deployable with a
  database that `serves:` an api has the idempotency-key table.

```text
app.ddd
migrations/
  contexts/
    Sales/
      20261025141500_initial.json
      20261102093000_rename_order_qty.json
    Billing/
      20261026141500_initial.json
  deployables/
    api/
      20261027141500_initial.json
```

```bash
ddd migrate add initial app.ddd             # first recorded generation: each chain's Initial
ddd migrate add rename-order-qty app.ddd    # every later schema change, kebab-case name, in each chain it touches
ddd migrate status app.ddd [--json]         # each chain's head, what is not recorded yet, and whether recording it is destructive
ddd migrate remove app.ddd                  # delete the newest entry of any chain (one no database has applied)
ddd migrate rebase app.ddd                  # after a merge leaves a chain with two heads, re-record one on top of the other (--allow-destructive when the merge drops something)
ddd generate system app.ddd -o out          # renders the chains; never records anything
```

**Commit `migrations/`.** It is the record a database's migration history
is checked against.

**The playground keeps the same files** in its workspace, beside the entry
`.ddd`. Its generate renders the chains; drift is a warning there rather than a
refusal, because the playground gates its database instead: Boot applies the
recorded entries its in-browser database has not applied (the same SQL the
generated Hono backend's `migrations/` carries) and leaves the database as
it is while the model has unrecorded changes. A workspace with no chain has
its initial migration recorded by its first Boot, which then creates the
database from it; every later change waits for an explicit record. Its Migrations tab shows the status and records new
entries (`migrate add`); see [playground.md](playground.md).

**Agents get the same two verbs as tools.** `loom_migration_status` and
`loom_migration_record` ([mcp.md](mcp.md)) are `migrate status` and
`migrate add` over a source plus the chains' files, on the same cores; the
record returns the new entries rather than writing them, and refuses a
destructive change until `allowDestructive: true` acknowledges it.

**An unrecorded change does not reach a database that already ran the initial
migration.** With no `migrations/`, a model change rewrites the initial
migration in place; an applied migration is never run again. Two things say so:

- `generate system` warns when it rewrites an existing initial migration under
  `-o`, and names both ways on: throw the database away
  (`docker compose down -v`), or put the model back as the database has it,
  `migrate add initial`, apply the change, `migrate add <name>`.
- On `platform: node` with the default Drizzle persistence, `/ready` compares
  the database with the tables the app was built with and answers 503 while a
  table or column is missing (or a NOT NULL column without a default is one the
  app does not write). The log line names them:

  ```ts
  // generated host/app.ts
  const gaps = await schemaGaps(dbs, schema);
  if (gaps.length > 0) return c.json({ status: "not_ready", … }, 503);
  ```

`docker compose up -d --build` replaces the container rather than rolling it
over: the previous one is gone before the new one is found not ready, so the
stack serves the new, failing build (the compose healthcheck reports it
unhealthy). A Kubernetes rollout keeps the old pods serving while the new ones
fail their readiness probe.

**A model with no `migrations/` has nothing recorded.** `generate system`
then emits each chain's initial migration, derived from the model and
numbered from `BASE_VERSION`, with nothing to drift from — every example and
fixture in this repository works that way. The first `migrate add` starts the
chains, and from then on `generate system` refuses a model that has moved past
a chain's head (`MigrationDriftError`, naming the chains) until the change
is recorded.

**Versions.** An entry's version is the UTC clock at `migrate add`
(`YYYYMMDDHHMMSS`), moved above the newest entry of **any** chain when the
clock is behind it, and above `newest + INITIAL_RESERVATION` (one "day",
`1_000_000`) when that entry is a chain's `Initial` — one initial expands into
many files on Ecto, which numbers one per table from the generation's version.
So a version is unique across every chain and increasing along each, and a
deployable's chains, rendered into one migration directory per backend, order
by version: Drizzle's watermark, Flyway's out-of-order refusal and Ecto's
per-file versions each see a new generation above everything it already
applied. Reading the chains refuses two entries sharing a version, and an
entry on the version a concurrent index build reserves (`version + 1`).

**One list per chain.** Every entry names the entry of its own chain recorded
just before it, by id (`<version>_<name>`, its file name without `.json`) —
an id rather than a version, because two branches recording on top of the same
head can draw the same version. Two branches that recorded into different
chains merge cleanly. Two entries of one chain naming the same predecessor are
**two heads**: what two branches that each recorded into that chain look like
once merged. `generate system` and `migrate status` then refuse the chains
(`MigrationChainError`) and point at `ddd migrate rebase`, which deletes the
later-recorded branch's entries in every forked chain (`--move <version>` picks
the other side) and records the merged model's changes again on top of the
remaining heads, under the moved migration's name (`--name` to change it) and
with its `--allow-destructive` decision, or the command's own: a merged model that
drops what the other branch recorded needs the flag here. The same error covers a missing
predecessor, an entry numbered at or below the one it follows, a file whose
path does not match its contents, two entries of one chain sharing a name, and
unparseable JSON (an unresolved merge conflict).

## Databases and who migrates them

Every `needsDb` deployable owns one database per Postgres storage its
database resources bind, the first named after itself and each further one
after itself and its storage (`orders_svc_ledger`)
([`src/ir/util/databases.ts`](../src/ir/util/databases.ts)). A `storage`
names the Postgres server, not the database: the compose stack runs one `db`
service, and `db-init` creates every database of every backend deployable.
A context's chain is applied in its context's database, and the deployable
chain in every database of its deployable, so each database has its own
outbox, inbox and ledger.  A context chain records the database it lives in,
and a model that later puts the context in another database of the same
deployable — its state resource moved to another storage, or the storages
reordered — is refused (`loom.migration-context-changes-database`): add a
new context in the target database, copy the rows, and drop the old one in
a later release.

<!-- gate: `test/ir/databases.test.ts`, `test/system/migration-context-database.test.ts` -->

- A deployable's database holds its deployable chain's tables and the tables
  of every context it hosts. Every context is hosted by exactly one backend
  deployable (`loom.deployable-shares-context`), so no two deployables share
  a table.
- Every deployable carries and applies its own chains at boot
  (`migrationsForDeployable` in [`system/index.ts`](../src/system/index.ts)) —
  each backend's runner (Drizzle, EF Core, Dapper, Flyway, the Python runner,
  Ecto) owns the one history table of its database.

```ddd
storage primary { type: postgres }
resource catalogState { for: Catalog, kind: state, use: primary }
resource ordersState  { for: Orders,  kind: state, use: primary }
deployable writer { platform: node   contexts: [Catalog] resources: [catalogState] port: 3000   serves: none
}
deployable reader { platform: python contexts: [Orders]  resources: [ordersState]  port: 3002   serves: none
}
```

```yaml
# docker-compose.yml (excerpt)
  writer:                       # applies deployables/writer + contexts/Catalog
    environment:
      DATABASE_URL: "postgres://postgres:postgres@db:5432/writer"
  reader:                       # applies deployables/reader + contexts/Orders
    environment:
      DATABASE_URL: "postgresql+asyncpg://postgres:postgres@db:5432/reader"
```

```sql
-- db-init/00-create-databases.sql (excerpt)
SELECT 'CREATE DATABASE "writer"' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'writer')\gexec
SELECT 'CREATE DATABASE "reader"' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'reader')\gexec
```

`migrationsOwner` ([`enrichments.ts`](../src/ir/enrich/enrichments.ts),
`assignMigrationsOwner`) is the per-subdomain deployable that runs the
subdomain's singleton duties (timers); the timer claim table sits in that
deployable's chain. The migration pipeline never reads it for anything else.

## How IR maps to tables

`schemaFromModule` collects every aggregate of a chain's contexts
(alphabetical) and produces tables. The shape depends on the aggregate's saving shape, persistence
mode, and inheritance:

**Aggregate → table.** `aggregate Order` → table `orders` (`plural(snake(name))`),
`id` PK (a `uuid` — every identity is a guid), one column per scalar/enum/`X id` field.
The spelling lives in one place, `tableNameFor` (`src/util/storage-names.ts`), with
the per-node accessors (`aggregateTableName`, `partTableName`, `projectionTableName`,
`associationTables`) in `src/ir/enrich/storage-names.ts`; every backend's ORM mapping
and the migrations read them, and the aggregate's route segment uses the same
spelling (`routeSegmentFor`).  The order matters for a name that ends in an acronym:
`ProductSKU` → `product_skus`, never `product_sk_us`.
<!-- gate: `test/system/storage-names-census.test.ts`, `test/fixtures/corpus/acronym-names.ddd` -->

```ddd
context Sales {
  aggregate Order is optimisticallyConcurrent {
    placedAt: datetime
    customer: Customer id
    status: OrderStatus
  }
}
```

```sql
CREATE TABLE orders (
  id UUID NOT NULL,
  placed_at TIMESTAMP WITH TIME ZONE NOT NULL,
  customer_id UUID NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (customer_id) REFERENCES customers ON DELETE RESTRICT
);
CREATE INDEX orders_customer_id_idx ON orders (customer_id);
```

A `Customer id` field becomes a `customer_id` FK (`ON DELETE RESTRICT`) plus a
covering index. Type mapping: `int→INTEGER`, `long→BIGINT`, `decimal→DECIMAL`
(unbounded), `money→DECIMAL(19, 4)` (the canonical bound every ORM layer also
declares — see `money-scale.ts`), `string→TEXT`, `bool→BOOLEAN`,
`datetime→TIMESTAMP WITH TIME ZONE`, `guid→UUID`, `json→JSONB`. Bounds are part
of the column's identity in the diff: a bare-`DECIMAL` baseline against a
bounded target emits an `alterColumnType` (see § Destructive changes).

**Containments → child tables.** A contained entity part gets its own table with
a `<parent>_id` FK (`ON DELETE CASCADE`) back to the owner. The FK-dependency
sort guarantees the parent is created first even though `pipelines` sorts before
`projects` alphabetically.

**Cross-context references → foreign keys.** A `Catalog.Product id` field in
another context carries a real FK into the producer's table, schema-qualified
(`REFERENCES "catalog"."products" ON DELETE RESTRICT`), exactly when the save
probe reaches the producer's rows: both contexts are hosted by one deployable on
one storage (`crossContextForeignKeys`, `src/ir/plan/cross-context-fk.ts`).
Deleting the referenced row answers 409 `Referenced`. The key is a plain FK on
the target's primary key, with no tenant column: ids are globally unique and
admission confines a tenant-scoped reference to the caller's tenant. The chain
orders a referenced table before its referrers; a reference that carries no key
(different database, `unchecked`, a frozen target) is an id-only column.
Toggling a field between checked and `unchecked`, naming another aggregate, or
moving a context to another database is recorded as `addForeignKey` /
`dropForeignKey`. A reference within one context is recorded the same way:

```sql
ALTER TABLE "sales"."orders" ADD CONSTRAINT "orders_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "catalog"."products" ON DELETE RESTRICT NOT VALID;
ALTER TABLE "sales"."orders" VALIDATE CONSTRAINT "orders_product_id_fkey";
```

`addForeignKey` renders `NOT VALID` then `VALIDATE` (no long ACCESS EXCLUSIVE
scan) and is destructive: rows that dangle fail the validate, so it needs
`--allow-destructive`; the refusal prints a query that lists them and the
`sql before` line that repairs them. `dropForeignKey` is compatible for data; it finds the key
by its column, because a constraint keeps its old name when the table or column
is renamed. Ecto refuses both ops.

**Value objects → flattened columns.** A `price: Money` field destructures into
`price_amount`, `price_currency` (recursively for nested VOs), each tagged with a
`voGroup`. Every other table, on every backend, has the
columns as they are.

<!-- gate: `test/system/shared-database-layout-census.test.ts`, `test/system/frozen-emitter-census.test.ts` -->

**Renaming a value-object field renames its leaf columns.** A value object is
its leaf columns on every backend, so a leaf rename (`street` → `road`) is a
column rename — `home_street` → `home_road` on the owner's table, `street` →
`road` on a value-object list's child table — and moves no data.

<!-- gate: `test/system/shared-database-layout-census.test.ts` -->

**An OPTIONAL value object carries a null-consistency `CHECK`.** Flattening an
optional VO makes N *independent* nullable columns, but the java, node and
python loaders read the group atomically — java's record compact constructor
runs the VO's invariant, node asserts each leaf non-null, python passes each leaf straight in. A
partially-null row therefore crashes the load, and nothing else in the schema
forbids one (a hand-written `UPDATE`, a bad backfill, a future partial-update
path). The builder emits one `CheckShape` per optional VO *node*:

```ddd
valueObject Geo  { lat: decimal  lng: decimal }
valueObject Addr { line1: string  line2: string?  city: string  geo: Geo? }
aggregate Order is optimisticallyConcurrent { shipTo: Addr? }
```

```sql
CONSTRAINT "orders_ship_to_null_consistent" CHECK (
  ("ship_to_line1" IS NULL AND "ship_to_city" IS NULL AND "ship_to_line2" IS NULL
     AND "ship_to_geo_lat" IS NULL AND "ship_to_geo_lng" IS NULL) OR
  ("ship_to_line1" IS NOT NULL AND "ship_to_city" IS NOT NULL)),
CONSTRAINT "orders_ship_to_geo_null_consistent" CHECK (
  ("ship_to_geo_lat" IS NULL     AND "ship_to_geo_lng" IS NULL) OR
  ("ship_to_geo_lat" IS NOT NULL AND "ship_to_geo_lng" IS NOT NULL))
```

A present value object has every required leaf set; an absent one has every
leaf NULL.  The node adapters, Dapper, Python and Elixir take an optional value
object as absent exactly when its required leaves are NULL (`absenceProbe`,
[`ir/plan/value-object-columns.ts`](../src/ir/plan/value-object-columns.ts));
EF Core and Hibernate map it through the ORM, which takes it as absent when
every leaf is NULL.  On every row the constraint admits the two answers agree,
so no two readers can disagree.  The grouping rules:

- **Optional nodes only.** A required VO's leaves are already `NOT NULL`, so the
  constraint would be a tautology. (A `NOT NULL`-only group is dropped, which is
  also the safety net for builders that derive nullability their own way.)
- **An optional leaf is set only on a present value object.** `line2: string?`
  may be NULL while the address is present, and must be NULL when it is absent.
- **Whole tree, one constraint per optional node.** A required nested VO
  (present exactly when its parent is) folds into the parent's group; an
  optional nested VO gets its own, and its leaves join the parent's absent arm.
  They compose — when the outer node is absent every leaf is null, which
  satisfies the inner constraint too.
- **No required leaf ⇒ nothing.** An absent VO and a present all-null one are
  the same row; the reader takes it as absent.  A stored optional field of such
  a value object draws the advisory `loom.valueobject-no-required-field`: make
  one of its fields required to tell the two apart.

On an EXISTING database the `ALTER` path renders `NOT VALID`: stored rows may
already violate the constraint (nothing enforced it before), so validating
retroactively would abort the migration on exactly the database that most needs
the guard. Every future `INSERT`/`UPDATE` is enforced immediately; the emitted
comment names the `ALTER TABLE … VALIDATE CONSTRAINT …` an operator runs to
back-check the old rows deliberately. A `createTable` carries its checks inline,
where there is nothing to validate.

Every backend with the shared layout emits them, Phoenix included: the Ecto
migration creates the same leaf columns and the same constraints.

<!-- gate: `test/system/shared-database-layout-census.test.ts` -->

Checks are derived for the **domain** tables only: the aggregate root, its TPH
shared table, its contained-part tables, and its value-collection child table —
the rows a repository hydrates back into a real value object. The projection
read-model and workflow-state tables also flatten, but both make their non-key
columns nullable *on purpose* (a fold or a workflow step upserts only the fields
the event it is handling carries), so a half-filled row there is the designed
state and a constraint could fail on legitimate data.

**An `enum` column carries its VALUE SET as a `CHECK`.** The column mapper in
`src/system/migrations-builder.ts` types an enum `TEXT`, so without this the
set of legal values is not part of the schema at all — and two ordinary evolutions were therefore complete
no-ops, emitting **no migration, no constraint and no warning**:

| change | before | now |
|---|---|---|
| `skill: string` → `skill: Skill` | column type unchanged (`TEXT` → `TEXT`) ⇒ empty diff | `addCheck` |
| `enum Skill { physio, gp, dentist }` → `{ physio, gp }` | the enum is not in the schema ⇒ empty diff | `dropCheck` + `addCheck` |

In both cases the database went on accepting a value the model had just
outlawed, while the *same generation's* OpenAPI `$ref`-ed the field to the enum
and the *same generation's* zod / pydantic client refused it — the server
serving data its own published contract forbids.

```ddd
enum Skill { physio, gp, dentist }
aggregate Appt is optimisticallyConcurrent { skill: Skill  backup: Skill? }
```

```sql
CONSTRAINT "appts_skill_enum"  CHECK ("skill" IN ('physio', 'gp', 'dentist')),
CONSTRAINT "appts_backup_enum" CHECK ("backup" IS NULL OR "backup" IN ('physio', 'gp', 'dentist'))
```

The same `NOT VALID` rule as above is what makes this safe to land on a
populated database: the `ALTER` leaves already-stored rows alone (so narrowing
an enum can never fail a deploy) while refusing every future write of a removed
value; the emitted comment names the `VALIDATE CONSTRAINT` an operator runs to
audit the old rows deliberately. The deploy surviving is not the app surviving,
though: a row still holding a removed value fails to load on most backends, so
a narrowing on a populated table is refused
([`loom.migration-enum-narrowed`](#an-enum-that-loses-a-member--loommigration-enum-narrowed))
until an [enum value rename](#enum-value-renames--enumold---new) or a `sql` remap
says what the stored values become.

Covered: a scalar enum column, at either nullability, on the aggregate root, a
TPH shared table (where a concrete's column is forced nullable, so it gains the
null arm), a part table, and an enum nested inside a **flattened** value object
(`shipTo: Address?` with `Address { country: Country }` → `ship_to_country`).
Not covered, each because the constraint is a different expression rather than a
missing case: an enum **array** (`skills: Skill[]` → `TEXT[]`, which needs
`<@ ARRAY[…]`), an enum inside a VO the lookup cannot resolve (it collapses to
one `json` cell — no column to constrain), and the projection / workflow-state
tables, excluded for the same partial-upsert reason as above.

**Ecto carries this kind too** — its migration emitter skips only the
value-object null-consistency check — because it names one real column Ecto
creates as well, and an elixir app that skipped it would be the
single backend whose database still accepted a deleted value.

**Reference collections → join tables.** A `X id[]` field never produces a column.
Enrichment derives one `AssociationIR` per such field, and the builder lays down a
join table keyed by `(owner_fk, target_fk)` with both FKs `ON DELETE CASCADE`, and
nothing else: `X id[]` is a set, so the composite primary key is the whole row and
there is no `ordinal` column. Read-back order is a read-time projection — every
backend orders the rows by the target FK id.

```ddd
aggregate Order is optimisticallyConcurrent { items: Product id[] }
```

```sql
CREATE TABLE order_items (
  order_id UUID NOT NULL,
  product_id UUID NOT NULL,
  PRIMARY KEY (order_id, product_id),
  FOREIGN KEY (order_id) REFERENCES orders ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products ON DELETE CASCADE
);
CREATE INDEX order_items_product_id_idx ON order_items (product_id);
```

A VO *array* (`charges: Money[]`) produces an id-less child table
(`<parent>_<field>`) of flattened VO columns keyed by `(parent_fk, ordinal)`.
Phoenix creates the same child table, keyed the same way (its Ecto child schema
declares the composite primary key, so `cast_assoc` matches rows by it) — the same
table whether it arrives in the initial generation or in a later delta. Dapper
has no child table: the list is one `jsonb` column on the parent.

**Inheritance.** TPC (`inheritanceUsing: { <Base>: ownTable }`): the abstract base emits **no
table**, each concrete is standalone with the merged field set. TPH
(`sharedTable`): one shared table named for the base, with `id`, a `kind`
discriminator (`TEXT NOT NULL`), the base's own columns, then every concrete's own
columns **forced nullable** and de-duplicated by name. A TPH concrete's contained
parts FK to the shared base table. See [`inheritance.md`](inheritance.md).

**Other persistence shapes.** `shape: document` → a `(id, data jsonb, version int)`
triple; `shape: embedded` → a queryable root row (a value object is its leaf
columns, as on a relational root) with one JSONB column per containment; `persistedAs: eventLog` and `persistedAs: eventLog` workflows → an append-only
`<name>_events` stream keyed by `(stream_id, version)`. Correlation-bearing
workflows get a state table; a durable channel adds the deployable's outbox
(`__outbox` on node). A deployable hosting a context whose folds or workflow handlers can receive a durably
delivered event gets the consumer inbox, `__inbox (consumer,
event_id, received_at)` on node ([D-CONSUMER-INBOX](decisions/D-CONSUMER-INBOX.md)).
The Node behavioral harness proves every ORM-mapped column is migrated on each
case.

**Optimistic concurrency (`optimisticallyConcurrent`).** An aggregate that
applies the capability gains a `row_version INTEGER NOT NULL DEFAULT 1` state
column (the `rowVersion` member; `version` stays free for domain data).  It is
refused on a `persistedAs: eventLog` aggregate, whose `(stream_id, version)`
stream already is its concurrency control.  Every backend's save path emits
a guarded `UPDATE … WHERE id = $1 AND row_version = $2` (bumping `row_version`) and returns
HTTP **409** when zero rows match — a lost-update guard. See
[`capabilities.md`](capabilities.md).
<!-- gate: `test/fixtures/corpus/concurrency-conflict.ddd`, `test/fixtures/corpus/concurrency-two-writers.ddd` -->

**Manual indexes.** A `resource index: [Entity.col, Entity.(a, b)]` binding
(D-INDEX-INFRA) lands each entry as a non-unique `CREATE INDEX` on the named
entity's table — the manual companion to the auto-derived FK covering indexes
above. The advisory `loom.index-suggestion` lint (D-INDEX-SUGGEST) points at
filtered columns that lack one; it never emits an index on its own. See
[`resources.md`](resources.md).

**File indexes.** On a live host that serves uploaded files, each JSON column
holding a `File` gets a derived GIN index, `<table>_<column>_file_idx`. It serves
one question: which rows hold a key
([`resources.md`](resources.md#who-reads-an-uploaded-file)).

```ddd
aggregate Doc is optimisticallyConcurrent, has crud { title: string  body: File? }
```
```sql
CREATE INDEX "docs_body_file_idx" ON "work"."docs" USING gin ("body" jsonb_path_ops);
```

| Stored as | Index |
|---|---|
| a `File` column, a part, a list of value objects | one per column |
| `shape: document` | one on `data` |
| `shape: embedded` | one per `File` field and per containment column |
| `persistedAs: eventLog` | one on the context log's `data`, partial on the events that record a file |
| a table with a `File[]` field | none on that table: the list is a `jsonb[]`, which no index can search, so the table is read whole |

A frozen host gets none, because its download is answered from the key alone and
asks no row. A database recorded before the index gains it as one
`CREATE INDEX CONCURRENTLY`, which `ddd diff` classifies as compatible. As with
every schema change, `generate system` refuses until `ddd migrate add` records it.
<!-- gate: `test/system/file-index.test.ts` -->

**Schema qualification.** Each table is stamped with its owning context's Postgres
schema (`snake(context.name)` by default, or the resource `schema:` override).
The SQL renderer emits `CREATE SCHEMA IF NOT EXISTS` and qualifies table/FK/index
references. `undefined` means the unqualified `public` schema.

## Workflow instances under a tenancy

Under a tenancy the `node` backend keys a workflow's instance table by
`(tenant_id, <correlation key>)` ([tenancy.md](tenancy.md#workflow-instances--rows-carry-the-starters-tenant)).
A null tenant means that no tenant started the instance, so the key is a unique
index with `NULLS NOT DISTINCT` and the table has no primary key. No other
table's key is replaced.

```ddd
workflow Fulfil {
  orderId: Order id
  create(p: Placed) by p.order { }
}
```

```sql
ALTER TABLE "sales"."fulfils" ADD COLUMN "tenant_id" UUID NULL;
ALTER TABLE "sales"."fulfils" ADD CONSTRAINT "fulfils_tenant_id_known" CHECK ("tenant_id" IS NOT NULL);
ALTER TABLE "sales"."fulfils" DROP CONSTRAINT "fulfils_tenant_id_known";
ALTER TABLE "sales"."fulfils" DROP CONSTRAINT "fulfils_pkey";
CREATE UNIQUE INDEX CONCURRENTLY "fulfils_key" ON "sales"."fulfils" ("tenant_id", "order_id") NULLS NOT DISTINCT;
```

**A stored instance fails the migration.** Nothing says which tenant it belongs
to, and a null would make it an instance of no tenant, which other tenants may
read. The constraint checks every stored row (for a `persistedAs: eventLog`
workflow, every stored event of its stream) and goes again. Finish or delete the
instances, then migrate.
<!-- gate: `test/e2e/migration-evolution.test.ts` -->

## A field that becomes a reference, or stops being one

A reference is stored in `<name>_id`, any other field in its own name
([Column names](language-reference/14-apis-storage-resources-channels.md#column-names)),
so changing `cust: string` to `cust: Cust id` moves the field to another column.
Its values stay. `ddd migrate add` renames the column and then changes its type
in place, and the other way round. No `migration` block is needed, also for a
field of a value object or a part:

```sql
ALTER TABLE "c"."orders" RENAME COLUMN "cust" TO "cust_id";
ALTER TABLE "c"."orders" ALTER COLUMN "cust_id" TYPE UUID USING "cust_id"::UUID;
```

A text that is no id stops the type change, as any cast does. A field that also
changes its name declares that rename (`Order.cust -> buyer`).

A context that changes to or from a frozen backend renames its references the
same way: a frozen backend stores one under the field's name alone.

## Renamed fields of the stored caller copy

The [copy of the caller](auth.md#the-copy-of-the-caller--principalcopy) is
stored as JSON, so renaming one of its fields is a data step of the chain. For
the stores the compiler owns (the audit log's `actor`, and the origin in an
outbox row and its payload), `ddd migrate add` records the step once per chain
and keeps every value (`src/system/caller-copy-renames.ts`).

A model that stores `currentUser.copy` in a `json` field of its own renames the
key there itself, in a [`migration` block](#data-migrations-m-t23): the compiler does
not search a model's own columns.
<!-- gate: `test/system/caller-copy-renames.test.ts` -->

## The Postgres SQL renderer

`renderPgStep(step)` ([`src/generator/sql-pg.ts`](../src/generator/sql-pg.ts))
translates one `MigrationStep` to Postgres DDL. It is **shared by the TS, .NET
(EF Core and Dapper), Python, and Java backends** — calling the same renderer, so each step's SQL is
identical across them. Phoenix is the exception: it stays
in Ecto DSL (its output is Elixir, not SQL) so `ecto.migrate` keeps
working, and translates `MigrationStep` itself in
[`elixir/migrations-emit.ts`](../src/generator/elixir/migrations-emit.ts).

It also exports `renderSeedRowInsert` (the `raw` seed-path `INSERT`, shared so
seed SQL is bit-identical cross-backend).

## Where output lands, and boot-time application

Every backend lays the chains it applies out one folder per chain —
`<chain>` below is `contexts/<Context>` or `deployables/<deployable>`
(`chainFolder`, `src/generator/_persistence/chain-folders.ts`) — and keeps
**one migration history per chain**: a context chain's in the context's
schema, the deployable chain's in the deployable's system schema — the
deployable's own schema on node, `public` on a frozen backend
([system tables](#system-tables); `chainHistories` / `chainHistorySchema`,
`src/ir/plan/migration-chains.ts`). Each runner applies
the deployable's chain first, then each context's in declaration order (a chain that moves tables in after its source, below). So a
context's chain — its files and the record of what a database applied — can
move to another deployable whole: nothing about it lives in another chain's
history. A context chain that moves a table in from another context
(`A.Note -> B.Note`) applies after that source chain, whatever their
declaration order: on a fresh database the move needs the table the source
chain creates.
<!-- gate: `test/system/migration-chains-census.test.ts` `test/ir/plan/migration-history.test.ts` -->

Whole chains one after another do not always replay. After `Cust` has moved from
A to B, a new reference in A to `B.Cust` needs B's move, which needs A's first
generation. On node the manifest then lists a chain once per pass, each but its
last ending at a named migration, in the order the generations were recorded
(`chainPasses`, `src/ir/plan/migration-chains.ts`):

```json
{ "chains": [
  { "folder": "contexts/A", "schema": "a", "through": "20260102000000_a_split" },
  { "folder": "contexts/B", "schema": "b" },              // B's Initial: the move
  { "folder": "contexts/A", "schema": "a" }
] }
```

A frozen backend applies each chain whole. There, two context chains that each
move a table in from the other have no order, and both `migrate add` and
`generate system` refuse them with `loom.migration-move-cycle`: a chain that
cannot be rendered is never recorded.
<!-- gate: `test/system/migration-chains-census.test.ts` `test/ir/plan/migration-history.test.ts` `test/system/migration-context-split.test.ts` -->

| Backend | Output path | Applied at boot via | History per chain |
|---|---|---|---|
| Hono / Drizzle | `migrations/<chain>/<tag>.sql` + `<chain>/meta/_journal.json`; `migrations/chains.json` lists the chains in order with their history schemas | `migrate()` from the generated `platform/migrate.ts` (Drizzle's migrator plus non-transactional files, § Locks on a populated table), chain by chain | `"<schema>".__migrations`, one row per applied file, keyed by the chain |
| .NET / EF Core | `Migrations/<chain>/<slug>.cs` (`migrationBuilder.Sql(...)`), plus the chain's migrations DbContext `<Name>ContextMigrations` / `<Name>DeployableMigrations` and its registration extension | `Database.Migrate()` on each chain's DbContext | `"<schema>".__EFMigrationsHistory` (`MigrationsHistoryTable`) |
| .NET / Dapper | `Migrations/<chain>/<slug>.cs` (a `SchemaMigration` with its `Chain` and `Statements`) | `DbSchema.EnsureAsync` (see below) | `"<schema>"._migrations` |
| Phoenix / Ecto | `priv/repo/migrations/<chain>/<ts>_create_<table>.exs` | `Release.migrate()` (the release's boot, and the project's `mix ecto.migrate` alias): `Ecto.Migrator.run(…, prefix: <schema>)` per chain | `"<schema>".schema_migrations` |
| Java / Spring | `src/main/resources/db/migration/<chain>/V<v>__<Mod>_<Name>.sql` | one Flyway run per chain (`MigrationLoggingConfig`'s `FlywayMigrationStrategy`: the auto-configured settings, the chain's folder and schema) | `"<schema>".flyway_schema_history` |
| Python / FastAPI | `migrations/<chain>/<tag>.sql`; `migrations/chains.json` | `run_migrations()` from the FastAPI lifespan, chain by chain | `"<schema>"._migrations` |

The .NET migrations DbContexts map no entity: each owns its chain's migrations
(they name it in their `[DbContext]` attribute) and its history table, and
lives with its registration extension in its chain's folder. Program.cs
registers each and migrates them in order.

Files use a chain-qualified tag (`<version>_<chain>_<name>`, the chain being a
context or a deployable name): the version is already unique, but every
chain's first generation is named `"Initial"`, and the chain keeps a filename
saying which chain it migrates. Ecto's migration module is `<Chain><Name>`
(an initial's per-table file `<Chain>.Create<Table>`) for the same reason — its
names are app-wide, and two chains can each create a table of one name in
their own schemas — with a `Deployable` suffix on a deployable chain's, so a
context and a deployable of one name never produce one module. Down
migrations are no-ops everywhere (operators roll forward, not back).

The fixed **companion tables** — the transactional outbox, the
command-audit log (`audit_records`) and the provenance history
(`provenance_records`) — are ordinary `MigrationsIR` tables, derived once by
`outboxTableShape` / `auditTableShape` / `provenanceTableShape` in
`src/system/migrations-builder.ts` and gated on a hosted context actually
using the feature. The outbox (and the inbox and the timer claim) is delivery
machinery of the deployable: it takes no context schema, lives in the
deployable's chain, and sits where the deployable keeps its
[system tables](#system-tables). The history tables belong to a context: each context with a `provenanced`
field keeps its own `provenance_records`, and on a frozen backend each context with a
change-audited aggregate its own `audit_records`, in the context's schema and chain
(`keepsHistory` / `historySchemas`, `src/ir/plan/history-tables.ts`), so a
context's history moves with it. A row goes to the table of its target
aggregate's context. On node the schema module declares one table per schema
and a lookup by context and aggregate (`provenanceRecordsOf.Sales.Order`) every writer and reader goes
through; the frozen backends map one history table per deployable, in its
context's schema, and refuse a deployable whose audit or provenance history
spans more than one context schema (`loom.target-frozen-unsupported`).
Emitting the tables from one shape is deliberate — each was once hand-written
per backend, and both consolidations turned up live defects the duplicated
copies had been hiding.

The **per-aggregate** half of provenance is ordinary schema too: each
`provenanced` root field's co-located `<field>_provenance` column (nullable
`JSONB`) is derived onto its aggregate's root table by `withLineageColumns` in
the same file. No backend hand-emits provenance or audit DDL, and nothing sits
at a fixed far-future version outside the chain. Like any other column, the
lineage column is versioned, diffed and recorded, so the rules are the usual
ones:

- **Marking a field `provenanced`** on a live system records an `addColumn` in a
  new generation, which sorts above every applied one. The applied migrations
  stay byte-identical, so no runner re-checks or skips anything (no Flyway
  checksum mismatch, no stale Drizzle watermark).
- **That add renders `ADD COLUMN IF NOT EXISTS`** (Ecto: `add_if_not_exists`).
  It is the one diffed step that does. Databases deployed while these columns
  came from a hand-emitted per-backend migration already hold them, and the
  first generation that records them has to apply there too. The column carries
  a derivation-only `lineageOf` stamp, which is what selects this rendering;
  `canonicalSnapshot` strips it, so the committed chain stores a plain column.
- **Dropping `provenanced`** drops the column, and its lineage, as a destructive
  step that needs `--allow-destructive`.

A database whose Flyway history still holds the retired `29991231235959`
provenance migration has a "future" applied version. Flyway skips that row, but
it still treats every later chain version as out of order, so that database
needs `spring.flyway.out-of-order=true` once. On Drizzle the retired entry's
odd journal slot sits below the next generation's even slot, so nothing is
hidden. The applied-set runners (EF, Dapper, Ecto, the python runner) just
ignore the stale row.

### System tables

A backend deployable keeps its own rows — the runtime's, not the model's — in
**system tables**: the outbox, the consumer inbox, the `every:` timer claim and
the `cron:` watermark, the migration ledger, the seed marker and
idempotency keys. Where they live is one decision per deployable,
`systemTablesOf(deployable)` (`src/ir/plan/system-tables.ts`), read by the
migration builder, the migration chains, the shared SQL builders and every
emitter:

| Target | Schema | Names | Ledger |
|---|---|---|---|
| node | one named after the deployable (`snake(<deployable>)`) | `__outbox`, `__inbox`, `__timer`, `__timer_runs`, `__seed`, `__idempotency_key` | `"<deployable>".__migrations` for the deployable chain, `"<context schema>".__migrations` for each context chain |
| frozen backends | `public`, unqualified | `_outbox`, `_inbox`, `_timer`, `_timer_runs`, `_seed`, `_idempotency_key` | the framework's own (table above) |

So several node deployables share one database without sharing a table: each
migrates, delivers and seeds in its own schema, and each applies all of its own
migrations whichever deployable booted first. A system table carries no
product or library name, only the `__` prefix the model's own tables cannot
take (`loom.persisted-table-reserved`). The node ledger keeps one row per
applied file and names its chain on the row, because one schema can hold two
chains' rows: a deployable named like a context it hosts has that context's
schema. The frozen backends keep their spelling and their framework ledgers —
a listed known difference; a database shared between a node deployable and a
frozen one holds both sets.
<!-- gate: `test/system/runtime-table-name-census.test.ts`, `test/e2e/migration-evolution.test.ts` (shared-database gate) -->

### `persistence: dapper` — the same chain, mapped as it is

The Dapper adapter applies the same `MigrationsIR` chain every SQL backend
applies, step for step
([`dotnet/emit/dapper-migrations.ts`](../src/generator/dotnet/emit/dapper-migrations.ts)):

- **Emission.** One `Migrations/<version>_<Module>_<Name>.cs` per generation —
  the id EF gives the same migration — rendered by `renderPgStep` and split into
  single statements (`splitPgStatements`, shared with the python runner).
- **The shared layout.** The repositories map the schema as the chain creates
  it: a value object is its leaf columns, composed on read through the record's
  `FromStored` (its invariants are not re-run: a stored row is trusted), a
  scalar list a Postgres array, and a value-object list its `(parent_fk,
  ordinal)` child table — read as one aggregated `jsonb_agg` column, written by
  replacing the owner's child rows in the save's transaction.
- **Placement.** Tables land in the binding's schema exactly as on EF
  (`snake(<context>)` by default). The repositories keep naming tables
  unqualified; the Npgsql data source sets `SearchPath = public,<schemas>`.
  `public` first, so `_migrations`, `_seed` and `_outbox` stay
  where an unqualified `CREATE` puts them. A `schema:` is therefore honoured.
- **Runner.** `DbSchema.EnsureAsync` takes a session advisory lock (so
  concurrent replicas or restarts serialise), reads each chain's applied set
  from its `"<schema>"._migrations` (the table python keeps too, reset-preserved
  by name), and applies every pending migration chain by chain, in id order
  within a chain — an applied **set**, not a watermark — each in its own
  transaction with its history row, except a `CREATE INDEX CONCURRENTLY` unit (`InTransaction =>
  false`), which runs without one and records its id after its last statement. Idempotent: a reboot applies nothing. The exactly-once
  `appliedDataMigrations` ledger needs nothing new: a raw `sql` step is emitted
  into exactly one generation's file, and that file runs once. The runner never
  adopts tables it did not create: a database starts empty, and its `Initial`
  migrations create every table.

Compose and k8s need nothing for the runner. The per-deployable `db-bootstrap`
service (#3141) only ever creates the database; the schema inside it is the
app's to migrate at boot, on every adapter. The chart runs no migration job
either: each app migrates itself at boot, and the advisory lock makes that safe
with more than one replica.

### The Drizzle journal's ordering key

Drizzle is the only backend in the table above whose migrator is a **watermark**
rather than an applied-set: for each chain, `migrate()` reads the single
highest `created_at` of the chain's rows in `__migrations` and applies an entry
of the chain's journal only when `lastApplied.created_at < entry.when`,
strictly. EF, Flyway, Ecto and the
`_migrations` runner (Python, and .NET on `persistence: dapper`) all record
*each* applied migration by identity, so for them an inserted migration is simply
pending and nothing can renumber.

That makes `when` load-bearing in a way a filename is not. Three requirements:

1. **strictly increasing** down the journal — a tie or a decrease silently skips
   an entry, and its tables are never created;
2. **never changing** for an entry already applied — a bumped `when` re-runs it,
   and the re-run dies on `already exists`;
3. **strictly greater**, for a newly appended entry, than for every entry already
   applied — otherwise the watermark hides it forever.

An entry **replaced** after a database applied it (`migrate remove`, `migrate
rebase`) sits at a position that database has already passed, so it would be
skipped. The journal and the ledger therefore also hold each entry's identity
(`entry`), and the runner refuses to start when the two disagree at an applied
position. The identity is a hash of what the entry's steps do to the database
(`src/ir/util/migration-identity.ts`): not of the SQL they render to, nor of the
other facts a step records, so a later compiler answers the same identity for the
same change. A value carries the version
of its formula (`2:9ru45i`). The journal also lists the identity under each older
formula (`older`), so a stored value is compared with what its own formula gives; a
row without one, or with one of a later compiler, is not judged.

`when` is therefore the entry's **position in its chain's order**:
`when = epochMillis(BASE_VERSION) + ordinal * 2`. The chain only grows at its
head, with a version above every existing one, so an entry's position never
moves (2) and a new entry always lands last (1, 3). Entries take the even slots.
The factor of two stays because deployed databases already carry these values,
and a database that applied the retired out-of-chain provenance migration holds
it at the odd slot just above its then-newest entry, which the next generation's
even slot still clears. The runtime gate is the `journal-ordering` leg of
`migration-evolution-e2e`.

## Migration-evolution gate — proving migrations evolve *on data* (M-T2.13)

The tiers above prove a migration **emits** (`test:k8s`, corpus compile) and
**applies to a fresh database** (the obs / tenancy e2e migrate an empty DB at
first boot). Neither proves a migration **evolves** correctly on data that
already exists — the silent-data-loss class. The `migration-evolution-e2e.yml`
gate closes that, with two runtime checks per SQL backend against a real
Postgres:

1. **migrate-vs-create equivalence.** The domain schema after applying the full
   chain (`Initial` v1 → delta v2) must be byte-for-byte equal to a *fresh*
   `create` of the head (v2) model. A drift means an `ALTER` diverged from what a
   `CREATE` of the same shape produces. The comparison is an **order-independent**
   per-column/PK fingerprint (via host `psql` on `information_schema`): physical
   column order legitimately differs — a rename leaves a column in place while an
   add appends — so columns are sorted by name, and each backend's
   migration-runner bookkeeping table (`__migrations`,
   `_migrations`, `__EFMigrationsHistory`, `flyway_schema_history`,
   `schema_migrations`) is excluded so only the domain schema is compared.
2. **Populated forward-migrate.** Seed a v1 row through the REST surface,
   record the `.ddd`'s v2 with `ddd migrate add` and regenerate the same tree
   (so the chain carries the forward migration), apply it (at boot for node/python/dotnet/java; an
   explicit `mix ecto.migrate` for vanilla Phoenix), and assert the row
   **survives** with correct values — the renamed column keeps its value, the
   back-filled NOT-NULL column is populated, the nullable add is NULL. A
   destructive/lossy change the derive should have gated shows up here as a lost
   or wrong row.

The v1→v2 delta ([`test/e2e/fixtures/migration-evolution/{base,evolved}.ddd`](../test/e2e/fixtures/migration-evolution))
is deliberately gate-clean (explicit rename intent + a backfill make it
non-destructive, so no `--allow-destructive`), exercising the three
data-preserving move classes together: a value-preserving `renameColumn`, a
NOT-NULL add backfilled with a constant (add-WITH-DEFAULT → `DROP DEFAULT`), and
a plain nullable add.  The unique-index leg (`unique-evo-base.ddd`) rebuilds an
index on a populated table, so it is the runtime proof of every runner's
non-transactional `CREATE INDEX CONCURRENTLY` unit.

The shared harness ([`test/e2e/support/migration-evolution-harness.ts`](../test/e2e/support/migration-evolution-harness.ts))
owns the Postgres lifecycle (one server, `chain` + `fresh` databases), the
fingerprint, and both assertion sequences; a thin per-backend `BackendDriver`
supplies only the boot mechanics (mirroring the `tenancy-isolation` recipes).
Opt-in, per backend: `npm run test:migration-evolution{,-python,-java,-dotnet,-dapper,-elixir}`
(each gated on `LOOM_MIGRATION_E2E[_…]=1`; needs docker or `LOOM_MIGRATION_PG_URL`
plus host `psql`). The gate runs per-PR (path-scoped) and in the merge queue;
see [`ci-gating.md`](ci-gating.md). The `dapper` leg runs every gate the `dotnet` leg runs on `persistence:
dapper`.

## Semantic changes that emit no migration — exact `decimal` arithmetic (RS-37)

Not every change to what lands in a column is a schema change. When
[RS-37](conformance-semantics.md) made `decimal` arithmetic exact on node and
python (M-T5.22 — the other three backends already computed it exactly), the
column type did not move, so phase ⑨ derives **no migration** and none is
needed. What moved is the *value* those two backends compute and then write: a
`derived x: decimal = a + b`, or an operation's `total := total + x`, now stores
`0.3` where it stored `0.30000000000000004`.

**Historical rows are not rewritten.** A row node or python persisted before the
change keeps its binary-float value, so an unchanged input can read back
`0.30000000000000004` from an old row and `0.3` from a new one — and a
`find … where` equality against a stored computed value can match one and miss
the other. A stored `derived` column can be brought into line by re-saving the
row through the regenerated backend (a save recomputes every `derived` from the
row's own fields) or by a one-off `UPDATE … SET x = <the same expression in
SQL>` — Postgres `numeric` arithmetic is exact, so the SQL answer is the new
answer. A value an OPERATION wrote cannot be recomputed that way — the inputs it
was computed from are gone — so it keeps its old spelling unless the
deployment rounds it itself. Loom emits no backfill for either: it has no record
of which stored values were computed rather than entered.

## A column type that moved without a migration — elixir `datetime` (RS-38)

[RS-38](conformance-semantics.md) (wave C5 moment 5b, ledger `F2-W-06`) moved
the Phoenix backend's declared `datetime` columns from `:utc_datetime` — Ecto's
`timestamp(0)`, SECOND precision — to `timestamptz`, the microsecond column the
other four backends already used, read through the `<App>.Datetime` Ecto type
(milliseconds on the wire). The MigrationsIR did not change: the column is still
a `datetime`, and phase ⑨ derives **no** migration step for it. What changed is
how the elixir migration emitter *renders* that column type, so:

- **A fresh database** gets `timestamptz` from the initial migration, and a
  written fraction round-trips.
- **A database created before the change** keeps its `timestamp(0)` columns —
  its initial migration already ran and Ecto does not re-run it. The regenerated
  app still boots and still reads, but Postgres ROUNDS a sub-second value to the
  second on write (`.999` becomes the next second), so the stored value can
  disagree with what the request carried. Alter the columns once:

  ```sql
  ALTER TABLE <schema>.<table>
    ALTER COLUMN <column> TYPE timestamptz USING <column> AT TIME ZONE 'UTC';
  ```

  for every declared `datetime` column (the stamped `created_at` / `updated_at`
  of a `timestamped` aggregate included), the `at` of `audit_records` and
  `provenance_records`, and the event-log `occurred_at`. Loom
  emits no such step: a type change that does not move the IR is invisible to
  the diff that would have to produce it — the same limit the RS-37 note above
  records for values.

## Relationship to the derived artifacts and the OpenAPI document

Two change records sit side by side and are easy to conflate:

- **`migrations/`** (beside the `.ddd`, committed) *is* the migration history —
  every recorded generation's steps and the schema it leaves; the next
  `migrate add` diffs against its head.
- **`contracts/<deployable>.openapi.json`** is the OpenAPI rendering of the declared
  contract records — every exposed aggregate's response record and every request
  record — the network contract, not the database schema. Both are
  diffable change detectors, but they describe different surfaces (the JSON over the
  wire vs. the tables on disk).

`ddd diff <file.ddd> [--baseline <old.ddd> | --git <ref>]` reads both at once and
classifies each change: a wire change that moves the contract under an existing
client is `breaking-for-clients`; a migration the destructive gate above refuses
(including a reshape) is `breaking-for-data`. That verdict comes from the gate
itself, through `buildMigrations`' `destructiveRefusals` sink, which records every
refusing module and derives it as under `--allow-destructive` instead of throwing
on the first. Everything else is `compatible`. A rename declared in a `migration`
block is one rename on both sides: a compatible `RENAME COLUMN`, and a single
`property-renamed` wire change, which is still breaking for clients. With no flag
the committed chain is the schema baseline and the wire is not compared. The
command exits `1` on a breaking change and `2` when it finds none but did not
compare the wire; see [`tools.md`](tools.md) § `diff`.

See [`loom-artifacts.md`](loom-artifacts.md) for the full set of derived artifacts and
[`technical.md`](technical.md) § Phase ⑨ for the orchestration walk-through.
