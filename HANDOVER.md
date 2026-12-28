# Handover: ARCHB4 (architecture builder), 28 December 2026

## Branches
| Work | Branch @ head | State |
|---|---|---|
| #8825 lane B, step 2 (the row's tenant is `tenant: <Registry> id`) | `claude/8825-tenant-capability` @ 0350ac1e18ef8069094811bb9c55fabfdc9c5276 | Pushed, no PR. Step 2 is complete. Needs a read by ARCHLEAD and an attack by someone new (ARCHC has ended). Contains main up to train R (#8959) and lane A's `claude/8825-reference-columns` @ 14767083b5 |
| #8866 rule closure | `claude/8866-rule-closure` @ 9de67ef6b7 | Cleared by ARCHLEAD at 999ad92ad7; main merged since (2,341 affected tests pass; the same 19 lock entries differ as before). Its train needs the `run-frozen` label |

## Step 2: what it does
- `is tenantOwned` declares `tenant: <Registry> id unchecked internal`, column `tenant_id` with the id's type. The capability makes a row tenant data, never the field's name (`src/ir/util/tenant-field.ts`, `tenant-capability.ts`).
- The claim is typed `<Registry> id` or `<Registry> id?`. `loom.tenancy-claim-type-mismatch` refuses any other type, `loom.tenancy-claim-shared` is an error, `loom.tenant-owned-claim-type` is gone.
- An id compares with an id, a well-formed id literal and `null`; any other text is `loom.compare-type-mismatch`.
- Frozen backends emit from a rewritten model with `tenantId: string` (`src/system/frozen-tenant-view.ts`).
- With several tenancies, a deployable's principal drops the claims typed by another tenancy's rows (`viewOf` in `tenancy-view.ts`).
- The built-in records (audit entry, access record, dead letter) have an optional tenant. Found on the way: an audited change to shared data by a caller with no tenant answered 500. The corpus case `shared-audit-no-tenant` holds it.

- An author's own `tenant` field on tenant data is refused, in subtypes too (`loom.tenant-field-collision`).
- Three bugs found and fixed: a workflow's stream in a log shared with a tenant-owned aggregate read the tenant under the wrong name (case `es-tenant-mixed-log`); unfolding `is tenantOwned` wrote `tenant: string`; the `<H>EraseDue` event typed its tenant `string`.
- The leak sweep fills a reference by its target when the name doesn't say it (`misleadingReferences` in `sweep-facts.ts`).

## Proven
- Unit: all 2,703 files ran, in chunks: about 2,050 before the unfold and sweep commit (9c6d9e04d9), 646 after it, those it touches included. Each failure was fixed and its file rerun green. `prequeue --quick` passes on this head (all 137 censuses), and so do tsc, test-typecheck and lint.
- Booted, Drizzle, whole corpus: 4,362 passed, 0 failed, 38 skipped, before the last two fixes; the membership, tenant and audit cases they touch were rerun on the final code and pass.
- Booted, MikroORM with Postgres, whole corpus: 2,753 passed, 0 failed, 37 tracked failures. One case errored for lack of a tracked-failure row (`shared-audit-no-tenant`, #7261); it has one now.
- Leak sweeps, both adapters: no undeclared finding. One new declared one: `shared-audit-no-tenant`, a stored copy in the history of data outside tenancy (described in `docs/tenancy.md`).
- Frozen output: 64 of 75 tenant inputs are byte-identical; 11 are re-locked: 5 `with sharing` (the lookup's name and refusal text follow the field), 4 with changed inputs, 2 that typed their claim `guid`.
- New rules were proved by breaking the code: the refusal, the mixed event log, the id literal rule, the by-hand field, the view's claims, the references of an entry.

## Not proven
- Not run: the tenancy e2e legs (`LOOM_TENANCY_E2E=1`) and the browser legs, `membership-form-ui` among them.
- The not-reached lists of `change-audited`, `erase-closed-tenant`, `extern-caller`, `membership-second-database` and `principal-copy` don't match the sweep. They are stale on main too, so they are left alone here.

## Next steps
1. A read by ARCHLEAD and an attack on step 2.
2. Two cautions from ARCHC: `guarded` (one `tenantField` per statement) and `eventLogTenantMetadata` (first stream) assume one name; runtime rows still spell `tenantId` (`RUNTIME_ROW_TENANT`) and must agree within one emission.
3. Still open in the docs: `migrations.md` (workflow instances in flight, "start with a fresh database"), and in `target-language.md` the rows for `NULL` = no tenant and `__outbox.tenant_id` (#6235, comment 8121434043). They go with steps 3 to 5 below.
4. CODEMOD has been told that its script ran on this branch (commit 6ad97b25f6). Files that needed hands: the row-rule fixtures, two-tenancies, block-bindings, org-context, tenant-closed, tenant-with, and tests that build models inline.

Order of the rest, accepted by ARCHLEAD (the owner wants the full version in v1):
1. A plan fact with a census that puts every table in one of three classes: tenant data, mixed, no tenant. Send its signature to lane A (child tables) before building on it.
2. The typed column everywhere: event log, instances, folds, outbox and uploads (`tenant_id`), idempotency store, and a column beside a document's `data`.
3. Saves and deletes carry `tenant_id`; the purge deletes by it. This one can go to a second session: decide by 5 January.
4. `NULL` means no tenant: `INSTANCE_NO_TENANT` / `INSTANCE_UNKNOWN_TENANT` go, unique keys become `NULLS NOT DISTINCT`.

Re-mint is planned for about 10 January. Owner: nobody needs an upgrade path before v1, so no migration steps or upgrade notes.

## Reviews
- #8918, `claude/8918-lineage-reads` (MASK1): cleared by me at 0cb292a52. The one later change, a lookup argument made required (bbf865846), I have read too.

## Traps
- `bin/cli.js` refuses a stale build: run `npx tsc -b` after any `biome --write`.
- One vitest run over hundreds of files uses over 6 GB and gets killed; run about 30 files at a time with `--maxWorkers=2`.
- Run a booted suite from a copy of the tree, or it breaks when you edit. Censuses that call `git ls-files` need a real worktree.
- A killed `run-mikroorm.mjs` leaves its server on port 8125, and every later case then fails with "port still in use".
- The harness principal's tenant is `…0000000000a1`. A fixture must not close that tenant, or its refusal probes pass for the wrong reason.
- Shards of `node-store-scopes` and similar censuses find tables by the field's name; a rename can blind them. Their mutation tests catch it, so run those.
