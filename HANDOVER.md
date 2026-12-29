# Handover: #8825 piece 2, tenant on every row (SCHEMA-3)
Branch `claude/8825-schema` @ `ee3d46d26`, pushed; main merged up to `064882e77`.
Piece 2 is finished. No PR was opened. Not part of it: #8682, #8923, the rewrite pass over all models, row-level security.

## Done
1. **Tenant compares.** A compare is one plan fact (`src/ir/plan/tenant-compare.ts`), rewritten once before emission
   (`absent-claims.ts`), and false when either side has no tenant. `tenant-compare-census` and `tenant-statement-census`
   refuse a bypass. Rule in `docs/tenancy.md` and `docs/auth.md`: "A missing claim never grants anything."
2. **Leak sweep.** Knows a signed-in caller without a tenant claim, a malformed claim, and rows with no tenant; three new plants.
3. **Unit failures of the last handover.** Fixed.
4. **Document reads** ask for the tenant in SQL on both adapters; `ignoring tenantOwned` does not. No tenant is stored as NULL.
   A row whose tenant is unknown is refused.
5. **#8690 merged.** `child-rows.ts` is main's; its rows, reads, deletes and conflict keys name the tenant on both adapters.

6. **Conformance gate.** The "tenant from the body" probe sends the row's own field (`tenant`), and on the registry an
   ordinary caller seeds the row. **Tenant facts are keyed `<Context>.<Aggregate>`**, following main's declaration-home rule.

## Checks after the last merge of main (`4692fd93c`; the commit after it changes one test script)
| Check | Result |
|---|---|
| Unit suite on `ee3d46d26`, in two halves | 63,186 passed, 0 failed |
| Corpus boots, the 96 cases the merge touched | Drizzle 90 compared, 1116 passed; MikroORM 75 compared, 702 passed: 0 divergences |
| Conformance exit gate; schema load | exit 0; 480 of 480 |
| Push-hook typecheck and censuses | pass |

`namesake-events` was red in that Drizzle run (a test script read the old column name). It is fixed and passes 8 of 8 on Drizzle alone.
MikroORM also has 15 declared expected failures (#6867). Leak sweep on `ab544ba10`: 47 and 40 apps, exit 0, only declared findings.

## Checks before the last two merges of main, not repeated in full after them
| Check | Result |
|---|---|
| Full corpus boots | Drizzle 448 cases; MikroORM 410 cases: 0 failed, 0 divergences, after fixes and reruns |
| Full leak sweep | Drizzle 157 apps, MikroORM 135: only declared findings, every planted defect caught |
| Schema load, with the Postgres refusal of a child row that names another tenant | 474 of 474 |
| Migration evolution | 20 of 20 |
| Node tenancy e2e: isolation, hierarchy (both adapters), org context | pass |
| Strict compile of the generated corpus | 472 of 472 |

The full leak sweep also ran before `dda82cc96`, a small fix to workflow instances that have no tenant.
Mutations shown red: the claims removed, the body rule removed, the root write's tenant, the document read's tenant, and in the
new `child-rows.ts` writer the tenant of a delete and of a conflict key, on both adapters (the delete and the key, each).

## Not run
- The whole shared-schema (Elixir) leg: 6 tenancy cases ran (74 passed, 0 failed, 3 skipped).
- Boots of the other frozen backends. Their schema is unchanged. Seven frozen-lock entries equal neither parent of an earlier
  merge: three join both sides, four differ only in the fingerprint of a by-id cache.

## Decisions to know when reviewing
- In a body `row.org != currentTenant` is the opposite of `==`, so it is true without a tenant. In a filter or gate neither
  admits: those pass only on a definite true.
- The absent-claim rule covers a read's own `where` and every optional claim, not only the tenant's.
- `tenant-child-rows` and `tenant-compare` are refused on the frozen backends (`frozenRefused`).
- `MAX_OPEN_GAPS` is 13: a gap was drained.

## Not checked (from the last handover)
Child tables of a base whose subtypes differ in tenancy; making an existing aggregate `tenantOwned` (NOT NULL, no backfill;
no upgrade path is wanted before v1).

## Traps
- New models on main often type the claim `tenantId: string`; it must be `<Registry> id`.
- main moves hourly: merge right before landing, then rerun the censuses and re-mint the frozen lock if it conflicts.
- Commit and push in separate shell calls: the push hook reads HEAD before the call runs.
- `src/` must not change while a suite runs: the CLI refuses a stale build.
- Start dockerd before the corpus. Raw SQL in harness scripts needs `tenant_id` on child rows.
- `claude/8063-shared-names` (#8063, #9022) also changes `migrations-builder.ts` and `stored-events.ts`: expect a conflict. There a
  value object or enum name written into a string goes through `bareValueName` (`src/ir/util/renamed-declarations.ts`).
- Goldens of by-id cache cases hold a fingerprint that changes with the rules; recapture those only for that.
