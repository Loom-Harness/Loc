# RELAY-1 handover (2026-12-29): land #9054

Branch `claude/relay-lanes`, head `ef97b31c0`, draft. `e3d3dc202` was reviewed ("land"); the one commit after it is not reviewed.
Coordinator: session_01EvP37FWE341sRCpTfaKYhK. Reviewer: session_01EvP37HYeSaDiGUsqmm6pG3.

## Steps left
1. Wait until the coordinator says #9037 (`claude/8825-schema`) is on main. Then merge `origin/main` once, using the table below.
2. Run the checks below, push once, then `gh api -X POST repos/Loom-Harness/Loc/pulls/9054/ccr/ready_for_review`.
3. When `pr-gate` is green on the head: `gh api -X PUT repos/Loom-Harness/Loc/pulls/9054/ccr/auto_merge -f merge_method=squash`; confirm with `git ls-remote origin | grep gh-readonly`.
4. Coordinator's rule: report only when merged. Keep review findings off GitHub (public repository). The body closes #6867 #9016 #8300 #8919 #7118.
5. Subscribe to #9054; only this old session is subscribed. `claude/relay-lanes-next` on the remote is mine and redundant.

## Decisions, with reasons
- One store for both adapters (`outbox-store-builder.ts`, `Spelling`): the two cannot drift apart. A listener enters the transaction that marks its row done (`Work.enter`); a write that survives a rollback is `Work.apart`, so `settled-writes.ts` is gone.
- Order is per consumer (one projection or workflow, all its events) and key, not per destination: with lanes, an `on` could overtake its `create`. `consumerDestinations` holds this.
- The pick compares `p.destination = any(case … array[…])`: 0.32 s on 50,000 blocked rows; a plain sibling subquery took 1.78 s, the old query 0.18 s.
- 8 lanes, 2 per destination, 1 for a channel or fold, pool size minus 2 but at least 1 (PGlite: 1): requests keep connections.
- 12 attempts, 1 s doubling to 15 min. `DomainError`, `InvariantError`, an unreadable event and a closed tenant park at once: a retry gives the same answer. A tenant with no registry row is retried.
- The claim by id also respects `next_attempt_at`: another lane may have tried the row since the pick.
- Error text loses NUL and is cut at 2,000 characters: a NUL made the failure itself unsaveable, so the row was retried forever.
- `NODE_RELAY` is node's policy; `OUTBOX_RELAY` stays for the frozen backends, whose output must not change.
- Pending rows of the old MikroORM relay are not carried over (one line in the PR body).
- Not built: waking the relay on commit (poll is 500 ms). Hanging `api`/`objectStore` calls: #9063. #8345's three open points are not part of this.

## Merge with #9037: the nine conflicts
Dry run of `ef97b31c0` with `c1d5c47cf`. #9037 renames the delivery column `tenant` to `tenant_id` (uuid; `TENANT_COLUMN`; property `tenantId`, `RUNTIME_ROW_TENANT`), makes "no tenant" null instead of "", and stores an event's numbers in their declared size.

| File | The merged result must keep |
|---|---|
| `docs/target-language.md` | My "Ordering" row (per projection or workflow, across all its events) and their `tenant_id` in the `__outbox` row. |
| `src/generator/typescript/emit/history-store.ts` | My `recordOverride(work)` (async, reads `work.caller.tenant`) with their rule: `?? null`, and return without an entry when it is null. |
| `src/generator/typescript/emit/mikroorm-entities.ts` | My line over all nullable `DELIVERY_COLUMNS` (it already yields `lastError` and `tenantId`); do not add theirs as well. `deliveryColumn` maps `uuid` to TEXT: make the tenant column what their `TENANT(…)` makes it. |
| `src/platform/hono/shared/auth-emit.ts` | Three places. My signature and argument order (`principal` when `host`, then `userId`) and my `orgRegistry.canRead(home, org, handle)`. Their types: `homeTenant: string \| null`, `undefined` = refuse, `null` = no tenant, the header through `readUuid`, `operatingTenant: string \| null`. Every `operatingTenant === null` refusal becomes `=== undefined`. |
| `src/platform/hono/shared/outbox-store-builder.ts` | My side whole; their `mikroStore` goes. Then rename by hand, see below. |
| `src/platform/hono/shared/workflow/outbox.ts` | My side for the relay; all their `out.push` relay code and `emitMikroOutboxMachinery` go. Keep their `storedEventFn`, its output (`storedEvent`) and imports: replace my `durableEventsHoldFractions … storable(event)` line with `stored ? "storedEvent(event)" : "event"`. Rows use `RUNTIME_ROW_TENANT` (that line merges by itself). |
| `test/behavioral/dead-letters-mikroorm.mjs` | My side, which is empty at both places: the relay writes these columns itself. |
| `test/behavioral/park-stamp.mjs` | `select tenant_id as tenant, attempts, destination, …`: their column, my `attempts`. |
| `test/behavioral/workflow-stores.mjs` | My side (their "per key" block goes; mine is above it), with their constants `ACME`, `GLOBEX`, `INITECH`: tenants are uuids now. |

### No conflict, but wrong after the merge
- `outbox-store-builder.ts`: `messageOf` reads `row.tenant` from a `select *`: it must be `row.tenant_id`, also in the cast type. Otherwise the tenant is undefined, and a tenant's delivery fails the `=== null` tests without an error.
- Same file: `CAPTURED_WITH_ORIGIN` says `"tenant"`, and the park update writes `{ tenant: failure.parksUnder }`: both `tenantId`. The message's own property may stay `tenant`.
- `test/behavioral/ops-jobs.mjs`: my insert into `d.__outbox` names the column `tenant`.
- `ops-jobs-builder.ts` merges by itself, but check that `UNOWNED` says `tenant_id` and `renderParkedStore` is my version with two adapters.
- Tenants spelled as text (`acme`) in a check: #9037 turned them into uuids in the files it touches. I grepped my own relay checks and found no other.
- After any grammar or lock conflict, regenerate; do not hand-merge generated files or `test/system/frozen-output` locks.

## Running the checks
First `npx tsc -b`: the CLI refuses a stale `out/`. Do not edit `src/` while a check runs.
Postgres 18: `docker run -d --name relaypg -e POSTGRES_PASSWORD=pw -p 55432:5432 postgres:18`; `P=postgres://postgres:pw@127.0.0.1:55432`. Run `npm ci` in `test/behavioral` once; run from there:
- `LOOM_PG_URL=$P/postgres node relay-replicas.mjs --runs 10 --adapter mikroorm` (acceptance: 3 replicas, one killed, pools 10 and 2)
- `LOOM_PG_URL=$P/postgres node relay-lanes.mjs`; `DATABASE_URL=$P/postgres node ops-jobs.mjs [mikroorm|drizzle]`
- `node <name>.mjs`: `delivery-relay`, `workflow-stores`, `dead-letters`, `dead-letters-mikroorm`, `park-stamp`, `erase-closed-tenant`, `mixed-durability`, `cron-tick`, `broker-dead-letter`. These run Drizzle on PGlite; `delivery-relay` and `workflow-stores` take `--mikroorm` with `DATABASE_URL`, and `dead-letters-mikroorm` needs `DATABASE_URL`.
- Corpus, over an hour: `create database corpus`, then `DATABASE_URL=$P/corpus node run-mikroorm.mjs [case …]`
- From the root: `npm run test:channels-rabbit`, `test:channels-rabbit-mikroorm`, `test:lifecycle` (node:mikroorm is one leg). In a cloud session set `LOOM_E2E_CA_DIR=/usr/local/share/ca-certificates`.
- Unit: `npx vitest run test/kit/node-relay-loop.test.ts test/ir/plan/delivery.test.ts test/system/target-language-rules.test.ts`; `node scripts/test-typecheck.mjs`; `npm run lint`

## Results so far
- `e3d3dc202`: replicas MikroORM 20/20 and Drizzle 4/4, longest pause 360 ms; lanes 8/8 and delivery-relay 20/20 on each adapter.
- Full MikroORM corpus at `e3d3dc202`: 3,019 passed, two findings, both fixed in `ef97b31c0`: `test-delivery` now passes (#7118 row removed), and `parked.store.ts` imported Drizzle, so a MikroORM build failed. Rerun since: `ops-jobs` 21/21 and 23/23, and `test-delivery`.

## Unproven
- Nothing has run on the tree merged with #9037. Full CI has not run on `e3d3dc202` or `ef97b31c0`; at `4a10c816d` it was red, and each cause was fixed and rerun here.
- Rabbit e2e (7/7 on both adapters) and lifecycle `node:mikroorm` passed before the review fixes. Kafka: only the reviewer, 8/8 on MikroORM at an older head. The Drizzle corpus was not run here.
- The reviewer did not check that a closed tenant parks at once, nor the pick time.
- Swallowing the error in `projectionTee` alone fails no check; PostgreSQL and `Work` still stop the row from being marked done.
- `test/ir/persisted-table-collision.test.ts` hit its 30 s limit twice under load; alone it passes.
