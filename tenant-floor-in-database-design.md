# The tenant floor enforced in the database: solution design

Design study of 26 December 2026 against `origin/main` at `9f983a6cf7`. Evidence comes from the emitters, the plan modules and node output generated from twelve corpus fixtures; one trial ran on PGlite. Nothing is built. Sizes are estimates.

## What it is, in one paragraph

Every Postgres table that holds a tenant's rows gets a row-level-security policy, derived from the same fact that says the table is tenant-owned. The node backend tells the database which tenant each statement runs for. A statement that is not marked as system work and does not carry `ignoring tenantOwned` can then read or change only rows of that tenant, whatever the generated filter says. The filters stay and remain what produces the right answers (404, 403, 422). No language is added: a model without tenancy generates nothing.

```ddd
context Billing has handlers, multitenancy {
  aggregate Invoice is optimisticallyConcurrent has crud { number: string }
}
```

```sql
-- applied by the migrator after each migrate, from migrations/row-security.json
ALTER TABLE billing.invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY loom_floor ON billing.invoices
  USING      (tenant_id = current_setting('loom.tenant', true)
              OR current_setting('loom.scope', true) IN ('ignoring', 'system'))
  WITH CHECK (tenant_id = current_setting('loom.tenant', true)
              OR current_setting('loom.scope', true) = 'system');
```

## Findings that shape the design

| Finding | Consequence |
|---|---|
| There is no transaction per request. Reads are single statements on the pool; a list is two statements that may use two connections. Transactions open in about six emitters. | The tenant cannot be set "at the start of the transaction". It has to travel with every statement. |
| `with currentTenant = x { … }` and the delivery of a shared row's events change the operating tenant inside a running transaction. | The setting is re-issued whenever the frame changes. |
| Node already names every access that has no tenant: `systemScope(why)`, `tenantScope(tenant, why)`, `anonymousScope()` in `platform/store.ts`, with fifteen distinct reasons. | The database frame is a function of the scope object, not of each query. |
| Seventeen designed mechanisms reach a row outside the caller's operating tenant (shares, partners, memberships, the registry, `ignoring`, `with`, the relay, files, history actors, seeds). | A bare `tenant_id = current tenant` policy would break legal behaviour. Each mechanism needs a stated answer (table below). |
| Role and permission arms are evaluated in the app and inlined as `true` / `false`. | The database mirrors the floor and the share arms only; reach, deny, gates and masks stay in the app. |
| Part, value-collection and join tables have no tenant column; document-shaped aggregates keep it inside the JSON. | Their policy is "my owner row is visible" or a JSON expression. |
| `tenantPurge` (`src/ir/plan/ops-jobs.ts`) already answers "which tables hold a tenant's rows, and by which key". | One plan fact serves the purge and the policies. |
| The runtime role exists and its grants are re-applied after every migrate from `migrations/runtime-grants.json`. Migrations have no policy operation. | Policies are applied the same way, as desired state, not as chain entries. Existing chains do not change. |
| MikroORM, the cron scheduler, boot seeds and operator jobs connect as the table owner; nothing checks at boot that the runtime role is not the owner. | Owner paths bypass by design; the service must refuse to start when its runtime role would bypass. |
| `ddd test` and the behaviour tier run on PGlite as a superuser. Trial: after `SET ROLE` to a plain role, no tenant set returned no rows, one tenant returned its row, a write for another tenant was refused. | The fast tiers can exercise the policies with one added role switch. |

## The three parts

### 1. The frame: what the backend tells the database

Three settings, sent before a statement whenever they differ from what that connection last received:

| Setting | Value |
|---|---|
| `loom.tenant` | The operating tenant; empty when there is none |
| `loom.user` | The caller's id; empty for system work |
| `loom.scope` | `tenant` (default), `ignoring` (a read written `ignoring tenantOwned`), `system` (a named `systemScope`) |

- It is set in one place, the kit's unit of work, from the scope the statement runs under. No emitter decides it.
- An unset or empty tenant matches no tenant-owned row.
- Cost: one extra round trip per stand-alone statement, per transaction and per change of frame.
- Precondition: every statement goes through the unit of work. Today most transactions are opened by emitters directly; finishing that move is already under way in the architecture work.

### 2. The policies: what each table admits

One plan fact, extended from `tenantPurge`, classifies every table. The classification is exhaustive and typed, so a new table kind fails the typecheck until it has an answer.

| Table | Policy | Slice |
|---|---|---|
| Tenant-owned aggregate root | own tenant | 1 |
| Membership | own tenant, or the row's `user` is the caller | 1 |
| Partnership | own tenant | 1 |
| `<Agg>Share` from `has sharing` | own tenant, or addressed to the caller's tenant or user | 1 |
| Aggregate with `has sharing` | own tenant, or a share row points at it; the subquery runs under the share table's policy, so only shares the caller may see count | 1 |
| `audit_entries`, `access_records` | tenant or operating tenant is the caller's | 1 |
| Part, value-collection, join tables | the owner row is visible | 2 |
| Document-shaped aggregate | the JSON's tenant is the caller's | 2 |
| Event log | no tenant on the stream, or the caller's | 2 |
| Workflow instances, folded projections | tenant-less marker or the caller's | 2 |
| Outbox (with dead letters), uploads | no tenant, or the caller's; the relay runs as `system` | 3 |
| Registry | none: its visibility depends on role and permission arms the database does not see | exempt, listed |
| Aggregate with a hand-written share rule | none until the rule can be compiled to a policy | exempt, listed |
| Shared data, idempotency, rate-limit, timer, send-result, ledgers | none: they carry no tenant | not applicable |

Rules the table follows:

- **Never narrower than the visibility law.** A policy may be coarser than the app filter (it ignores revoked shares and partner links); it may never refuse what the law admits.
- **Inserts are strict.** A new row's tenant must be the frame's tenant, except under `system`.
- **Exemptions are visible.** The generated system documentation lists every table and its class.

### 3. Applying and checking

- `migrations/row-security.json` is generated from the plan fact. After each migrate the migrator enables row security on the listed tables, drops its own policies and creates the current ones, in one transaction.
- `/ready` already compares the schema with the catalog; it also reports a listed table without its policy.
- At boot the service refuses to start when tenancy tables exist and its runtime role is a superuser, owns those tables or has `BYPASSRLS`.
- A statement the database refuses is a bug in generated code: it answers 500 and logs `row_security_refused`.

## How each designed crossing is answered

| Mechanism | Answer |
|---|---|
| Shares (`has sharing`), partner shares | Share-table and host-table policies above |
| Hand-written share rules | Table exempt, listed |
| Registry reads, search, rung, closed check, reference to a tenant | Registry exempt |
| `GET /me/memberships`, registry visibility through membership | Membership policy's `user` arm |
| Switch gate, invite binding, access record, per-tenant loop, relay, inbox, timers, upload cleanup | Already `systemScope(why)`: frame `system` |
| `ignoring tenantOwned` | Frame `ignoring` for that read only |
| `with currentTenant = x { … }`, events of a shared row | Frame tenant becomes `x` for the block |
| History actors of a shared row | Already `tenantScope(viewed tenant, why)` |
| Reference admission, cross-context `exists` | Ordinary frame; the target's policy applies |
| Boot seeds, operator jobs, cron | Owner role, outside the layer by design |
| `npm run db:seed` on the runtime role | Needs the `system` frame |

## What it proves and what it does not

It holds when a generated read or write forgets or mis-scopes the floor. It does not hold when:

- the plan never marks a table as tenant-owned (filter and policy share that blind spot);
- the source itself widens (`ignoring tenantOwned`, `with currentTenant = <a value from the request>`);
- the app is compromised: the runtime role sets its own frame, so this guards against bugs, not against an attacker who runs SQL;
- a table is exempt.

## Tests

1. **Not narrower:** the behaviour corpus, the conformance gate and the attack sweep run with policies on; any legal read the policies break fails a wire golden.
2. **Independent:** the planted-leak proof (`test/conformance/planted-leaks.ts`) runs with policies on. A dropped tenant filter must then be stopped by the database.
3. **App layer unchanged:** the existing runs with policies off keep proving the filters.
4. **Census:** every table has a class; the plan fact is the only place that decides it.

## Size and order

| Slice | Content | Pull requests |
|---|---|---|
| 0 | Every statement through the unit of work; boot guard on the runtime role; role switch in the fast test runner | 8–12, part of work already planned |
| 1 | Frame in the kit, manifest and migrator step, slice-1 policies, the three test runs | 20–30 |
| 2 | Child, document, event-log, workflow and projection tables | 10–15 |
| 3 | Outbox and uploads, MikroORM on a runtime role, documentation, promise P-1's second proof, policy SQL in the skeleton bundle | 10–15 |

Total 50–70, about three weeks for one lane working in trains. Confidence medium-low. Because policies are applied as desired state and not through the migration chain, no slice changes an existing model's chain, so nothing forces this before the `version 1` cut.

## The cleaner shape, if the core is aligned to it

The design above fits the backend as it is today. Several of its awkward parts come from the generated mechanisms, not from the idea, and each can be changed. Aligning them first gives a simpler and stronger result:

| Change to the generated mechanisms | What it removes from the design | What else it buys |
|---|---|---|
| One unit of work per request, reads included, as one transaction (read-only for a read) | Per-statement frame traffic and the per-connection cache; the frame is set once, transaction-local, and cannot leak to another request | A list's count and rows come from one snapshot; one place opens transactions |
| A `tenant_id` column on every table that holds a tenant's rows: parts, value collections, joins, and document-shaped aggregates (beside the JSON) | The owner-subquery and JSON policies; every policy is the same one-line comparison | Document aggregates are filtered in SQL; the purge job needs no walk over foreign keys |
| One spelling and one meaning for the column: `tenant_id` everywhere (outbox and uploads use `tenant` today), `NULL` for "no tenant" in place of `''` and `'?'` | The per-table special cases for sentinels | One rule to document |
| Writes carry the tenant in their `WHERE` | Nothing in the policy, but the app layer no longer leans on the load before the write | The two layers check the same thing independently |
| System work on its own database role and pool; the runtime role has no way to lift the floor | The `system` and `ignoring` arms in every policy. The layer then holds against anything running on the runtime connection, not only against generator bugs | Database logs separate request work from platform work |
| `ignoring tenantOwned` reads run as a separate read on the platform connection | The last bypass on the runtime role | The widening is visible in the database, not only in the source |
| Every share rule is compiled from its proof (`shareProof` already finds the share table and the grantee) | The exemption for hand-written share rules | The same proof drives filter and policy |
| MikroORM connects as a runtime role, like Drizzle | The "Drizzle only" limit | The append-only revokes bind there too |

What stays in the app either way: reach, deny, gates, masks, and the registry's role and permission arms.

With these changes the slices become: align the mechanisms (most of it is architecture work with its own value), then one uniform policy per tenant table, then the tests. I expect the total to stay in the same range, 50–80 pull requests, with more of it in the alignment and less in special cases; the result is easier to carry to another target, because a target then needs only "open the request's transaction with the tenant set".

One semantic change to accept: an `ignoring tenantOwned` read on a separate connection does not see rows the same request has written and not yet committed.

## Decisions for the owner

1. Registry table exempt (recommended) or mirrored with role and permission settings.
2. Hand-written share rules: table exempt (recommended first) or refused until compiled.
3. One extra round trip per statement (recommended) or one read-only transaction per request, which holds a pooled connection for the whole request.
4. Accept that the layer guards against generator bugs, not a compromised app.
5. Which slices belong in `version 1`.
6. Fit the design to today's mechanisms, or align the mechanisms first (recommended, given that they can change).
