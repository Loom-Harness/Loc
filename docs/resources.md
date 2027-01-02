# Resources & source types

How a Loom system declares the infrastructure its domain needs — relational
stores, event logs, caches, object stores, queues, and external APIs — and how
workflows consume them. This is the **shipped** reference; the design rationale
lives in [`proposals/resource-model-and-source-types.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/resource-model-and-source-types.md)
and [`proposals/workflow-resource-consumption.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/workflow-resource-consumption.md).

## The model in one screen

```
storage     physical instance / service — `storage files { type: s3, config: { … } }`
  ↑ use:
resource    the configured binding — `resource X { for: Ctx, kind, use: storage }`
  ↑ (implicit)
need        what the context requires (kind + capabilities) — derived, never authored
sourceType  built-in technology descriptor (postgres, s3, rabbitmq, …) — platform-internal
            per kind it declares: capabilities + interfaces
kind        semantic role:  state | eventLog | cache
                            | objectStore | queue | api | mailer
capability  refines a kind (crud, blob, signedUrl, enqueue, …) — registry data
interface   access mode (sql / rest / amqp / sdk) — selected per kind, derived
```

`storage` and `resource` are the only user-authored declarations. `sourceType`
is a platform-internal registry (`src/util/source-types.ts`), never written in
`.ddd`. `need`, `capability`, and `interface` are derived/internal — only `kind`
surfaces, on `resource`.

## `storage` — a physical store or service

```ddd
storage primarySql { type: postgres }
storage hotCache   { type: redis }
storage files      { type: s3,       config: { region: "eu-central-1", bucket: "app-files" } }
storage jobBus     { type: rabbitmq }
storage payments   { type: restApi,  config: { baseUrl: "https://pay.example.com" } }
storage mailer     { type: smtp,     config: { from: "no-reply@app.example.com" } }
```

`type:` names the built-in **sourceType**. The `config { k: v }` map carries
vendor parameters (string values), validated per sourceType against
the registry's config schema:

- **unknown key** → error,
- **wrong-typed value** → error,
- **required key missing** on a `storage` → error (e.g. `s3` requires `bucket`).

A `restApi` storage also takes an optional `spec:` — the API's OpenAPI document,
inline JSON or a file beside the entry. Generated backends ignore it; the
playground's mock for that API samples its responses from it (an echo without
one).

Adding a new technology is two coordinated edits — a `type:` literal in the
grammar and a registry entry — and never a soft keyword.

## `resource` — the configured binding

```ddd
resource ordersDb    { for: Orders, kind: state,       use: primarySql, schema: "orders" }
resource ordersFiles { for: Orders, kind: objectStore, use: files }
resource orderJobs   { for: Orders, kind: queue,       use: jobBus }
resource payApi      { for: Orders, kind: api,         use: payments }
resource orderMail   { for: Orders, kind: mailer,      use: mailer }
```

A backend deployable lists the resources it wires in its `resources:` clause:

```ddd
deployable api {
  platform: node
  contexts: [Orders]
  resources: [ordersDb, ordersFiles, orderJobs, payApi]
  port: 3000
  serves: none
}
```

### Kinds

The surface `kind:` keeps the fine-grained persistence values and adds the new
infrastructure roles:

| kind | role | sourceTypes |
|---|---|---|
| `state` | primary state store | postgres, mysql, sqlite, inMemory |
| `eventLog` | event stream | postgres, mysql, sqlite, inMemory, kafka |
| `cache` | derived cache | redis, inMemory |
| `objectStore` | blob storage | s3, localDisk |
| `queue` | message queue | rabbitmq |
| `api` | external HTTP API | restApi |
| `mailer` | outbound email | smtp, ses, sendgrid |

The surface keyword is `mailer` (not `email` — a value-position `email` literal
would collide with the global keyword tokeniser); it maps to the internal infra
kind `email`. Every mailer sourceType requires a `from:` config key (`ses` also
accepts a `region:`), and `smtp` gains a **Mailpit** dev sidecar in the emitted
`docker-compose.yml` (a catch-all SMTP server with a web inbox on `:8025`).

**Credentials never live in `.ddd` source.** They ride the connection URL at
runtime: the `smtp` client reads `<RESOURCE>_URL` (default
`smtp://<storage>:1025` — the auth-less dev Mailpit, addressed by the **storage**
name compose gives the sidecar, never the resource name), and when that URL carries userinfo
(`smtp://user:pass@relay:587`) every backend authenticates — with STARTTLS when
available, or implicit TLS for `smtps://`. Provider sourceTypes read a
per-runtime key (`SENDGRID_API_KEY`; SES uses the AWS credential chain +
`<RESOURCE>_REGION`). Point `<RESOURCE>_URL` / the provider key at an env var or
secret in your deployment to send through a real relay.

The validator rejects a `kind` on an incompatible sourceType
(`loom.resource-kind-storage-mismatch`, raised in `src/language/validators/resource.ts`).
The resource knobs are validated the same way: `ttl` / `isolationLevel` on a kind that has no use for them (`isolationLevel` and `rowSecurity` belong to `kind: state`), or a `schema:` anywhere but on the context's `kind: state` resource, is `loom.resource-knob-kind-mismatch`; `schema` / `keyPrefix` / `isolationLevel` / `rowSecurity` on a storage type that cannot honour them is `loom.resource-knob-storage-mismatch`. A context names its schema on its `kind: state` resource and nowhere else, also when all its aggregates are event-sourced: the event log, workflow runs and folded projections follow it. The persistence kind (`state`)
is modelled internally as a capability under a `database` infra-kind; that
reframe stays inside the registry.

The `snapshot` and `replica` kinds and the `every` / `retain` knobs do not exist: each is refused with `loom.removed-resource-kind` / `loom.removed-resource-knob`. A `ttl` takes a duration (`60s`, `5m`, `1h`, `1d`); a bare number is refused with `loom.removed-resource-knob`.

### Unknown storage types

`storage { type: … }` accepts exactly the registered sourceTypes above — the
grammar holds no list of its own, so the registry is the one list of supported
vendors. Any other name is refused where it is written:

```console
$ ddd parse search.ddd
search.ddd:<line>:<col> error: storage 'searchIdx' declares type 'meilisearch', which is
not a known storage type. Known types: inMemory, kafka, localDisk, …
```

A sourceType registered by an [out-of-tree plugin](#custom-source-types-out-of-tree)
is accepted the same way, with no grammar change.

### Manual indexes — `index: [...]`

A `state` resource may declare **manual performance indexes** — pure
infrastructure, never on the aggregate (uniqueness stays the domain `unique (...)`
invariant; these are non-unique). Each entry names the entity **explicitly** —
`Entity.col` is single-column, `Entity.(a, b)` composite — because the binding
knows the context's shape, so the index says which entity's table it's on (an
aggregate *or* one of its contained parts):

```ddd
resource ordersDb {
  for: Orders, kind: state, use: primarySql, schema: "orders",
  index: [Order.customerId, Order.(status, placedAt)]
}
```

`Entity.search(a, b)` indexes the words of string fields, for `matches(q, a, b)`
([word search](language-reference/10-repositories-and-queries.md#word-search--matches)).

An entry names a field stored as a column of that name. A field with none is
refused (`loom.resource-index-no-column`): a reference collection (`X id[]`, a
join table already indexed on the referenced id), a value object (one column per
field) or a value-object collection (a child table), any field of a
`shape: document` or event-sourced aggregate, and a contained part's field under
`shape: embedded`.

These feed `manualIndexes` in the IR and land as `CREATE INDEX` in the derived
migration. The advisory lint `loom.index-suggestion` (D-INDEX-SUGGEST) flags
frequently-filtered columns that have no covering index — a hint to add one here.

## Consuming a resource from a workflow

`objectStore` / `queue` / `api` resources are *used*, not persisted to. A
workflow calls them through an **ambient handle** (the resource name, in scope
like `currentUser` / `permissions`) and a **closed per-kind verb vocabulary**:

```ddd
resource files { for: Sales, kind: objectStore, use: s3Bucket }
resource jobs  { for: Sales, kind: queue,       use: rabbit }
resource rates { for: Sales, kind: api,         use: fxApi }
resource mail  { for: Sales, kind: mailer,      use: mailServer }

// inside `context Sales { … }` — a workflow's body lives in a member
workflow archiveOrder {
  create(orderId: Orders.Order id) {
    let order = Order.get(orderId)
    let prev = files.get("orders/" + order.id)        // objectStore
    files.put("orders/" + order.id, { id: order.id }) // json payload
    jobs.enqueue({ event: "archived", id: order.id }) // queue
    let fx = rates.get("/rate/usd")                    // api
    mail.send(order.email, "Archived", "Order " + order.id) // mailer
  }
}
```

Each resource `use:`s a `storage` whose connection settings sit under
`config: { … }` — `storage mailServer { type: smtp, config: { from:
"no-reply@shop.test" } }` — and the hosting deployable lists the resources in
`resources:`.

### Verb vocabulary

| kind | verbs (→ capability) |
|---|---|
| `objectStore` | `put(key, json)`→blob · `get(key): json?`→blob · `list(prefix): string[]`→list · `signedUrl(key): string`→signedUrl · `delete(key)`→blob |
| `queue` | `enqueue(message)`→enqueue · `publish(topic, message)`→publish · `stats(): QueueStats`→stats |
| `api` | `get(path): json`→request · `post(path, body): json`→request |
| `mailer` | `send(to, subject, body)`→send |

The vocabulary is registry-defined (`src/ir/resource-verbs.ts`). Rules:

- **a failed call is a 502** (node) — a resource verb or a call on another
  service's api that fails, a refused mail included, is logged
  (`port_call_failed`) and answers 502 `problem.upstream-failed`, as a failed
  port call does. A `get` of something that is not there (a missing object, a
  404) is not a failure: it answers absent. The route's OpenAPI document lists
  the 502.
- **a call has 10 seconds** (node) — the limit of a port call. One that runs
  longer is given up and fails, so a reaction's delivery spends an attempt and
  is retried. An upload or a download of a `File` takes as long as the file is
  large; an `s3` store that moves no byte for 10 seconds ends it, with the
  502 of a failed call.
- **lexically shadowable** — unlike `currentUser`, the handle is an ordinary
  outer name: a parameter or `let` of the same name shadows it inside its
  scope, and so does a field of the enclosing aggregate, entity, value object,
  workflow or projection. `create(name: string, st: string) { st := st }` next
  to a `resource st { … }` copies the parameter, not the handle, and in an
  aggregate with a `state` field `when state == Waiting` reads the field even
  when a `resource state { … }` serves the context. The field hides the handle
  there; to reach the resource, rename it.

- **workflows only** — resource-ops, and the typed calls of a resource bound to
  an in-system `api` (`orders.getOrderById(id)`), are legal in a `workflow` body (a
  command `create`, an event-triggered `create(e) by …` starter, an `on(e)`
  reactor) and a command/query handler body's statements, and nowhere else
  (`loom.resource-op-outside-workflow`). The legal positions are one declared
  list (`RESOURCE_OP_SITES` in `src/ir/validate/checks/resource-op-positions.ts`)
  and any position it does not name is refused. An aggregate `operation` /
  `create` / `destroy` body, a lifecycle `requires` guard, an invariant, a
  `derived`, any `function` (an aggregate's **or a workflow's**), a repository
  `find` filter, a handler's `return` value **and a `domainService` operation
  body** are all rejected; a projection `on(e)` fold is rejected by
  `loom.projection-fold-impure`, even inside an assignment's value. Only the
  application-layer render
  sites have the resource client in scope, so elsewhere .NET/Java/Phoenix fail
  codegen outright and TS/Python emit an `await` on a helper the file never
  imports, from a function that isn't even async. A domain service is a
  stateless calculator ([`domain-services.md`](domain-services.md)) — the
  workflow owns the transaction and all outbound I/O — so its exclusion is the
  contract, not a backend gap: load or write the blob in the orchestrator and
  pass the value in;
- **capability-gated** — a verb whose capability the bound sourceType doesn't
  offer is an error (`loom.resource-verb-invalid` / the need⊆sourceType check);
- **legal inside a transaction** — a command handler, a `transactional`
  workflow and a reaction each run in one, and a resource call inside runs in
  statement order; the advisory in
  [Resource calls inside a transaction](#resource-calls-inside-a-transaction)
  names each call whose effect does not roll back;
- resource-ops are async; the generated call site awaits the verb helper.

The `api` verbs (`get(path): json` / `post(path, body): json`) are
**untyped** — raw paths in, raw `json` out. That is the right shape for a
third-party API Loom knows nothing about.

When the callee is **another deployable in this same system**, don't use them:
bind the `api` instead of a `storage` and you get a typed call surface with
named operations and a derived request/response — see
[Calling another Loom service](#calling-another-loom-service--use-api) below.
The untyped verbs remain the escape hatch for spec-less external APIs — and
only for them: an `api` resource bound to an in-system `api` has no raw-verb
client, so `orders.get("/orders")` on one is `loom.resource-verb-invalid`. (A
typed surface over an *external* OpenAPI spec is still only proposed —
[`proposals/contract-typed-resources.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/contract-typed-resources.md).)

On `platform: node` a call that puts a message on a `rabbitmq` queue returns
once the broker has confirmed that it holds the message, and fails while the
broker is away. The next call after that connects again.

### Reading a queue's counters and a store's keys

`jobs.stats()` reads a queue's counters and touches no message. It answers the
built-in record `QueueStats` — `depth` (messages ready for delivery) and
`consumers` (consumers attached). A context that calls the verb sees the
record, so it is typed like any payload (`s.depth`) and a handler may return
it. The name is reserved, like every built-in's (`loom.parse-error`).
`files.list(prefix)` answers the keys of an object store under a prefix.

Both are reads, so `policy { read <resource> requires … }` gates them — the
same rule that gates an aggregate's reads, naming a resource of the context
instead. The gate runs ahead of a handler that calls any read verb of the
resource (`get`, `list`, `signedUrl`, `stats`, the `api` `get`) and answers
403 before the read. A gated resource is read from a `queryHandler` or
`commandHandler` only: a workflow body has no caller to check
(`loom.resource-read-gate-placement`). A page body never reaches a resource.

```ddd
policy { read jobs requires currentUser.role == agent }
query JobStats { }
queryHandler JobStats(q: JobStats): QueueStats {
  let s = jobs.stats()
  return s
}
```

```ts
// node — the leading gate, then the rabbitmq client's counters
if (!(currentUser.role === "agent")) throw new ForbiddenError("Forbidden: read jobs requires currentUser.role == \"agent\"");
const s = (await jobs$stats());          // { depth: q.messageCount, consumers: q.consumerCount }
// GET /api/jobs/stats → { "depth": 2, "consumers": 0 }
```

The frozen backends refuse `stats()` and a resource read gate with
`loom.target-frozen-unsupported` (`verb:stats@queue`, `gate:read@resource`).

<!-- gate: `test/fixtures/corpus/resource-verbs.ddd` -->

### Resource calls inside a transaction

A transaction is open in a `commandHandler` body, a `transactional` workflow's
`create`, and every reaction (an `on` handler or an event-triggered `create`).
A resource call there runs **inside** the transaction. That is allowed and it
is the author's decision. Each verb is a **read** (`get`, `list`, `signedUrl`,
the `api` `get`, a typed `GET` on another Loom service) or an **effect**
(`put`, `delete`, `enqueue`, `publish`, the `api` `post`, a typed non-`GET`
call, `send`). A read is never flagged: the body needs its answer. An effect is
not undone if the transaction rolls back, and it has already happened if the
commit fails. The compiler names each effect with the advisory
**`loom.effect-in-transaction`** (under `Suggestions:`; it never fails a
build). A workflow `create` that is not `transactional` and keeps no state opens
its transaction only where it writes, so an effect ahead of that write runs outside
it, but still before the commit: the compiler names it too. A body that writes
nothing gets no hint. If the effect must happen exactly when a command's change commits,
emit an event and make the call in a reactor on that event, which runs after
the commit; a reaction's effect repeats when its event is redelivered, so make
it safe to repeat.

A `queryHandler` runs no transaction, but it is a read: an effect call in it
would happen on every read. The compiler refuses it with the error
**`loom.effect-in-query`**; make the call in a `commandHandler` or a reaction.

### Interface selection

Each `(sourceType, kind)` exposes one or more access **interfaces**
(`sql`/`rest`/`amqp`/`sdk`). A default is derived per resource (native-first:
sql → amqp → sdk → rest), and a verb may override it — e.g. `signedUrl` forces
`rest` (the presigning flow) even though the object store's default is `sdk`.

## What each backend emits

The same vendor-neutral source emits idiomatic native code per backend — the
payoff of the model. Per consumed resource, a client module is emitted and the
verb call sites dispatch to it:

| kind | hono | .NET | Phoenix | Python | Java |
|---|---|---|---|---|---|
| objectStore (`s3`) | `@aws-sdk/client-s3` (+ presigner) | `AWSSDK.S3` | `ExAws.S3` | `boto3` (+ presigner) | `software.amazon.awssdk:s3` (+ `S3Presigner`) |
| queue | `amqplib` | `RabbitMQ.Client` v7 | `AMQP` | `aio_pika` | `com.rabbitmq:amqp-client` |
| api | `fetch` | `HttpClient` | `Req` | `httpx` | `java.net.http HttpClient` |
| mailer (`smtp`) | `nodemailer` | `MailKit` | `Swoosh` (+ `gen_smtp`) | `aiosmtplib` | Jakarta Mail (`angus-mail`) |

An `objectStore` bound to a `localDisk` storage needs no SDK or sidecar: every
backend emits a dependency-free client over a directory in the container
(`<RESOURCE>_DIR`, default `data/<resource>`).

The `mailer` client also has `ses` (the AWS SES SDK; Swoosh's `AmazonSES` on
Phoenix) and `sendgrid` (`@sendgrid/mail` on hono, the `SendGrid` package on
.NET, Swoosh's `Sendgrid` on Phoenix, a plain HTTP post of the v3 mail body on
Python and Java) sourceType variants; `smtp` is the one with a dev sidecar.

Dev `docker-compose` gains a sidecar per object-store / queue / smtp-mailer /
cache storage (MinIO for `s3`, `rabbitmq`, **Mailpit** for `smtp`, valkey for a
`redis` cache); deployables with
no such resources are byte-identical. A sidecar runs under the storage's name, and
every deployable that wires a `mailer` (smtp) or `queue` (rabbitmq) resource gets
that address injected as `<RESOURCE>_URL` (plus a `depends_on` on the sidecar):

```ddd
storage smtp { type: smtp, config: { from: "support@helpdesk.example" } }
resource mail { for: Desk, kind: mailer, use: smtp }
```

```yaml
# docker-compose.yml
  api:
    depends_on:
      smtp:
        condition: service_started
    environment:
      MAIL_URL: "smtp://smtp:1025"
  smtp:
    image: axllent/mailpit:latest
```

Each backend bakes the same URL as its fallback
(`process.env.MAIL_URL ?? "smtp://smtp:1025"`), derived by one helper
(`resourceSidecarUrl`, `src/util/resource-env.ts`) on both sides. A rabbitmq
storage that also carries a channel transport boots without the `guest` account
(broker auth, `channels.md`), so no queue URL is injected for it.

An `s3` storage that declares no `endpoint` runs as a MinIO sidecar that
creates the storage's `bucket` before it reports healthy. Every deployable
wiring an `objectStore` on it gets `<RESOURCE>_URL_ENDPOINT` (the sidecar),
the standard `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_REGION` that
every S3 SDK reads on its own, and a `depends_on: service_healthy`:

```ddd
storage files { type: s3, config: { bucket: "lifecycle" } }
resource shippingFiles { for: Shipping, kind: objectStore, use: files }
```

```yaml
# docker-compose.yml
  api:
    depends_on:
      files:
        condition: service_healthy
    environment:
      SHIPPING_FILES_URL_ENDPOINT: "http://files:9000"
      AWS_ACCESS_KEY_ID: "minioadmin"
      AWS_SECRET_ACCESS_KEY: "minioadmin"
      AWS_REGION: "us-east-1"
```

Each backend's S3 client dials `<RESOURCE>_URL_ENDPOINT` path-style when it
is set (falling back to the storage's declared `endpoint`). With neither, it
talks to AWS with the ambient credentials. `<RESOURCE>_URL_BUCKET` and
`<RESOURCE>_URL_REGION` override the declared bucket and region.

### Endpoint overrides

Every resource client reads the host it dials from one env var, decided per
sourceType in `src/util/resource-env.ts` (`RESOURCE_HOST_ENV`) and read alike by
all five backends. Point it at a fake, a sidecar or a regional endpoint;
unset or empty, the client dials the real provider. On node an empty variable
counts as unset for every resource setting (address, bucket, region, directory,
sender).

| sourceType | host env var | unset |
|---|---|---|
| `s3` | `<RESOURCE>_URL_ENDPOINT` (path-style) | the storage's `endpoint`, else AWS |
| `ses` | `<RESOURCE>_URL_ENDPOINT` (the SES API base) | AWS SES in `<RESOURCE>_REGION` |
| `sendgrid` | `<RESOURCE>_URL_ENDPOINT` (the API root; the client posts to `<root>/v3/mail/send`) | `https://api.sendgrid.com` |
| `restApi` | `<RESOURCE>_URL` | the storage's `baseUrl` |
| `smtp` | `<RESOURCE>_URL` | the storage's Mailpit sidecar |
| `rabbitmq` | `<RESOURCE>_URL` | the storage's broker sidecar |
| `localDisk` | `<RESOURCE>_DIR` (a directory, not a host) | `data/<resource>` |

A call's path is appended to the base URL, keeping any path the base carries:
`baseUrl: "https://pay.example.com/v1"` and `payments.get("/x")` request
`https://pay.example.com/v1/x`.

Credentials stay on each provider's standard variables (`AWS_ACCESS_KEY_ID` /
`AWS_SECRET_ACCESS_KEY` / `AWS_REGION`, `SENDGRID_API_KEY`) or in the
connection URL's userinfo. `test/system/resource-endpoint-env-census.test.ts`
fails on a client sourceType with no row, on a backend client that does not
read its row, and on a provider host spelled in an emitter.

## Who reads an uploaded file

A node deployable with a `File` field serves `POST /api/files` and
`GET /api/files/{key}`. Both go through `host/files.store.ts`, the only module that
touches those objects. The key is not a secret.

A file's `url` opens it as a link, which a browser follows with the session
cookie and no header. So on node the address names the request's tenant whenever
the cookie doesn't imply it (`platform/file-address.ts`):

| The deployable's `tenant:` | `url` |
|---|---|
| `user.<claim>`, in the caller's own tenant | `/api/files/<key>` |
| `user.<claim>`, after a tenant switch | `/api/files/<key>?tenant=<tenant id>` |
| `header "x-tenant"` | `/api/files/<key>?tenant=<tenant id>` |
| `path "org"` | `/<tenant id>/api/files/<key>` |

Which tenant that is:

- For a file answered on its row, the tenant of the row. A handler that reads rows with
  `ignoring tenantOwned`, or in a `with currentTenant` block, answers rows of tenants
  the request doesn't work in. Whoever reads such a row sees the id of its tenant in the
  address, which opens for the members of that tenant only.
- For a file on a row that a policy lets other tenants read, the reader's: they open it
  from where it is shared to.
- For a file answered without its row, copied into another record or selected by a
  projection, the same as on the row it was read from.
- For a value the handler has just saved, the one it was saved in.
- For any other value, the request's.

An address that is kept, in an event or a recorded change, always names the tenant, under
`user.<claim>` and on a shared row as well, because others read it.

A file's key has one shape, the one an upload gives it. A request that sends another is
refused with 422, wherever the file is in it.

The tenant in the address only names it: the caller still has to be a member. A
caller admitted by a registry rung instead gets 400, because that entry needs a
reason (`x-access-reason`) and a link can't send one.
<!-- gate: `test/behavioral/file-link.mjs` -->

| Ask | Answered when |
|---|---|
| download a key a row holds | the caller can read that row: its read scope and `policy { read … requires }`, with the `File` field visible under `mask unless` |
| download a key no row holds | the caller uploaded it, in the same tenant |
| download without a sign-in, on a deployable with `auth: required` | a row of shared data whose aggregate has `policy { read … requires true }` holds the key, and the row and the field are ones a visitor is shown. Any other key, an unknown one included, answers 401 |
| save a row naming a new key | the key is from the caller's tenant, the caller could download it now, and the object exists (else 422); an upload nothing holds is taken for one day ([below](#how-long-an-unused-upload-is-kept)) |

Any other download answers 404, also where the row itself would answer 403: several
rows can hold one key, and a 404 tells nothing about any of them.

A row holds a key when one of the places it declares a `File` stores it: a
field, a list, a value object, a contained part. A key written into a text field
holds nothing, so it changes nobody's access. An event-sourced aggregate holds
every file its events recorded, also one a later event replaced, because its
history keeps them; such a file does not go back to its uploader. It is still
answered only while a visible field of the row shows it.

Finding the rows that hold a key reads an index in every table except one with a
`File[]` field, which is read whole
([`migrations.md`](migrations.md#how-ir-maps-to-tables)). For many files on a
large table, use a contained part with one `File` each.

A file keeps the `name` it was uploaded under, as part of its value: a mask hides
it with the file, and it goes when the file does. The name comes from the
uploader, so the server keeps its last path part without control or
direction-changing characters, 255 characters at most, and builds no key, path or
header from it. A later save does not rename a file the row already holds; one
stored without a name has none.
<!-- gate: `test/behavioral/file-access.mjs` -->

The save is where a new key is checked, before anything is written. A field keeps
the keys it already stores, whoever saves the row; a key moved to another field is
a new one there.

A download answers the stored bytes, and its headers follow one rule for every file
(`answerBytes` in `platform/wire.ts`):

| Header | Value |
|---|---|
| `Content-Type` | the media type recorded at the upload; `application/octet-stream` when that is not one |
| `Content-Disposition` | `inline` for images (not SVG), audio, video, PDF and plain text; `attachment` for the rest |
| `X-Content-Type-Options` | `nosniff` |
| `Cache-Control` | `private, no-store`: who may read a file changes with the row that holds it |

An `<img>` shows an SVG all the same: the disposition counts only when the address
itself is opened.

A client names a file by its `key` alone. The save writes the file's address, type
and size from the upload, or from the row that already holds it, and ignores
what the client sends for them. An answer derives the address from the key, so a
row stored with another address still answers the right one.

A `File` an operation puts only into an event is checked in the same way, by the
save that sends the event. The event may also name a file its row holds or held
until this save. An event a workflow or a handler emits itself is checked as it is raised.

Every refused download is the same 404 as an unknown key. The server mints the
key as `<tenant digest>~<uploader digest>~<uuid>`, so whoever can read a row
sees two digests and no id. A key of another shape (one stored by an older
build) is readable through the row that holds it and cannot be put on a new row.

### How long an unused upload is kept

`POST /files` stores the bytes before any row names them. The server records each
upload in `"<deployable>".__upload`, so one that is never used does not stay:

| Age of an upload nothing holds | What happens |
|---|---|
| up to 24 hours | a save takes it |
| over 24 hours | a save is refused: 422, `field.upload-expired` on the `File` field, "This file was uploaded too long ago. Upload it again." |
| over 48 hours | the hourly cleanup marks it, and a look at least one hour later deletes the file and its record |

- *Holds* covers every place a file can be, in every database of the deployable:
  an aggregate's fields, lists, value objects, parts, document and recorded
  events, soft-deleted rows included; a workflow's state or stream; a folded
  projection; and an event not yet delivered. A change history, an audit entry or
  a stored request answer that repeats a key does not hold the file.
- Once the cleanup finds a file held, it never looks at it again. A file whose row
  drops it later stays until its tenant is purged
  ([`tenancy.md`](tenancy.md#purging-a-closed-tenant)). One dropped within its
  first two days is deleted like an unused upload.
- When a database cannot be read, the cleanup deletes nothing.
- An upload from before the table existed has no record: it can still be taken,
  and it is never deleted.
- Where two deployables keep files in one storage, neither can see the other's
  rows. Their uploads are not recorded, never deleted, and have no time limit.
  The build warns (`loom.storage-files-shared`): give each deployable its own
  `storage` for files.

A frozen backend records no uploads and keeps every one.

## The by-id read cache — `kind: cache`

A `kind: cache` resource caches the single-row read of each aggregate of its
context — the `GET /{id}` read — in the bound storage, and evicts it on every
write.  Lists, `findAll`, criterion and paged reads always go to the database.

```ddd
storage hotCache { type: redis }   // or `type: inMemory` (one deployable, one process)
resource catalogCache { for: Catalog, kind: cache, use: hotCache, keyPrefix: "shop", ttl: 2m }
deployable api { platform: node, contexts: [Catalog], resources: [catalogState, catalogCache], … }
```

One plan (`src/ir/plan/cache.ts`) decides everything a backend renders, so no
backend composes a key or an eviction set of its own
(`test/system/cache-plan-census.test.ts`):

- **Entry key** — `<keyPrefix>:<aggregate>:<hash>:<id>`.  `keyPrefix` defaults
  to `<system>:<context>`; the hash covers the aggregate's wire shape and its
  read stance (the predicates of its restrictions and masks, its derived
  expressions, and the functions they call), so an entry written under one model
  is never read under another: a release that tightens a rule starts empty.
- **Scope in the key.** The entry maps a *scope fingerprint* to the wire answer
  that scope was served.  The fingerprint is every principal member the read
  can depend on: the operating tenant the tenancy floor reads, each
  `currentUser.<claim>` the policy rungs (`when`, `own`) and `mask unless`
  predicates read.  Two callers with equal fingerprints get the same answer by
  construction; one caller's answer is never served to another scope.
- **Eviction** — every write of an aggregate reaches its repository's `save`
  (create, update, operation, workflow / handler / reactor write, soft delete)
  or `delete`; both evict the id's whole entry, every scope at once.  On node
  that happens once the write's transaction has committed, and each write gives
  the id a new *mark* (`<keyPrefix>:<aggregate>:<id>:mark`).  The mark's key
  leaves out the hash, so during a rolling release a write by either build ends
  the other's answers too.  A read stores its answer with the mark it saw before
  it loaded the row, and an answer with another mark does not count.  A mark is
  never used twice, so one the server dropped brings no old answer back.
  Between the write and its commit the id is closed: nothing is stored for it,
  so a process that dies there leaves no old answer.  So once a write has
  answered, no read answers what was there before it.  The other backends keep
  no marks: one that shares the redis with node can still serve an answer that
  was read just before a write, until the entry expires.
- **ttl** — `ttl:` a duration (`60s`, `5m`, `1h`, `1d`), default `60s`.  On node
  it runs for each scope's answer on its own.
- **Entry** — one envelope on every backend, so backends sharing a redis read
  each other's entries: the value under the key is a JSON object mapping each
  scope fingerprint to `{"body": "<the wire answer's JSON text>", "etag":
  "<tag>" | null}`.  A hit answers the stored body and sends a non-null tag
  as `etag`.  An entry that is not a JSON object, or an answer that is not
  such a pair (or whose body is not JSON text), is a miss: the read goes to
  the database and its write replaces the unreadable value.
- **`inMemory` bound** — at most 10 000 entries (one per id).  A write that
  finds the store full drops the expired entries first and is skipped when it
  is still full; a read drops the expired entry it finds.  No backend runs a
  sweep timer.

An aggregate whose answer depends on **other rows** — an `exists` row rule, a
policy function over a referenced row, a field followed through an `X id` — is
read from the database, and so is one that holds a list of ids (`X id[]`:
deleting an `X` takes its id out of the list with no write of the owner), one with a scope, mask or derived field that
reads the clock (`now()`, `today()`: its answer changes with no write), and
event-sourced aggregates, inheritance
hierarchies and aggregates whose reads are recorded (`is readAudited`, or a
disclosure observer that reaches them: a cached answer would go out with nothing
recorded); `loom.cache-read-uncached` (a warning) names each one and why.

The route sets `x-cache-status: hit | miss`, which the e2e matcher
`toBeCached()` reads (`language-reference/18-testing.md`).  A store that is
down never fails a request: the read goes to the database, and a failed
eviction is logged (`cache_unavailable`) and expires at its ttl.  Node also
gives up on a server that does not answer within 500 ms and leaves it alone for
five seconds, so a transaction that writes many rows waits for it once.  It
tries a failed eviction again every second until the server answers.  Until then the process
that wrote reads the row from the database; another replica that still reaches
the server can answer the old value.

| backend | store client (`redis` / `inMemory`) | eviction |
|---|---|---|
| node | `ioredis` / a bounded `Map` with expiry (`cache/by-id-cache.ts`) | `save` / `delete` of every repository class, wrapped once at `createApp` |
| .NET | `StackExchange.Redis` / a bounded `ConcurrentDictionary` with expiry (`Infrastructure/Caching/ByIdCache.cs`) | a `DispatchProxy` decorator over `I<Agg>Repository`, registered in DI |
| Java | Lettuce / a bounded `ConcurrentHashMap` with expiry (`config/ByIdCaches.java`) | the repository's `save` / `delete`, after commit when a transaction is active |
| Python | `redis.asyncio` / a bounded dict with expiry (`app/host/by_id_cache.py`) | the repository's `save` / `delete`, wrapped at app startup |
| Phoenix | `Redix` / a bounded ETS table with expiry (`lib/<app>/by_id_cache.ex`) | the repository's insert / update / delete, after commit through `PostCommit` |

A backend that sends an `ETag` on `GET /{id}` (node) stores it in the
answer; the others store `null`.

**Every writer evicts.** Eviction runs in the process that writes, so the
validator refuses the topologies in which a write could leave a cached answer
stale:

- `loom.cache-writer-not-evicting` — a deployable hosts the cached context on
  the database the cache is filled from but does not list the cache resource.
  List it: the deployable then evicts on every write.
- `loom.cache-in-memory-shared` — an `inMemory` cache resource is listed by
  more than one deployable.  Each process keeps its own map; use a `redis`
  storage instead.

An `inMemory` store is per process, so a deployable that lists one runs as a
single instance.  The Helm chart refuses to render it with `replicas` above 1.
The raw `k8s/` manifests pin `replicas: 1`, and the dev compose runs one
container per service; scaling either by hand (editing the manifest,
`docker compose up --scale`) is outside what the generator can check, so
keeping one instance there is the operator's job.

The node read, for `Item is tenantOwned` and a `cost` masked unless
`currentUser.role == manager`:

```ts
// <api>/routes.ts — GET /{id}
const cacheScope = JSON.stringify([userOf(this.#work.caller).operatingTenant, userOf(this.#work.caller).role]);
const cached = await itemCache.read(id, cacheScope);
if (cached) {
  if (cached.etag !== null) c.header("etag", cached.etag);
  c.header("x-cache-status", "hit");
  return c.json(cached.wire as z.infer<typeof ItemResponse>, 200);
}
const found = await repo.findById(Ids.ItemId(id));
// … 404, masks, etag …
await itemCache.write(id, cacheScope, JSON.stringify(out), versionETag(found.rowVersion));
c.header("x-cache-status", "miss");
```

A `redis` storage a wired cache uses gets a `valkey/valkey:8-alpine` sidecar
in the dev compose, and the deployable gets `<RESOURCE>_URL`
(`redis://<storage>:6379`).  A redis storage that also carries a channel
transport shares its password-locked valkey, and the URL carries the password.

## Calling another Loom service — `use: <Api>`

The two things a `resource` can bind are not symmetric:

| `use:` target | what it is | who knows the address |
|---|---|---|
| a `storage` | infrastructure Loom does **not** own — S3, RabbitMQ, someone else's REST API | only you. It rides `config: { baseUrl: … }` |
| an `api` | infrastructure Loom **does** own — a sibling deployable in this system `serves:` it | Loom. Both the address *and* the operation set are derivable from the model |

So when the callee is another Loom deployable, bind the **api**, not a storage:

```ddd
system Acme {
  subdomain Core {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string  status: string }
    }
    context Shipping has handlers {
      aggregate Shipment is optimisticallyConcurrent, has crud { orderCode: string  status: string }
      workflow fulfil {
        create(orderId: Orders.Order id) {
          let o = orders.getOrderById(orderId)     // typed in-system call
          send CreateShipment { orderCode: o.code, status: "Pending" }
        }
      }
    }
  }
  api OrdersApi has routes(of: Core)
  storage primary { type: postgres }
  resource ordersState   { for: Orders,   kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  resource orders        { for: Shipping, kind: api,   use: OrdersApi }

  deployable ordersSvc {
    platform: node   contexts: [Orders]   resources: [ordersState]
    serves: OrdersApi port: 3000
  }
  deployable shippingSvc {
    platform: python contexts: [Shipping] resources: [shippingState, orders] port: 3001
    serves: none
}
}
```

A call whose answer the body does not read may be written as a statement
(`orders.shipOrder(orderId)`). The statement form renders on `platform: node`; a
frozen backend refuses it (`loom.target-frozen-unsupported`), and takes
`let x = orders.shipOrder(orderId)`.

No URL is written anywhere in that source. `docker compose` gets the wiring:

```yaml
  shipping-svc:
    environment:
      ORDERS_URL: "http://orders-svc:3000"
    depends_on:
      orders-svc:
        condition: service_healthy
```

and the generated client reads the same `<RESOURCE>_URL` variable — both sides
go through one helper (`resourceEnvUrlVar`), so the injected name and the read
name cannot drift.

### What gets generated

The caller gets one typed function **per operation the callee actually mounts**,
in a module of its own (`resources/api-clients.ts`, `app/platform/resources/api_clients.py`,
`Resources/ApiClients.cs`, …):

```ts
// shipping-svc/resources/api-clients.ts  (excerpt)
export const ordersBaseUrl = process.env.ORDERS_URL ?? "http://localhost:3000";

export const OrderResponse = z.object({
  id: z.string(), code: z.string(), status: z.string(), version: z.number().int(),
});

export async function orders$getOrderById(id: string): Promise<z.infer<typeof OrderResponse>> {
  const url = new URL(`/api/orders/${encodeURIComponent(String(id))}`, ordersBaseUrl);
  const res = await fetch(url, { method: "GET" });
  if (!res.ok) throw new RemoteCallError("orders", "getOrderById", res.status);
  return OrderResponse.parse(await res.json());
}
```

Both halves are **derived, not written**: the path from the same operation
derivation the callee's own routes answer to, and the response schema from the
same wire-shape walk the callee serializes with. That is the difference from the
untyped `get(path): json` verbs — a hand-written `"/orders/{id}"` compiles clean
and 404s at runtime; this cannot.

The call site is checked all the way through. `let o = orders.getOrderById(id)`
binds `o` to the callee's aggregate type, so `o.code` type-checks and `o.nope`
is a compile error in your `.ddd`, not a runtime `undefined`.

### Per-backend shape

| | client module | boundary check |
|---|---|---|
| hono | `resources/api-clients.ts` | `zod.parse` |
| python | `app/platform/resources/api_clients.py` | pydantic `model_validate` |
| .NET | `Resources/ApiClients.cs` | `JsonSerializer` + null guard |
| java | `ApiClients.java` | Jackson 3 `readValue` |
| phoenix | `<App>.Resources.ApiClients` | atom-key projection of the wire shape |

The .NET and Phoenix checks are **weaker than their siblings**, and the
difference is worth knowing: zod and pydantic raise on a missing required field;
System.Text.Json binds it to a default, and the Elixir projection lands it as
`nil`. All five reject a non-2xx status.

All five are gated at runtime, not just at compile: `api-call-e2e` boots the
generated caller and callee as separate processes **with separate databases** —
the isolation is what makes the assertions mean anything — and covers both
directions of the call (`npm run test:api-call`,
`LOOM_API_CALL_CALLER=<backend>`):

- a **read** round-trip: the caller persists a value only the callee could have
  supplied;
- a **write**: the caller creates a row through the client, verified by querying
  the *callee*, whose database the caller cannot otherwise reach;
- a **collection** read, and a `404` both raising (plain `getById`) and binding
  as a value (absence union).

### What each operation returns

The client's return type is derived from what the callee **actually sends**, which
is not always the aggregate — three of these differ from the obvious guess, and
all three were shipped wrong before a gate pinned them:

| callee operation | wire | client returns |
|---|---|---|
| `create` | `201 { id }` | the id envelope — **not** the whole entity |
| `getById`, or an operation declaring `: T` | `200` entity | the entity |
| a read declaring `T?` / `T or NotFound` | `200` entity, absence on `404` | the entity or `null`/`None`/`nil` |
| the auto `findAll`, or a `paged` find | `200 { items, page, pageSize, total, totalPages }` | the paged envelope |
| a find declaring `T[]` | `200` bare array | an array of the record |
| `destroy`, or an operation declaring **no** `: T` | `204`, no body | nothing (`void` / `None` / `:ok`) |

The last row is the one that bites: an operation without a declared return answers
`204` with an empty body, so its client returns nothing. Typing it as the
aggregate — the intuitive default — makes the client parse a schema against an
empty body and throw at runtime while compiling perfectly on both sides.

These are held by `test/ir/api-surface.test.ts`, which scrapes the emitted Hono
routes and compares, per operation, both the absolute method+path and the *shape*
of the success body against what the client parses. It is checked against the
generated source rather than against this table, so the two cannot drift.

### Rules

- The bound api must be served by **exactly one** backend deployable in the
  system — `loom.resource-api-unserved` / `loom.resource-api-ambiguous-server`
  otherwise, so a client is never generated against a guess.
- A deployable may not bind an api it serves itself
  (`loom.resource-api-self-call`) — compose rejects the `depends_on` cycle.
- `use: <Api>` is only meaningful on `kind: api`
  (`loom.resource-api-target-kind`).
- Failures raise, they do not return a sentinel. Each backend's client throws a
  status-carrying `RemoteCallError` / `RemoteCallException`.

### A call inside a workflow runs in a reaction

Between deployables a workflow asks through the api and tells through events;
a `send` never crosses deployables. A typed call to another deployable sits
inside a reaction (`on(e: …) by key`, or an event-started `create`), which is
a durable listener: its transaction commits the state write and the inbox
claim, and the call is retried with backoff and then dead-lettered like any
listener failure.

- **It carries an effect key.** A mutating call (`POST`, `PUT`, `PATCH`,
  `DELETE`) sends `Idempotency-Key: <base>:<operation>:<position>`, where the
  position counts the body's calls from 0. The base is a digest of the id of
  the message that started the reaction and the handler it runs, else of the
  `Idempotency-Key` the workflow's own request carried, its caller and the
  workflow, else a fresh id for the one execution. A workflow start that a
  `send` reaches takes that send's own key as its base. A body run again for the
  same message, or for the same caller's request, sends the same keys in the
  same order; two reactions to one event, or two callers, never share one.
- **The callee answers each key once.** A deployable another deployable calls
  keeps a `__idempotency_key` table in its deployable migration chain, keyed by
  the caller's principal and the key. The same key with the same request
  replays the first answer; with a different request it answers `422`; while
  the first request still runs it answers `409`. A server failure (`5xx`), a
  `429` and a commit the database refused (`409` `problem.concurrent-write`) keep
  no answer, so a retry runs again. Keys are kept 24 hours. A request without
  the header runs as before.
- **Retries keep the key.** A network error, a `5xx` or a `429` is tried again
  with the same key under the one retry policy (5 attempts, backoff from
  500 ms doubling); any other `4xx` is final. The 10-second limit of a call
  covers its attempts together.
- **A failure fails the reaction.** A call that fails for good raises
  `RemoteCallError`, and the reaction fails like any listener: its trigger is
  retried with backoff, then parks as a dead letter. There are no outcome arms
  to match on. Undoing what earlier blocks did is an explicit reaction to a
  failure event ([`workflow.md`](workflow.md#sequences-and-compensation)).

```ddd
workflow fulfil {
  on(e: ShipmentRequested) {
    let first = orders.createOrder({ code: e.code, status: "Draft" })
    let second = orders.createOrder({ code: e.code + "-B", status: "after " + first.id })
    send MarkFulfilled { code: e.code }
  }
}
```

```ts
// shipping-svc/http/workflows.ts (excerpt)
beginEffectKeys(message.id);
const first = (await orders$createOrder(({ code: e.code, status: "Draft" })));
// shipping-svc/resources/api-clients.ts (excerpt)
const key = nextEffectKey("orders.createOrder");
const res = await upstreamCall("orders", "createOrder", (signal) => remoteFetch(url, {
  method: "POST",
  headers: { ...keyHeader(key), "content-type": "application/json" },
  body: JSON.stringify(body),
  signal,
}));
```

A message redelivered after the reaction died between the call and its own
commit calls `orders` again with the same effect key, and `orders` replays the
first `201`: one order. The keys and the store render on `platform: node`; the
frozen backends send no key and keep no answers.

#### A reaction that dies after a call

A reaction that dies between a call and its own commit is delivered again: the
inbox claim is in the same transaction as the state write, so the redelivery
finds no claim and runs the reaction from its start. Each call sends the key
it sent before the crash (the base is the message id), so the callee replays
its answer and no call takes effect twice.

### Absence

A typed client call answers the callee's declared response: `getOrderById` is
`Order` with 404 among its error statuses, so absence there is an error the
client raises (`RemoteCallError` / `RemoteCallException`).  Repository reads
never return an absence union (`find` declarations are removed —
[D-FINDDECL-REMOVED](decisions/D-FINDDECL-REMOVED.md)).

## Custom source types (out-of-tree)

A `packages/*` package contributes a custom sourceType declaratively via its
`package.json` `loom` manifest — no plugin code runs to register the descriptor:

```json
"loom": {
  "kind": "sourceType",
  "sourceType": {
    "name": "clickhouseCloud",
    "supports": { "database": { "capabilities": ["query"], "interfaces": ["sql"] } },
    "configKeys": [{ "name": "endpoint", "type": "string", "required": true }]
  }
}
```

Registered at CLI startup (`bootSourceTypePlugins`) alongside out-of-tree
backend discovery; trusted like any installed package.

## Related

- [`architecture.md`](architecture.md) — `storage`/`resource` in the layered composition model.
- [`language.md`](language.md) — declaration grammar.
- [`generators.md`](generators.md) — per-backend emission detail.
- [`workflow.md`](workflow.md) — workflow bodies (where resource-ops live).
- [`proposals/contract-typed-resources.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/contract-typed-resources.md) — proposed typed call surface over a `kind: api` resource.
