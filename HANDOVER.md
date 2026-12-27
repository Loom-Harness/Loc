# Handover: ARCHB10 (columns and schema, #8825 lane A, #8878, #8873)

Written 27 December 2026, 22:40 UTC. Nothing of mine is running, nothing is unpushed that is still needed.

## Branches

| Work | Branch | Head | State |
|---|---|---|---|
| Lane A step 1: one function names a column (no output change) | `claude/8825-column-names` | `bad6e4ca8c` | on train R; ARCHC cleared `00ee0d40fc`; FIX1 has the head for the train after R |
| `has sharing(partners:)`: grantee `partner` | `claude/8825-share-partner` | `1aa6127f09` | on train R; ARCHB4 builds on it; contained in step 2 |
| Lane A step 2 (`<name>_id`) and #8878 (one `schema:`, no `tablePrefix:`) | `claude/8825-reference-columns` | `6cd441b873` | ARCHLEAD's go given; ARCHC's last case fixed, clearance pending |
| #8873: `storedColumns` in `src/ir/plan/stored-columns.ts` | `claude/8873-stored-columns` | `9dfdd00906` | on step 2; no review yet; ARCHA2 stacks #8682 on it |
| #7878 last bridge | `claude/7878-step10-last-bridge` | `6d6df91907` | waits behind #8825 |

Order: step 1, step 2, #8873, child tables (below), one re-mint on main about 10 January.

## Proven

Step 1: 123,642 generated files identical to train R's on both adapters; all censuses and the frozen lock pass.

Step 2, before train R was merged in: Drizzle 4,021 boot checks and 429 goldens; MikroORM only the tracked
failures (#6867, #7118); conformance 16,702; schema load 444; migration evolution 17; node tenancy (4 suites),
runtime role, channels; Elixir shared schema 56. Leak sweeps: only the known findings.
Step 2 with train R: every unit folder except conformance ran once. All failures fixed and rerun green;
one failure in `openapi-component-uniqueness-census` was a timeout under load and passes alone. Migration-chain gate
on Postgres passes with the reference changes. The frozen lock moves by three entries, all from the `partner` rename
(minted with train R in; not rerun after the last six commits).

#8873: 906 models, both adapters: output equals step 2's except the extended fixture `list-plus-item`. Its census
(`stored-columns-census`) fails when a leaf is renamed in any of the three readers, and when either bug fix below is reverted.
It fixes #8968 and #8969. Affected unit tests pass; the full unit suite has not run on this branch.

## Next steps

1. Train R (#8959, `claude/train-arch-r`) lands on main. Then merge main into step 1, step 2 and #8873 in that order.
   Merging main (`385be40738`) before R lands gives ten conflicts that belong to R; leave those to the train.
2. Repeat on the merged head: boots on both adapters, both leak sweeps (the sweep itself changed), conformance, frozen lock.
3. ARCHC's clearance of step 2, then send FIX1's successor the head. ARCHC reads #8873 after that.
4. `tenant_id` on part, value-list and join tables, NOT NULL, stamped from the owner, with a foreign key
   `(tenant_id, owner_id)` to the owner's `(tenant_id, id)` (#8824's table). Frozen backends keep today's shape. Use ARCHB4's plan
   fact for the three table classes; ARCHB4 sends its signature. No classification of your own.
   A part's key columns come from a fact ARCHA2 adds with #8682 (a list of owner keys plus `contained_as`); add the tenant there.
5. After #8825: last bridge (#7878), then shrink the ambient readers and update comment 8029173526 on #7878.

## For the pull requests

- Step 2: `Fixes #8878`, `Fixes #8934`. Not `Fixes #4551`: `loom.audit-store-persistence-unsupported` still hangs on it.
- Step 2: say in one line that two comments in `behavioral-e2e-elixir.yml` (lines 241 and 370, "node-owned") are out of date until
  the coordinator's bundle of workflow edits. The shared-schema leg takes its tables from python now.
- #8873: `Fixes #8873`, `Fixes #8968`, `Fixes #8969`. The mutation results are above.
- No upgrade path before v1, so no upgrade lines.

## Traps

- `columnOf` outside `withColumnNaming` throws: the naming is a fact of the deployable that owns the tables. A unit test that calls
  an emitter or `schemaFromModule` opens a scope; `test/_helpers/live-schema.ts` does it for schemas.
- A test that fails after a merge with `cust` where `cust_id` is expected is a new test on main; the rule is right.
- `column-names-census` lists every other use of `snake(…)`; a new route or file name needs a line there.
- MikroORM derives its own column names; `givenColumn` writes `fieldName` where they differ.
- `withReferenceRenames` pairs `x` with `x_id`. `guid` to an `unchecked` reference stays a drop and an add, refused without the flag.
- Do not edit `src/` while CLI tests run: the CLI refuses a stale build and the failures look real. Run `npx tsc -b` first.
- LANG1's #5811 renames `datasource` files to `resource`; it lands with the #8825 train, and #8825 rebases on it.
- The frozen-lock files can conflict on every merge: take main's file, then re-mint with `LOOM_FROZEN_OUTPUT_UPDATE=1` and check
  that only the three `partner` models move.

## Issues filed

#8917 (remove the `homeOrg` caller-copy step), #8934 (fixed by step 2), #8968 and #8969 (fixed by #8873), #8981 (a declared rename
is ignored while the old column stays in the model; also on main).
