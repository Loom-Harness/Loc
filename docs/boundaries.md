# What Loom does and does not do

Loom generates a transactional business application and the wiring around
it: the domain model, its API, its database schema, its user interface and
one compose stack that runs them. This page says where that stops, whose
job the rest is, and what is on the way.

## Left to other systems

| Not Loom's job | Whose job | How a Loom app reaches it |
| --- | --- | --- |
| Identity: user accounts, passwords, multi-factor sign-in, sign-up flows | An OIDC identity provider | The generated OIDC code flow ([`auth.md`](auth.md)) |
| Full-text and faceted search at scale | A search engine | A `resource` of kind `api` ([`resources.md`](resources.md)) |
| Reporting and analytics beyond projections | A reporting database or warehouse | Events over a `channel` ([`channels.md`](channels.md)) |
| A high-throughput posting ledger | A purpose-built ledger engine | A `resource` of kind `api` |
| TLS, a web application firewall, rate limits at the edge | The ingress or gateway in front of the stack | Deployment configuration ([`kubernetes.md`](kubernetes.md)) |
| Offboarding a customer's data, and how long audit is kept | The operator, with the two generated jobs below | `purge-tenant`, `purge-audit` |
| Sharding and connection routing | The database | Nothing in the model |
| Packaging and versioning of models | The repository | `import` loads files into one model |
| Logic the language cannot express | Hand-written code | `extern` ([`extern.md`](extern.md)) |

## Retention and offboarding

How long data is kept is the operator's decision. The generated app deletes
nothing for age except its own delivery bookkeeping (dispatched outbox rows, after
`OUTBOX_RETENTION_DAYS`, default 7, request keys, after a day, and the
stored results of sends to another database, with the request or message they
answer). The rest is
two jobs that ship in a `platform: node` image as entry points, run by hand or by a
scheduler:

| Duty | Job | When it is there |
| --- | --- | --- |
| Remove a customer who has left | Close the tenant, then `node dist/purge-tenant.js <tenant id> --confirm` ([`tenancy.md`](tenancy.md#purging-a-closed-tenant)) | The tenant registry is `softDeletable` |
| Limit how long audit entries and access records are kept | `AUDIT_RETENTION_DAYS=<days> node dist/purge-audit.js` | A hosted context keeps an audit trail or access records |

```bash
# audit entries older than seven years, once a day from the host's scheduler
docker compose run --rm -e AUDIT_RETENTION_DAYS=2555 api node dist/purge-audit.js
```

- Both connect as the role that owns the tables (`MIGRATOR_DATABASE_URL`). The
  runtime role may not delete an audit entry or an access record, so no route and no
  code in the app can.
- Neither runs by itself, and the audit purge has no default: without
  `AUDIT_RETENTION_DAYS` it refuses. Which period the law or a contract asks for is
  not something the model knows.
- Purging a tenant leaves its audit entries and access records, with the personal
  data in them, until their retention is up. Nothing else removes them.
- Neither can be undone. Backups, database logs and copies sent to other systems are
  outside both and need their own retention; the tenant purge lists in its output
  what it did not reach.

## Deliberate limits of the language

- **No user-defined generic types.** `paged` is the one generic carrier.
- **Expected failures are values.** A handler returns `T or E`; there are no exceptions to catch.
- **Writers are separated by row versions.** There is no lock construct, and a write that loses a race is refused, not retried.
- **A cross-aggregate link is an id.** `X id` refers to another aggregate; containment is only for parts of the same aggregate.
- **A page is built from a closed set of primitives.** Anything else is an `extern` component.
- **Domain logic runs on the backend.** The frontends consume the wire.
- **Every target is a full target.** A feature either works on a target or is refused there with a diagnostic.

## On the way

These are directions the language is moving in; [`target-language.md`](target-language.md) describes each in full. The decisions behind each,
and what is still undecided, are kept on the project's tracking issue, not
in these docs.

- **Commands and queries as declared records**, one handler each, and API routes that name the record they send.
- **Workflows that change aggregates only by sending commands**, each block one transaction, with durable reactions for the stages that follow and explicit reactions for compensation.
- **Durable delivery for every server-side event listener**, with operations routes for messages that could not be delivered.
- **Context boundaries**: a context's declarations are internal unless marked `published`.
- **Reads that span contexts on one database**, compiled to a single query, and several databases per deployable, each context in one schema of one of them.
- **Typed ports and adapters** for outside systems, with hand-written fakes for tests.
- **Authorization that narrows a role to some rows inside a tenant**, and reach into another tenant anchored on stored data.
- **Tenancy declared on the context** (`context Billing has multitenancy`), with the way a request names its tenant chosen per deployable, and events into another tenant written as an explicit `with currentTenant = x { emit … }`.
- **A request key that makes a repeated command safe.**
- **Money with a currency**, date arithmetic and string parsing in the standard library.
- **An application frame written in the model**, replacing layouts and menus, which leave the language.
- **A gateway** that puts several web apps, and several backends, behind one sign-in.

How to do the common things today is on [`how-do-i.md`](how-do-i.md).
