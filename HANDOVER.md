# Handover: #8825, tenant on child rows (SCHEMA-2)
Branch `claude/8825-schema` @ `d5a779073`, pushed; main merged up to `94252671f` (train v13, bug train 12, #9001).

## Done
- Part, value-list and join tables of tenant data: `tenant_id` NOT NULL, owner key `(tenant_id, owner_id)` to
  `(tenant_id, id)` (`FKShape.tenantColumn`; `withRowTenant`, `keyOwnersByTenant` in `migrations-builder.ts`).
- Both adapters stamp it from the root. Every WHERE of a save or remove names the tenant, for all saving shapes; a part's conflict
  key is `(tenant_id, id)`. The helpers are in `row-tenant.ts`; the plan fact is `rowTenantField` in `tenant-tables.ts`.
- The purge deletes every table by its own `tenant_id`; the walk over owner keys is gone.
- `loom.column-name-collision` covers a part field or list member stored in `tenant_id`.
- Drizzle declares the unique `(tenant_id, id)` index. The census checks the owner key. `docs/tenancy.md`.
- Corpus case `tenant-child-rows`, with its golden.

## Proven, before the two merges with main unless noted
- On the pushed head: tsc, test typecheck, the push hook's censuses, and the frozen lock (re-minted: every entry equals one parent).
- `tenant-child-rows` boots on Drizzle and MikroORM, 0 divergences.
- After the first merge, `tenant-child-rows` booted again on MikroORM only.
- 36 test files: 31 passed, 5 failed; those 5 were fixed and pass. The 31 were not rerun after the fixes.
- Mutation: leaving the tenant out of the owner key turns the tenant-tables census red.
- By hand in psql on Postgres: a parcel with another tenant than its order is refused by the key; with its own it is accepted.

Changed expectations, please review: `tenant-index.test.ts` and `schema-index-parity.test.ts` expected a non-unique index, and
none where `unique (tenant)` is declared. Now it is unique and always there, because a child's key points at it.

## Unit suite after the first merge
Stopped after an hour, unfinished: 12 failing tests in 10 files. Four are fixed. Still open:
- For `tenant-child-rows`: `authz-gate-census` (2), `api-caller-census`, `expected-failures` (2: a golden or a declared exception per
  frozen backend). Dropping `has crud` from its Org and Truck shortens these lists.
- Not looked into: `typing-differential`, `ref-admission-census`, `node-api-unit-import-census`.

## Not done
0. A tenant compare is false without a tenant. Do this first; ask the coordinator for the details and the plan. Not started.
1. The SQL filter for document reads. Reads still load every row and filter in the app: `repository-document-builder.ts`
   (`findById`, `findManyByIds`, `findAll`, `documentFindMethod`, `documentRunMethods`) and `emit/mikroorm-document.ts`. The column
   is on the row. A read with `ignoring tenantOwned` must not get the filter.
2. NULL for "no tenant" outside workflow instances.
3. The Postgres refusal as a test in the repo (`test/e2e/schema-load.test.ts` already loads the DDL).
4. Mutation tests for the save WHEREs and the purge.
5. Not run: the full corpus on either adapter, the full unit suite, both leak sweeps, tenancy e2e, schema load, migration
   evolution, the shared-schema leg, the strict compile of the generated corpus.
6. Not checked: child tables of a base whose subtypes differ in tenancy, and making an existing aggregate `tenantOwned` (its child
   tables gain a NOT NULL column with no backfill).

## Merging #8690 (`child-rows.ts`)
- Take its `child-rows.ts` and drop this branch's `syncContain` / `containSaveLines` edits.
- Add `childTenantEntry(agg)` to `listRows` and the join rows, and `childTenantProjection(agg)` to both `partRow`s.
- Wrap `stored` and `remove` in `childWhere` (MikroORM: `mikroChildTenant`); use `conflictKey` in `write` (MikroORM:
  `onConflictFields`).
- `rowPred` in `saveTxBody` and the `#delete` signatures stay as they are here.

## Traps
- main moves hourly and the push hook refuses a conflict: merge main right before a push, then re-mint the frozen lock if it conflicts.
- Drizzle's `.where(a, b)` silently ignores `b`; join conditions with `and`.
- `#delete` takes the tenant after the id; `removeMethod` in `marked-rows.ts` passes it.
- A corpus fixture says `platform: __PLATFORM__`, so the CLI needs it replaced first.
- `npm ci` in `test/behavioral` before a boot. Keep a Postgres data directory out of the scratchpad: its permissions get reset.
