# The tenant floor enforced in the database: solution design

Design study of 26 December 2026 against `origin/main`. Evidence comes from the emitters, the plan modules, node output generated from twelve corpus fixtures and one trial on PGlite. Nothing is built. Sizes are estimates.

The owner's direction: the generated mechanisms and the core may change to fit the design; no quirks are kept to save work.

## What it is

Every Postgres table that holds a tenant's rows has the tenant in an ordinary column, and carries one row-level-security policy. The backend opens each request's transaction with the tenant set. The connection that serves requests has no way to lift the policy. The generated filters stay: they are what answers 404, 403 and 422. No language is added, and a model without tenancy generates none of this.

```ddd
context Billing has handlers, multitenancy {
  aggregate Invoice is optimisticallyConcurrent has crud {
    number: string
    lines: Line[]
    entity Line { sku: string  qty: int }
  }
}
```

```sql
-- schema: the tenant is a typed column on the root and on its part
CREATE TABLE billing.invoices      (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, number text NOT NULL, …,
                                    UNIQUE (tenant_id, id));
CREATE TABLE billing.invoice_lines (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, invoice_id uuid NOT NULL, …,
                                    FOREIGN KEY (tenant_id, invoice_id) REFERENCES billing.invoices (tenant_id, id) ON DELETE CASCADE);

-- the same policy text on every tenant table, applied by the migrator after each migrate
ALTER TABLE billing.invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY loom_floor ON billing.invoices
  USING      (tenant_id = current_setting('loom.tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('loom.tenant', true)::uuid);
```

```ts
// node: where the request's unit of work opens its transaction
await tx.execute(sql`select set_config('loom.tenant', ${caller.operatingTenant}, true)`);
```

## Naming

The column is `tenant_id`, the name mature multi-tenant systems use. The language field is `tenant: <Registry> id`.

That choice points at a wider inconsistency. Generated schemas today name an author's reference by the bare field (`invoice`, `plan`, `doc`, `user`, `erasure`), while every reference the generator adds itself ends in `_id` (`tenant_id`, `order_id` on part and join tables, `target_id`, `subject_id`, `command_id`, `correlation_id`). The bare form also produces a column called `"user"`, a reserved word in Postgres that must be quoted in every query.

Rails, Django, Ecto, Entity Framework and JPA all name a foreign-key column `<name>_id`. The recommendation is to follow them for every reference, in the same landing that already re-mints every schema:

| | Language (unchanged style) | Column today | Column aligned |
|---|---|---|---|
| Author's reference | `invoice: Invoice id` | `invoice` | `invoice_id` |
| Author's reference written with the suffix | `customerId: Customer id` | `customer_id` | `customer_id` |
| The caller's id on a membership or share | `user` | `"user"` | `user_id` |
| The tenant | `tenant: Org id` | `tenant_id` (text) | `tenant_id` (the registry's id type) |
| Outbox, uploads | | `tenant` | `tenant_id` |

Rule: a column that holds the id of another row is the field's name in snake case, without a trailing `Id`, plus `_id`. The language keeps naming a reference for the thing it points to, as Django and Prisma do. The wire is not changed by this design.

To verify in landing 1: whether the frozen backends take column names from the shared derivation (then this flows through mechanically, proved by their wire goldens) or spell them themselves (then the aligned names are a capability of the live backend, like the rest of the aligned schema).

## Part 1: align the schema

| Today | Aligned | Why |
|---|---|---|
| `tenant_id TEXT`, from the prelude field `tenantId: string`; compared with the registry's `uuid` id through casts (`orgs.id::text = m.tenant_id`, `lower(tenant_id::text) = lower($1::text)`) | `tenant_id` has the type of the registry's id. A tenant-owned aggregate needs a tenancy (`loom.tenant-owned-without-tenancy`) and every tenant source carries the tenant id, so the value is always a registry id. | One type, no casts; a malformed tenant claim is refused at sign-in instead of matching nothing |
| Part, value-collection and join tables have no tenant column | They carry `tenant_id`, stamped from the owner, with a composite foreign key `(tenant_id, owner_id)` to the owner's `(tenant_id, id)` | The database itself guarantees a child row is in its owner's tenant |
| Document-shaped aggregates keep the tenant inside the JSON and are filtered in the app after the read | A `tenant_id` column beside `data`; the JSON does not repeat it | Filtered in SQL like every other shape |
| Workflow instances use `''` for "no tenant" and `'?'` for "unknown" | `NULL` means "belongs to no tenant", everywhere. The key becomes a unique index with `NULLS NOT DISTINCT`. Adding tenancy to a table with rows needs a backfill in the migration, or the change is refused as breaking for data. | No sentinel values; an unknown tenant cannot exist |
| Folded projections read `tenant_id IN ('', tenant)` | `tenant_id IS NULL OR tenant_id = tenant` | Same rule as above |
| The idempotency store keeps response bodies with no tenant column | It carries `tenant_id` | It holds tenant data, and the purge job can then remove it |
| A save's `UPDATE` / `DELETE` is `WHERE id AND row_version` | They include `tenant_id` | The app layer checks the write itself, not only the load before it |

With this, a table is in exactly one of three classes, and the plan fact behind the tenant purge (`tenantPurge`, `src/ir/plan/ops-jobs.ts`) states it for every table:

| Class | Column | Policy |
|---|---|---|
| Tenant data | `tenant_id NOT NULL` | `tenant_id = current tenant` |
| Mixed (event log, outbox, uploads, audit records, workflow instances and folds of tenant-less events) | `tenant_id` nullable; `NULL` = no tenant | `tenant_id IS NULL OR tenant_id = current tenant` |
| Shared data and machinery with no tenant data (rate limits, timers, ledgers) | none | none |

The purge job no longer walks foreign keys or reads JSON: it deletes by `tenant_id`.

## Part 2: align the transactions and the connections

| Today | Aligned |
|---|---|
| No transaction per request. A read is single statements on the pool; a list is two statements that may use two connections. About six emitters open transactions. | One unit of work per request is one transaction, read-only for a read. It is the only place a transaction opens, and it sets the tenant there, transaction-local. |
| `with currentTenant = x { … }` swaps the caller inside the running transaction | Unchanged in the source; the unit of work re-sets the tenant on entry and on exit |
| System work (relay, switch gate, invite binding, access record, per-tenant loop, cleanup) runs on the request pool under `systemScope(why)` | It runs on a platform pool with its own database role, which the policies do not bind. The runtime role cannot lift a policy. |
| `ignoring tenantOwned` drops a predicate in the app | The read runs on the platform connection, as the visible, audited widening it is |
| MikroORM connects as the table owner | It connects as the runtime role |
| A service whose runtime role owns the tables boots normally | It refuses to start when tenancy tables exist and its role would bypass the policies |

One semantic change follows: an `ignoring tenantOwned` read does not see rows the same request has written and not yet committed.

## Part 3: the policies

- Applied as desired state after each migrate, from a generated `migrations/row-security.json`, the way the runtime role's grants are applied today. They are a pure function of the schema, so they are not entries of the migration chain.
- `/ready` reports a tenant table without its policy.
- A statement the database refuses is a bug in generated code: 500 and `row_security_refused` in the log.

### The designed crossings

Seventeen mechanisms reach a row outside the caller's operating tenant. After the alignment they fall into four groups:

| Group | Mechanisms | Answer |
|---|---|---|
| Changes the tenant | `with currentTenant`, delivery of a shared row's events, reactors in the event's tenant, history actors of a viewed row | The unit of work sets that tenant |
| Platform work | Switch gate, closed-tenant check, invite binding, access record, per-tenant loop, relay, inbox, timers, upload cleanup, `ignoring tenantOwned`, seeds, operator jobs | Platform connection |
| Shares | `has sharing`, partner shares, hand-written share rules | The host table's policy adds "or a share row points at this row"; the share table's policy adds "or addressed to the caller". Both come from the proof the compiler already makes for every share rule (`shareProof`). |
| By the caller's identity | `GET /me/memberships`, registry visibility through membership | The membership table's policy adds "or the row's `user` is the caller", with the caller's id set beside the tenant |

The registry table has no policy: its visibility depends on role and permission arms that stay in the app. Reach, deny, gates and masks stay in the app as well.

A policy may be coarser than the filter (it ignores a revoked share or a missing partner link); it never refuses what the visibility law admits.

## What it proves

On the request connection, no statement reads or changes a row of another tenant unless a share row grants it, whatever the generated code or a hand-written handler does. It does not cover a table the plan never marks as tenant data, a widening written in the source (`ignoring tenantOwned`, `with currentTenant = <a request value>`), or the platform connection.

## Tests

1. The behaviour corpus, the conformance gate and the attack sweep run with policies on: a legal read the policies break fails a wire golden.
2. The planted-leak proof (`test/conformance/planted-leaks.ts`) runs with policies on: a dropped tenant filter must be stopped by the database.
3. The same runs with policies off keep proving the filters.
4. A census: every table has one of the three classes, decided in one plan fact.
5. The fast tiers run on PGlite as a superuser today; they switch to a plain role after migrating. Trial: with no tenant set no row is returned, with a tenant its row, and a write for another tenant is refused.

## Frozen targets

The schema comes from one shared derivation, and a frozen backend cannot be given new rendering (stamping a child's tenant). So the aligned schema is a capability the live backend has and a frozen backend lacks, stated as a target fact; a frozen backend keeps today's schema until it returns. A returning backend then implements one contract: open the request's transaction with the tenant set, use the platform connection for platform work.

## Size and order

Three landings, each one train and one entry in the merge queue. The pull-request counts are pieces of work at this project's usual grain, not CI runs: train members are drafts and cost almost no CI.

| Landing | Content | Pieces inside | Who |
|---|---|---|---|
| 1. Schema | Reference columns named `<name>_id`, the type of the tenant column, the column on child and document tables, `NULL` for no tenant, the idempotency store, the simpler purge | 30–45 | One lead session for the prelude, the migrations builder and the repository builders; the rewrite of the 149 models, the goldens and the docs is mechanical and suits a smaller model |
| 2. Transactions and connections | One unit of work per request, writes carry the tenant, platform role and pool, `ignoring` reads on it, MikroORM on the runtime role, boot guard | 18–32 | Design-heavy; continues the architecture trains |
| 3. Policies | Manifest, migrator step, readiness check, the test runs, documentation, promise P-1's second proof | 12–18 | Mostly mechanical once 1 and 2 are in |

Why landing 1 must be one change: every step in it alters the schema of every tenant model, so every migration snapshot, wire golden and the frozen-output lock is re-minted. Done once, that is one re-mint and one queue entry; done in thirty small pull requests it is thirty re-mints that conflict with each other.

Three to four weeks for one lane; confidence medium-low. Landings 1 and 2 change schemas and generated output, so they belong before the `version 1` cut. Landing 3 adds no schema and can follow.

## Open decisions

1. `tenant_id` typed as the registry's id (recommended) or kept as text.
2. The semantic change for `ignoring tenantOwned` reads.
3. Whether A to D enter `version 1`.
4. The registry stays with the app (recommended).
5. Whether every reference column takes the `_id` form in landing 1 (recommended), or only the tenant column.
