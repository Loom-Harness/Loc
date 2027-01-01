<!-- Generated from src/ir/plan/promises.ts by `npm run docs:promises`. Do not edit. -->

# Promises

The guarantees generated code makes to an author. Each is proved by the probes of one or more rule kinds in `ddd conform`; a failing probe is reported as the promise it breaks (`FAIL P-2 Gates hold`). `ddd verify` lists each promise a model uses as a built-in requirement ([verify.md](verify.md#promises)).

An **unproved** promise has no probe yet. It is listed with an expiring fence, and it never fails a verdict.

| Id | Name | Promise | Proved by |
|---|---|---|---|
| P-1 | Visibility law | A principal only sees rows inside the tenant floor, through every entry; writes obey the mirror; only a share or an anchored cross-tenant allowance adds a row; deny wins; an absent claim never admits. | `tenancy`, `reference`. Again: with [`rowSecurity: on`](tenancy.md#row-level-security--rowsecurity-on) the database holds the tenant floor too: the same probes find nothing in a server whose tenant filter was taken out |
| P-2 | Gates hold | Every declared gate is evaluated for every principal that reaches the entry; the system principal is admitted only if `isSystem` alone satisfies the gate. | `requires`, `deny-by-default` |
| P-3 | Masks hold | A `mask unless`, `internal` or `secret` value never reaches a refused principal, on any path that carries it.  Whether a call is refused, and with which declared error, may still depend on one. | `mask` |
| P-4 | Sign-in and membership | No non-public entry answers without a valid credential for this deployable: forged, expired and other-audience tokens are refused. | `authn` |
| P-5 | Rules hold on every write | No write path stores a value that a declared invariant, validation or record rule refuses. | `invariant` |
| P-6 | Nothing kept on failure | A failed unit of work or a declared error keeps no row, outbox entry, event or audit record; undos run newest first. | **UNPROVED** — needs fault injection (`settle`) before a probe can fail a step position (fence until 2027-03-31) |
| P-7 | No work silently lost | A failure is answered as a failure, or the work is kept, retried and visible; it is never success-and-dropped. | **UNPROVED** — needs an emulated outside API the probe can fail, slow down or corrupt (fence until 2027-03-31) |
| P-8 | Exactly once | Outbox commands, durable listeners, cron ticks and timer fan-outs take effect exactly once under redelivery, crash, broker resend and replicas. | **UNPROVED** — needs `settle` plus fault injection, and the eventing rebuild for ticks (fence until 2027-03-31) |
| P-9 | Refusals reveal nothing | A refused request answers the same whether or not the row exists, whatever its version and state, and changes nothing. | the foreign-row probe |
| P-10 | Same verdict everywhere | Every backend and persistence adapter reaches the same verdict on every promise, judged against the plan as reference. | **UNPROVED** — a rule over the other promises' results across backends; needs the per-backend gate legs (fence until 2027-03-31) |
