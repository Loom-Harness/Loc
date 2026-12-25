# Change B (#7878): where lane ARCHB0 stopped

Notes only; not for merging. Written 2026-12-25 on main df21f3e429.

## State
- Steps 2 and 8 (stores), #8199, #8080, #8322, #8197, #8381 and the file upload work went to main with train g. The lane has no other unmerged code.
- `claude/train-arch-g` was checked up to 9d43e8c338. The lane did not run a last complete round after pack 4 was added.
- Release note still needed: apps that store files run `ddd migrate add` once.
- The step 10 review is #7878 comment 8020831062; the owner's step 9 decisions are comment 7986072911.

## Left to do
1. #8361 (a file link lacks the tenant when the tenant comes from the path or a header), then #8356 if it is still open.
2. Step 5: first "tenant in use" into `src/ir/plan/` (readers: caller-scope `TenantInUse`, the files store's `tenantMember`, `openProjectionStore`; `scopeTenant` stays), then the query-time projection store. Ask FIX1 whether the `maskUnless` to `seenWhen` rename comes first.
3. Step 6: read `byIdLoadScope(body, ctx)` (`src/ir/plan/load-scope.ts`).
4. Step 7: outbox and send results. Check first: train g already held "The outbox store delivers stored events".
5. Checkpoint after step 8: the measured cost of steps 0-8 and the step 9 prototype go to the owner, who confirms steps 9-11 (#7878 comment 7966156742).
6. #7000 added an interim `kit/node/platform/request-transaction.ts` (AsyncLocalStorage and a Proxy). Steps 9 and 10 should delete it, not build on it.
7. Review ID7's `openTenants()` in the registry store (patch: #7704 comment 8025788959).

## Running the suites
- The booted runner's test token lives one hour (#8471): run drizzle as `LOOM_BH_SHARD=0/4` to `3/4`. MikroORM takes about 35 minutes whole.
- Compile sweep: 2 workers with a 4 GB heap. 3 workers with 2 GB lost one to an out-of-memory error.
