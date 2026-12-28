# Handover: #8825, the joined schema branch

Branch `claude/8825-schema` @ `f0af6ffe02`, pushed. Every later piece builds on it.
Plan fact and table classes: https://github.com/Loom-Harness/Loc/issues/8825#issuecomment-8143164728

## What it holds

- main @ `f4d725274` (after train v13), merged in, no rebase
- `claude/8825-reference-columns` @ `6cd441b873`: Fixes #8878 #8934
- `claude/8873-stored-columns` @ `9dfdd00906`: Fixes #8873 #8968 #8969
- `claude/8825-tenant-capability` @ `0350ac1e18`
- `claude/7062-decimal-size` @ `c7a7f6b758`: #7062
- `claude/8825-column-names` @ `bad6e4ca8c` (an ancestor)

New in this piece:

- `src/ir/plan/tenant-tables.ts`: every table is `tenant` (NOT NULL), `mixed` (nullable) or
  `none`. The census is `test/system/tenant-tables-census.test.ts`.
- A typed `tenant_id` (uuid) on the event log, workflow instances, folds, outbox, uploads,
  idempotency store, and beside a document's `data`.
- Workflow instances and their streams store NULL for "no tenant"; both text constants are gone.
  A row whose tenant is unknown is refused, never read as shared (`workflow-tenancy` test).
- An instance table under a tenancy has no primary key. It has a unique index `<table>_key`
  on `(tenant_id, key)`, NULLS NOT DISTINCT.
- Column names come from `columnOf`: live backends name a reference `<field>_id`, frozen ones
  keep the field's name. Frozen backends keep their schema.

## Proven on `f0af6ffe02`

- tsc, lint, test typecheck, and the pre-push checks on the merged tree.
- Unit suite: one full run on the merge (79 files failed: most from a stale build, the rest
  from fixtures and lists), then reruns of the failed files until all passed. There was no
  second full run after the last fixes, which touch only tests, fixtures and lists.
- Drizzle corpus: 4409 passed, 0 failed, 38 skipped; 449 cases against the goldens, 0 divergences.
- MikroORM corpus: 2780 passed, 0 failed, 29 skipped, 38 expected failures; 402 cases compared,
  0 divergences.

## Proven earlier, not rerun since the merge with main

- Migration evolution on Postgres: 18 of 20, then the two failures (released key, context
  split) fixed and passing. This includes the instance-tenant gate.
- Mutations: an upload column typed `text` turns the census red; removing `storedRowsMeet`
  turns `workflow-tenancy` and the instance-tenant gate red.

## Not run

Leak sweeps, tenancy e2e, schema load, the shared-schema (Elixir) leg, compiling the generated
corpus, booting any frozen backend.

The frozen lock was re-minted. Against main, 247 inputs change only by #7062's two messages,
and 11 others change because their source model changed.

## Left for later pieces

1. `tenant_id` on child, value-list and join tables. The plan fact gives the class and the
   parent table.
2. Saves and deletes that carry the tenant; the purge over the child tables.
3. The SQL filter for document reads.
4. NULL for "no tenant" outside workflow instances and their streams.
5. The rewrite pass over all models.
6. #8682.

Smaller: #8981 is open, and two comments in `behavioral-e2e-elixir.yml` are stale (workflow
files were outside this piece). In a model without a tenancy the runtime tables keep the
nullable column. `audit_records.operating_tenant` exists only on frozen backends and stays text.

## Traps

- main keeps adding models with `tenantId: string`. After each merge, parse every `.ddd` and
  look for `loom.tenancy-claim-type-mismatch`. `test/behavioral/public-routes.ddd` was one that
  only the typing differential reached. Seed rows name the field `tenant`, not `tenantId`.
- A changed inline model gets a new hash, so its file in
  `test/system/typing-differential.allowance/` must be renamed.
- Harness scripts with raw SQL (`test/behavioral/*.mjs`, `test/e2e/support/*-gate.ts`) name
  columns by hand. No type check finds them.
- The tenant census sees only tables some model reaches. Uploads and lineage are reached by an
  inline model in the test.
- Do not edit `src/` during a unit or corpus run: the CLI then refuses the stale build and
  dozens of CLI tests fail. Use a second worktree for mutations.
- MikroORM refuses a tenant's event-sourced aggregate (#4686), so `es-tenant-mixed-log` runs
  on Drizzle only.
- `test/cli/advisory-surfaces.test.ts` has a 30 s limit and times out on a loaded machine; it
  passes alone.
- Times here: unit suite 90 min, Drizzle corpus in 3 shards about 35 min.
