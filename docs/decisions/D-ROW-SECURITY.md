# D-ROW-SECURITY — one login, whose transactions say whose rows they touch

**Reference:** [ch 14 § `resource`](../language-reference/14-apis-storage-resources-channels.md#resource)

**Status:** decided with the coordinating session under the owner's approval of the tenant
plan (1 January 2027). Node only.

**Question.** With `rowSecurity: on` the database keeps the tenants of a context apart. Some
work is for every tenant (the relay, the tenant gate, an `ignoring tenantOwned` read). Which
login does it run on, and who says so?

**Decision.** One login, which changes its role for the length of a transaction.
- **The role.** The migrator makes `<login>_platform`, which sees every row. The app's login
  may take it and has none of its rights until it does (`WITH INHERIT FALSE, SET TRUE`).
- **Only `Work` says what a statement runs as.** `work.caller` decides: a caller's statements
  run on the login with the caller's tenant set, the system's on the platform role.
  `platform/row-seat.ts` holds the one statement that sets both, always with `SET LOCAL`'s
  reach, so a connection goes back to the pool as it came.
- **Several callers share a transaction**, one after another. Statements of one caller run
  side by side; those of another wait for them. A store call that makes one for another
  caller hands over to it, and goes on as its own caller.
- **A read of every tenant says so**: `work.across()`, for that one read. The row filters stay
  in every query, with the switch on or off.
- **What the model opens beyond a tenant has a policy of its own** (`src/ir/plan/row-openings.ts`):
  shared rows with what belongs to them, share records, memberships. It is made from the rule
  and may be wider, never narrower. A record is read under its own policies; Postgres refuses
  policies that read each other's tables, and `loom.policy-row-cycle` refuses such rules.
- **Outside a `work`** (the tenant gate, the request keys, the upload cleanup) a store that
  names a tenant runs through `callAs`, in a short transaction of its own.
- **Off is written.** `rowSecurity: off` removes the policies. The migration chain remembers
  that it was on, and a model that stops saying it is refused.

**Rationale.** The relay takes a message, runs its listener and marks it done in one
transaction ([D-REACTION-TX](D-REACTION-TX.md)). On two logins these are two transactions, and
a crash between them repeats the listener. One login is also one URL and one pool to run.

**What it does not do.** It stops a query that forgot its filter, not hostile SQL: whoever
runs any statement on the login can take the role, or name another tenant.

**Costs.** One round trip whenever the caller of a transaction changes, its first statement
included, and a transaction around a store call that had none.

**Rejected.** *A second login and pool for platform work*: two transactions in the relay, and
no more protection, since SQL that can say `RESET ROLE` can set the tenant as well.
*The setting for a whole session*: it stays on a pooled connection when a request fails.
*A policy read from the model at each start*: `off` would leave the policies of the last `on`.

**On a running app.** `row-seats.mjs`, `row-shares.mjs` and `row-rollout.mjs` in
`test/behavioral`, which the MikroORM behavioural leg runs on both adapters.

**Enforced by:** `test/system/node-row-seat-census.test.ts`, `test/kit/node-row-seat.test.ts`, `test/system/row-policies.test.ts`, `test/system/row-openings.test.ts`, `test/system/row-security-switch.test.ts`, `test/system/row-security-bundle.test.ts`
