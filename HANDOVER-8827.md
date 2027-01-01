# Handover: #8827, `rowSecurity: on` on node

Delete this file before the last pull request lands. Settled design: #8824 (comment of 1 January 2027) and `docs/tenancy.md`, "Row-level security".

## Branches, each on top of the one before

| Branch | State |
|---|---|
| `claude/8827-row-security-switch` (on `claude/train-7877-10-fixes`) | PR 1: the switch, its checks, the chain record. Done |
| `claude/8827-row-security-policies` | PR 2: policy file, migrator step, platform role, start-up and `/ready` checks. Done |
| `claude/8827-row-security-work` | PR 3: the core is done and tested on a database; **the emitters do not use it yet** |

They must land in one train. With PR 2 and without all of PR 3, an app that says `on` reads no tenant rows.

## Left in PR 3

1. **Ship the parts.** `kitFile("node", NODE_FILES.work, ["row-security"])` in `work-files.ts` and in `emit.ts` ("What the gates modules are written in"), when `rowsSecured`. Also ship `platform/row-seat.ts`, and `ROWS_SECURED = true` in `platform/obs/service.ts` (`observability-builder.ts`). Without the switch none of the three changes.
2. **Stores opened on the bare connection** with `systemScope(…)` go through `onPlatform(db, why, (db) => …)`: request keys (`host/idempotency.ts`, several calls on one store), `openMemberships` (`isMember` in `boot.ts`, `bind` in `app.ts`), `recordEntry` (access record), upload cleanup, and the two test seats. The inbox, timers, send results and the registry have no policy and stay as they are. Call sites: search for `T.systemScope` in `src/`.
3. **`ignoring tenantOwned` / `ignoring *` reads** run on `work.across()`: repositories (Drizzle and MikroORM), event-sourced stores, query-time projections. `readsAcrossTenants` and `dropsTenant` in `src/ir/plan/cross-tenant-writes.ts` say which reads they are.
4. Drop the `row-seat.ts` exception in `test/kit/kit-census.test.ts` once it ships.
5. **A census:** only `row-seat.ts` names `set_config('role'` or `loom.tenant`, only `work.ts` imports it, and no secured table's store is opened on a bare connection under the switch.
6. **A decision file**, `docs/decisions/D-ROW-SECURITY.md`: one login that switches its role, and why not two; `off` is written, not deleted.
7. **Boot a generated app** on PostgreSQL with the switch on, on both adapters. I have not booted one.

## To check

- `Seating.take` waits for running statements of another seat. A store call that, inside its own `run`, runs one for another caller would wait for itself. I found none by reading a few generated stores; I did not look at all of them.
- MikroORM: `take` flushes before the seat changes. Not yet run on MikroORM.
- The request keys' row names a tenant, so a claim on a bare connection is refused until point 2 is done.
- The outbox policy lets the login insert for any tenant and read its own. Whether the `DeadLetter` reads and partner events work under it is not tested.
- PostgreSQL before 16: the login needs `NOINHERIT`; the start-up check says so. Not run.

## Then PRs 4 to 6

- **4:** shares (`shareProof`), their child tables, and memberships (needs the caller's id as a second setting). Until then, reads through a share come back empty under the switch.
- **5:** the corpus, the conformance gate and the leak sweep in both states and on both adapters; each planted leak that drops a tenant filter is stopped by the database; the mutations named in the plan.
- **6:** docs, the skeleton contract.

## Good to know

- PGlite: `reset session authorization` does nothing; use `set session authorization postgres`.
- `test/kit/node-row-seat.test.ts` and `row-policies.test.ts` get PGlite through `ensureModules`, as `ddd test` does.
- `src/diagnostics/messages/system.ts` is at its limit of 600 lines.
- Turning the switch off: once the chain has recorded it, a model that says nothing is refused, also after `off`, since a database may have skipped that release.
