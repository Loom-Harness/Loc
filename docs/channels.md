# Channels — cross-deployable eventing over external brokers

A `channel` is a named delivery contract over a context's published events:
which events it `carries:`, whether each envelope goes to every consumer
(`delivery: broadcast`) or one of N competing consumers (`delivery: queue`),
and how long it is kept (`retention: ephemeral | work | log`, required — a
channel without it is the error `loom.channel-retention-missing`), with an
optional `key:` naming the partition/ordering field. The contract names no
transport — a system-scope `channelSource` binds a channel to a broker
`storage` (`redis` / `rabbitmq` / `kafka`), and each deployable lists the
bindings it wires in its `channels:` clause. With no `channelSource`, events
stay on the in-process dispatcher (the monolith/test default, byte-identical
output); adding a binding is what activates a broker. Consumers keep their
existing surface — `on(e: Event)` reactors and event-triggered
`create(e: Event) by` workflow starters — and event references resolve
system-wide, so the consuming deployable need not host the producing context.

A channel is a **topic**: transport only. It is never a recipient and names no
tenant — a `tenant:` clause in a `channel` block is a parse error that says so.
In a system with tenancy, an event's tenant is per-message metadata: each message
carries the tenant of the frame that emitted it, on its delivery row and on its
envelope (`tenantid`), and the listener runs in that tenant. A request's emit
carries the tenant it operates in; a reaction's emit carries the tenant of the event
it reacts to; a timer's tick carries none. To raise an event in another tenant,
write `with currentTenant = x { emit … }`: the emit passes only while
`x` is a partner of the sending tenant (403 otherwise), writes a `cross_org_emit`
audit line on the sending side, and is delivered into `x` carrying only the
system and the sending tenant — never the sending user
([`tenancy.md` § Events between partner tenants](tenancy.md#events-between-partner-tenants)).

Design record: [`old/proposals/channels.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/channels.md) Part I;
signed-off broker design:
[`new-plan/archive/missions/M-T4.4-broker-eventing-design.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/archive/missions/M-T4.4-broker-eventing-design.md).

```ddd
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        customerId: string
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { order: id, at: now() }
        }
      }
      published event OrderPlaced { order: Order id, at: datetime }
      channel Lifecycle { carries: OrderPlaced  retention: ephemeral }      // delivery defaults to broadcast
    }
  }
  subdomain Fulfilment {
    context Shipping has handlers {
      // `unchecked`: the order lives in another deployable, so the save stores the id as given
      aggregate Shipment is optimisticallyConcurrent, has crud { orderRef: Orders.Order id unchecked  status: string }
      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {          // starts on the foreign event
          send CreateShipment { orderRef: p.order, status: "Pending" }
        }
      }
    }
  }
  storage sales { type: postgres }
  storage shipping { type: postgres }
  storage bus { type: redis }
  resource ordersState   { for: Orders,   kind: state, use: sales }
  resource shippingState { for: Shipping, kind: state, use: shipping }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: node contexts: [Orders]   resources: [ordersState]   channels: [lifecycleBus] port: 3000   serves: none
}
  deployable shipApi  { platform: node contexts: [Shipping] resources: [shippingState] channels: [lifecycleBus] port: 3001   serves: none
}
}
```

`generate system` provisions the broker as a compose sidecar and injects the
credentialed URL into every wired deployable as `CHANNEL_<NAME>_URL`
(the channelSource name, upper-snaked) — the one seam every driver consumes:

```yaml
  ship_api:
    depends_on:
      bus: { condition: service_healthy }
    environment:
      CHANNEL_LIFECYCLE_BUS_URL: "redis://:dev-bus@bus:6379"
  bus:
    image: valkey/valkey:8-alpine
    command: ["valkey-server", "--requirepass", "dev-bus"]
```

An `Order.place()` on `salesApi` publishes the event to the broker;
`shipApi`'s consumer loop receives it and spawns the correlated `Fulfil`
instance + `Shipment` in its own database.

## Broker matrix

The channel's `delivery` × `retention` pair must be realisable by the bound
storage type (`loom.channelsource-incompatible` otherwise; single source of
truth in `src/util/channels.ts`, shipped combos in
`src/util/channels.ts` `SHIPPED_COMBOS`, binding resolution in
`src/ir/plan/channel-bindings.ts`). All cells ship on **all five
backends** (node/Hono, python/FastAPI, dotnet, java/Spring Boot,
elixir/Phoenix):
<!-- tracked: #6018 — a booted check of every delivery × retention cell on each backend; each backend's redis, rabbit and kafka suites (`test/e2e/channels-e2e*.test.ts`) boot its transports -->

| `delivery` | `retention` | Transport | Compose image (§6a licensing) |
|---|---|---|---|
| `broadcast` | `ephemeral` | `redis` (also `inMemory` in-process) | `valkey/valkey:8-alpine` (BSD-3 — never the relicensed `redis:` images) |
| `queue` | `ephemeral` | `rabbitmq` | `rabbitmq:4-management-alpine` (MPL 2.0) |
| `queue` | `work` | `rabbitmq`, `kafka` | as above / `apache/kafka` (Apache 2.0, KRaft — never bitnami) |
| `broadcast` | `log` | `kafka` | `apache/kafka` |

Any other storage type is **not** a channel transport — binding one (e.g.
`postgres`) is rejected by `loom.channelsource-transport-invalid`.

Per-backend drivers — plain official clients, free/OSS only (no MassTransit,
no framework buses; re-checked per version bump):

| Backend | redis | rabbitmq | kafka |
|---|---|---|---|
| node (Hono) | `ioredis` (MIT) | `amqplib` (MIT) | `kafkajs` (MIT) |
| python | `redis` asyncio (MIT) | `aio-pika` (Apache-2.0) | `aiokafka` (Apache-2.0) |
| dotnet | `StackExchange.Redis` (MIT) | `RabbitMQ.Client` (Apache-2.0) | `Confluent.Kafka` (Apache-2.0) |
| java | Lettuce (Apache-2.0) | `amqp-client` (Apache-2.0) | `kafka-clients` (Apache-2.0) |
| elixir | Redix (MIT) | hex `amqp` (MIT) | brod (Apache-2.0) |

Dependencies are wiring-gated: a project with no wired channel is
byte-identical to one generated before the feature existed.

## Event routing — the channel plan

For each deployable, `channelPlan` (`src/ir/plan/channel-plan.ts`) decides
where every event goes, and each backend renders that decision with its own
broker client and dispatcher. An event a hosted context raises takes one of
four routes:

| Route | When | Delivery |
|---|---|---|
| `inline-local` | no durable channel carries it, no wired binding carries it, and (on node) no in-process listener consumes it or only `ephemeral` channels carry it | in-process, after commit, at most once |
| `outbox-local` | a hosted `retention: log \| work` channel carries it, or (on node) a hosted in-process listener consumes it and no channel carries it; no wired binding carries it; and the deployable has an outbox tier | written to `__outbox` in the raising transaction; the relay redelivers it in-process |
| `broker-inline` | a wired binding carries it, its channel is `ephemeral` | published by the tee after commit, at most once |
| `broker-outbox` | a wired binding carries it, and a channel carrying it is durable | written to `__outbox`; the relay publishes it |

**Listeners are durable on node unless the model chose otherwise.** Every
in-process listener of an event no wired binding carries — a projection fold, a
workflow `on`, an event-started `create` — is delivered through the outbox when
no channel carries the event, or when a `retention: log | work` channel does:
retried with backoff, deduped on the consumer inbox, and parked after the retry
policy is spent. An event carried only by `retention: ephemeral` channels is
the exception: its listeners, server-side ones included, are at most once. They
run inline after the commit, a failure is logged `reactor_failed` and not
retried, and nothing parks. While any channel carrying the event is durable,
its server-side listeners stay durable and only the readers of the ephemeral
channel (browsers, other deployables on it) are at most once. This is why
`retention:` is required: a channel added with a default would silently make
an event's durable listeners lossy. `listenerDurableEvents` names the
listener-durable events from the target's `durableListeners` fact and the
channels' retention; the plan unions them into the deployable's durable set, so
the outbox tier, the inbox and the delivery rows follow from the one answer.
An inline listener runs as the system principal, in the tenant the event was
raised in (between two tenants: the delivered-into tenant, with no user), as a
relayed one does. A relayed listener runs at the isolation its workflow
declares, and the relay revives the drained payload to the event's declared
field types before the listener sees it. The other four backends keep the inline
at-most-once delivery for every event no durable channel carries.

The plan also decides:

- **Local fan-out.** A broker-carried event does not run local subscribers
  in-process; they receive it from the broker. A durable event is the
  exception when only an `ephemeral` channel of its is wired: its local
  subscribers keep their own delivery rows, and the inbox claim drops the
  broker's copy.
- **Foreign channels.** A wired channel declared in a context the deployable
  does not host joins its subscription routing with the channel's real
  `delivery` and `retention`.
- **Consumer.** A deployable runs a broker consumer when it wires a binding and
  a hosted reactor, event-triggered `create` or projection fold consumes an
  event that binding carries.
- **Outbox tier.** A deployable captures its durable events (a durable channel carries
  them, or on node a hosted listener consumes them and not only `ephemeral` channels
  carry them) and runs the relay when it either consumes events in-process (a reactor,
  event-triggered `create` or projection fold in any hosted context) or a wired
  binding carries one of its durable events. It then captures every hosted durable
  event. With no in-process consumer the tier is the producer-only shape: every drained
  row goes to the broker. On node the relay runs wherever the app has the outbox table:
  also for an app whose only durable events come off a broker, and for one that lost its
  last listener, whose open rows it parks.
- **A broker event is retried like a local one.** On node, an event that arrives on
  a `retention: log | work` channel is not handed to its listeners by the broker
  consumer. The consumer writes one outbox row per local listener, under the
  envelope id, and the relay delivers each: retried with backoff, parked as a dead
  letter the app lists and can retry. So every listener has one retry policy on
  every broker; the broker's own dead-letter queue holds only messages the app could not
  take at all. An event on `ephemeral` channels only stays at most once.

```ts
// host/channels.ts
if (!(await queue?.(event, envelope, origin))) await dispatcher.dispatch(event, origin);
```

  The envelope's `id` may be any text. One that is no uuid is kept as the uuid that the
  envelope's `source` and `id` always give, so a second delivery is recognised, and two
  senders may each use `1`. An envelope without an id is a new event every time.

- **Dedupe.** Every in-process consumer of a durably delivered event (on node,
  every in-process consumer of an event no broker carries and not only
  `ephemeral` channels carry) — a
  projection fold, an event-triggered `create`, an `on` handler of a
  state-based or event-sourced workflow — claims the envelope `id` in the
  consumer inbox, in the transaction that applies it, whether the channel is
  hosted or foreign (`ChannelPlan.receivesDurable`,
  [D-CONSUMER-INBOX](decisions/D-CONSUMER-INBOX.md)). A redelivery applies
  once, on one replica or on two at the same time.  A deployable whose
  consumers claim carries the inbox table and starts its purge at boot
  (`deployableNeedsInbox`).
- **One application however many replicas.** Rabbitmq and kafka hand a message
  to one replica of a deployable (its consumer group). Redis pub/sub has no
  group and hands every replica a copy, so on node the listeners of an event a
  redis broadcast binding carries claim its envelope id in the consumer inbox,
  and one replica applies it. The browser stream still writes on every replica.

```ts
// the fold, on each replica
const claimed = await tx.execute(sql`insert into __inbox (consumer, event_id, received_at) values (…) on conflict do nothing`);
if (claimed.rows.length === 0) return;
```

`test/system/channel-plan-census.test.ts` ratchets the emitter code that still
derives these answers itself; the count only goes down.

## The wire — CloudEvents 1.0

Every broker-published event rides a [CloudEvents 1.0](https://cloudevents.io)
JSON envelope, built and parsed per backend from one pinned field list
(`DELIVERY_ENVELOPE` in `src/ir/plan/delivery.ts`): `specversion`,
`id`, `type` (`<Context>.<Event>`), `source` (`/<namespace>/<Context>`),
`time`, `datacontenttype`, `channel` (`<namespace>.<Context>.<Channel>`, the broker address), `data` (the event's existing wire
shape — no second DTO), plus optional `partitionkey` (the `key:` field value),
`correlationid`, `scopeid`, `tenantid` (the event's tenant: the consumer runs the
listener in it, as the system principal of that tenant) and `causedby` (the user
behind the event, audit and logs only; absent on a delivery between tenants). A
Hono producer's envelope parses byte-for-byte in a
Python/.NET/Java/Phoenix consumer; a conformance fixture pins the shape.

**Delivery uniformity:** the channel defines the semantics, the binding only
picks the machinery — so when a channel is broker-bound, **all** consumption
of its events rides the broker, including consumers co-located with the
producer (the local fan-out for those events is dropped). A local shortcut
would break `queue`'s one-of-N promise the moment a second replica exists.
Unbound channels keep today's direct in-process fan-out.

**Producer split (§5):** durable events (`retention: work`/`log`) are recorded
in `__outbox` inside the write transaction and published by the relay on
drain, with the **outbox row id as the envelope `id`** — which doubles as the
consumer-side idempotency key (a redelivered envelope is a no-op). Each
consumer claims `(consumer, event_id)` in the consumer inbox, `__inbox`,
in the transaction that applies the event, under the key
`<context>/<fold|create|on>/<owner>.<event>`. A claim that inserts no row
skips the event, and a failed application rolls its claim back
([D-CONSUMER-INBOX](decisions/D-CONSUMER-INBOX.md)). The inbox purge, started
at boot, deletes claims older than the outbox's retention window.

**External side effects are at-least-once.** The claim makes a handler's
database effects happen once. A side effect outside the database — a resource
call (email, object store, a REST `api` call) or the broker publish of an
ephemeral event — runs inside the claimed transaction but is not part of it:
if the transaction rolls back after it ran (a later statement fails, the
process dies before commit), the redelivery runs it again. A side effect that
must happen exactly once needs its receiver to dedupe it.
`ephemeral` events publish inline post-dispatch (the tee). Backends without a
prior outbox tier (java, elixir) gained one with their rabbit legs.

**Fold failures:** on the request path a failing projection fold is logged
`reactor_failed` and isolated. A fold run by a broker consumer fails the
delivery after its siblings and the event's reactors have run, so the message is
retried and parked like a reactor's; the fold's inbox claim commits with its row,
so the redelivery folds once.

**Reactor failures:** a local reactor that throws on the request path never
fails the command that raised its event. It is isolated and logged
`reactor_failed` ([workflow.md § Reactor failures](workflow.md#reactor-failures)),
and it is not retried there. Retry is the durable tier's job: a `work`/`log`
event's reactors run from the relay or the consumer, both of which keep the
raising dispatcher, so a failure is redelivered and finally dead-lettered.
On node every listener of an event no broker carries is durable unless only
`ephemeral` channels carry the event; pick `retention: work` for a reaction
that must eventually happen, such as sending a CSAT survey mail.

**What a reactor raises** takes the same routes as what a command raises,
whichever path ran the reactor (on the request, from the outbox relay, or from
the broker consumer): a projection folds it, a durable channel stores it in
`__outbox`, a wired binding publishes it and a browser feed receives it. On node
the generated boot passes `createInProcessDispatcher` a `raise` wrapper that
holds those layers, so a handler never publishes into the bare in-process
dispatcher.

### Delivery rows on node

On node, with either persistence adapter, a durable event's commit
writes one `__outbox` row per destination, not one per event. The rows are the plan fact `deliveryRows`
(`src/ir/plan/delivery.ts`): one per in-process listener (a projection fold,
a workflow `on`, an event-started `create`) of an event no durable broker
channel carries, and one per listed channel that carries it, an `ephemeral` one
included: an event on a durable and an ephemeral channel reaches the readers of
both, under one message id. A publish to the ephemeral channel is at most once
(a refusal is logged `channel_publish_failed` and the row is done). An event is durable here when a
hosted `retention: log | work` channel carries it, or a hosted listener
consumes it and not only `ephemeral` channels carry it, so a model with no
channel at all still delivers its listeners through these rows. Every row of one raise shares a
`message_id`, which is the event id each listener claims in the consumer inbox,
and a keyed listener's row carries its `order_key` (the handler's `by`, or the
projection's `key:` field).

The delivery columns are added to `__outbox` beside the original ones, each
nullable or defaulted, so an existing table reaches the shape through an
additive `migrate add`:

| Column | Holds |
|---|---|
| `position` | insertion order (`bigserial`); the pick orders by it |
| `message_id` | the message every row of one raise shares; the inbox claim key |
| `kind`, `destination` | `listener` and the listener's consumer key, or `channel` and the broker address |
| `order_key` | the listener's key; null for a keyless listener and a channel row |
| `tenant_id`, `origin` | the event's tenant and its origin (the copy of the principal that raised it, with no user after a delivery between tenants), on a deployable with auth |
| `correlation_id`, `causation_id`, `reply_to_run` | written by the command outbox and the run driver |
| `next_attempt_at`, `last_error` | the row's backoff and its last failure |

The relay takes one row per transaction with the plan's pick
(`deliveryPickSql`): the oldest due row that no other delivery holds
(`FOR UPDATE SKIP LOCKED`), skipping a keyed row while an older undelivered row
of the same consumer and key exists, a parked one included. The consumer is the
projection or the workflow, across all the events it listens to
(`consumerDestinations`): an `on` waits while the `create` that starts its
instance is tried again. It delivers the
row inside a savepoint to the one listener or channel it names, and marks it
done (`dispatched_at`) in the same transaction, so the listener's effects, its
inbox claim and the done mark commit together. A failure rolls the savepoint
back, increments `attempts`, sets `last_error` and backs the row off
(`next_attempt_at`, see [Retries on node](#retries-on-node)); when its attempts
are spent the row parks (`dead_at`). A parked row holds back the later rows of its key for
its projection or workflow only: other keys, and the other listeners, keep
flowing. A row written before the delivery columns existed has no destination
and parks at once, so it shows as a dead letter. The browser frame of a relayed
event streams once, after its first row's listener succeeded.

The other four backends write one row per event and deliver it to every local
listener, as below.

#### Lanes on node

One process delivers up to 8 rows at once, each in a lane and a transaction of its own,
and at most 2 of them to one destination. A listener that waits for a slow or
hanging service holds its own 2 lanes; the other destinations go on. Order
does not change: a later row of a key is not picked while an older one is on
its way. A channel's rows go out one at a time, because a broker keeps the order it is
published in, and so do the folds of one projection, which would wait for one
row. The folds of a projection without a key keep their order this way too, as
long as none fails and one replica runs.

Each lane holds a database connection for as long as its delivery runs, so a
process has at most two lanes fewer than its pool has connections, and always
one. The pool is `DATABASE_POOL_MAX`, 10 by default, and on `persistence:
mikroorm` the `pool` of `mikro-orm.config.ts`. With 3 connections or fewer there is one lane, and a hanging listener holds up the
others again. Slow calls to four or more different destinations at once can also
fill all 8 lanes.

```ts
// host/outbox.ts
/** The channels and folds: their messages go out one at a time. */
const ONE_AT_A_TIME: ReadonlyMap<string, readonly string[]> = new Map([["Ledger/fold/Trail.Ledger.Posted", ["Ledger/fold/Trail.Ledger.Posted"]]]);
```

#### Retries on node

A failed delivery is tried 12 times. The wait after the first failure is 1
second and doubles, up to 15 minutes, which makes about half an hour in all:
longer than a mail server or another service takes to restart.
`OUTBOX_MAX_ATTEMPTS` sets another number for a deployment (`1` never retries;
a missing, non-numeric or non-positive value is 12).

Three kinds of failure park the row at its first try, because the next one would
fail as well, and the row would hold back its key meanwhile:

- the listener's own rule refuses it: a `precondition` or an `invariant` does
  not hold;
- the stored event does not decode: it was written in an older shape;
- it enters a tenant that is closed. A tenant with no registry row is retried.

```ddd
workflow Fulfil {
  create(e: OrderPlaced) by e.order {
    precondition e.customerId != "blocked"   // refused: parks at once
    mail.send(e.email, "Thanks", e.code)     // fails: tried for half an hour
  }
}
```

A relay takes only the rows whose event and destination its version of the app has:

```ts
// platform/outbox.store.ts, in the pick
where d.dispatched_at is null and d.dead_at is null
  and (d.type, d.destination) in (('Orders.OrderPlaced', 'Billing/create/Bill.Orders.OrderPlaced'))
```

Another row waits and spends no attempt: during a deploy another version beside this one
may have its listener or channel. One hour after the row was written, one that nobody
has delivered parks with `no destination: this app has no '…' for …`. So a listener you
remove leaves its open deliveries among the dead letters. A `retry` of one that no
version delivers parks it again at the next poll.

An event on a broker waits the same way. Beside a new version that has added an event to
a durable channel, the old one still takes messages off the shared queue:

```ddd
channel Lifecycle { carries: [OrderPlaced, OrderCancelled]  delivery: queue  retention: work }  // OrderCancelled is new
workflow Undo {
  orderId: Orders.Order id
  create(e: Orders.OrderCancelled) by e.order { send NoteRefund { order: e.order } }
}
```

```ts
// host/channels.ts of the old version: OrderCancelled is not a type it carries
await keep(b.address, envelope);   // a row of the outbox, to `Billing/received/shop.Orders.Lifecycle`
```

The new version makes one row per listener of it, as if it had just come off the broker, but
after the events that other replicas have delivered meanwhile. If no version takes it
within the hour, it is a dead letter of the context that listens on the channel, and says
`this version of the app does not know Orders.OrderCancelled on the channel it came from; deploy the
newer version, or discard the letter`. A `retry` delivers it once the new version runs. The log warns
once per event type, when the first one comes and when the first one parks, not per event. A version that carries the event and has no listener for it drops
such rows and letters, within five minutes, so they do not pile up. Until it is
deployed, each one is a letter, and [no clean-up deletes a letter](#outbox-retention-and-dead-letters); deploy a service with the others even if a new event is
nothing to it. An event the old version does carry and no listener of it hears is gone
when the old version takes it, as before the deploy: a new listener of an old event
hears all of them only once the old version has stopped.

An `ephemeral` channel keeps nothing: there the old version drops what it does not know. A
service that listens only to `ephemeral` channels has no outbox; what it does not know
off a durable one goes to the broker's dead-letter queue.

The age of the row decides, not what holds it up. If two versions run side by side for
over an hour, the older one may park a row the newer one is still retrying, or holds back
behind an earlier row of its key. It is then listed, and a `retry` delivers it once the
older version is gone.

A broker that is away spends no attempt. Its channel rests, 1 second at first and
30 at most, and the other destinations go on.

**Alarm on parked rows.** Nothing delivers a parked row until somebody retries it,
and `/ready` stays green. Alarm on the gauge the app serves on `/metrics`:

```yaml
# Prometheus
- alert: DeliveriesParked
  expr: sum by (listener) (outbox_parked_deliveries) > 0
  for: 5m
  annotations:
    summary: "{{ $labels.listener }} has parked deliveries: fix the cause, then retry them"
```

A delivery that is still being retried is not counted, so an outage shows up
here only once its attempts are spent. Every failed try stores its reason in
`last_error`, which is the `error` of the letter.

**What a letter's `error` says.** It names fields, never a value, because who may list
letters may not be allowed to see every value. It holds only text from closed lists: a rule
of the model, a failed call of the model by its name, and what the app's own database layer
says, with the constraint and the SQLSTATE. Of any other failure it holds the kind. The text
of an error that your own code throws is never shown, in a class of the app such as
`DomainError` or `ForbiddenError` either, and neither is a `name` or `code` you gave it. Where the
withheld text quotes a value of the event, the letter names its field:

```ddd
event OrderPlaced { order: Order id  secret iban: string }
workflow Pay {
  orderId: Order id
  create(e: OrderPlaced) by e.order { payments.start(e.iban) }
}
```

```json
{ "destination": "Orders/create/Pay.Orders.OrderPlaced",
  "error": "payments.start failed (about the value of 'iban')" }
```

**What the log says.** The `event_dead_lettered` line has the failure in its own words, and in
`at` the places in the code that it passed. For an event with a `secret`, `sensitive` or `mask
unless` field it says what the letter says, and `at` still finds the line of the fault. While
the listeners of such an event run, no log line of the app holds the text of a failure: a
`port_call_failed` names the port and the operation and says `withheld: the event has a
protected field`. What your own code logs is yours.

### Outbox retention and dead letters

Every backend's relay keeps the outage, dead-letter and retention rules below;
the poll and the claim are the per-event ones, and node's own numbers are those
[above](#retries-on-node):
<!-- tracked: #6018 — a booted relay leg per backend asserting batch, claim and outage behaviour; `test/system/channel-delivery-policy-census.test.ts` holds the shared numbers and `test/system/outbox-retention-dead-letter.test.ts` the poll, dead-letter and retention -->

- **Confirm.** On `platform: node` a RabbitMQ publish is done once the broker
  has confirmed the message; one that is not confirmed within 10 seconds is
  published again, and the consumer's inbox drops the copy.
- **A consumer that has never run.** RabbitMQ drops an event no queue is bound
  for. The generated definitions declare every consumer's queue. On a broker
  without them, a `platform: node` publisher declares the missing queues of a
  `retention: work` channel itself before it publishes. If its user may not, an
  event that no queue takes stays in the outbox and is tried again every five
  seconds, spending no attempt. Later events of its key wait with it; the
  others go out. With the generated rights, load the new definitions into the broker
  before you deploy a new consumer: until its queue exists, it misses the events
  that another consumer's queue takes.
- **A broker that is down at start.** On `platform: node` an app starts without
  its RabbitMQ or Kafka broker and connects once the broker is there; events
  wait in the outbox meanwhile. The first try comes before the port opens, and
  Kafka's takes about 10 seconds to fail. Each failed try logs `channel_consume_failed`.
- **Poll.** The relay drains the *pending* rows, `WHERE dispatched_at IS NULL
  AND dead_at IS NULL ORDER BY occurred_at`, 50 per pass every 500 ms. The
  partial index `_outbox_pending_idx` carries the same predicate, so the
  poll cost tracks the backlog, not the table's history.
- **Claim.** A pass takes its rows inside one transaction with
  `FOR UPDATE SKIP LOCKED` and marks them before it commits, so two relays
  over one outbox (replicas of a deployable, or two deployables sharing a
  database) never publish the same row. Reactors the relay runs in-process
  use their own connection, never the claim's.
- **Broker outage.** On `platform: node` only the channel's own destination
  rests. On the others a publish the broker cannot take halts the pass without
  spending the row's attempt; the rows already published commit. After a
  failed pass (broker or database unreachable) the next one waits
  500 ms × 2^n, capped at 30 s, and a clean pass resets it. An outage of any
  length delays rows and dead-letters none of them.
- **Consumer database outage.** On `platform: node` a broker message whose
  delivery finds the consumer's own database away spends no attempt. RabbitMQ
  keeps it unacknowledged and Kafka's offset stays; the delivery runs again after
  500 ms × 2^n, capped at 15 s, until the database answers. Redis keeps no
  message, so the consumer holds up to 1000 of them in memory and loses the
  ones past that. Each failed try logs `channel_consume_failed`. A message whose
  delivery loses its open connection five times counts as failed.
- **Dead letters.** A failed delivery increments `attempts`. On the 5th
  failure (on `platform: node` see [above](#retries-on-node)) the relay sets `dead_at = now()`. The row then leaves the poll and is
  never retried. Each row going dead logs one `event_dead_lettered`
  warning (`id`, `type`, `attempts`, `error`).
- **Retention.** Every 5 minutes the relay deletes dispatched rows whose
  `dispatched_at` is older than `OUTBOX_RETENTION_DAYS` days (default `7`;
  a missing, non-numeric or non-positive value uses the default). The raw-SQL
  and Ecto/SQLAlchemy relays (.NET Dapper, Java, Elixir, Python) delete at most
  1000 rows per pass; the ORM relays (Node, .NET EF) delete every expired row in
  one statement. Dead rows have no `dispatched_at`, so this retention never touches
  them.
- **Dead-letter retention.** Dead rows stay for ever, unless a `platform: node` deployment
  sets `DEAD_LETTER_RETENTION_DAYS`. The relay then deletes, in the same 5-minute step, every
  row that has been dead for more days than that, whatever its event or tenant, and logs one
  `dead_letters_expired` warning: `count`, and `events`, the number of each event. As after a
  `discard()`, the later rows of the same key go out then. The value is a whole
  number, 1 or more; with any other the app does not start, and the error names the setting.

On `platform: node` a context's dead letters are the parked deliveries of its own events
and those its own listeners were owed, whichever context declares the event: the built-in
aggregate `DeadLetter` ([stdlib reference](stdlib.md#built-in-aggregates)),
listed and read by id when the context is served, and acted on through its
operations.  Both are refused (403) until a `policy` line opens them: `read
DeadLetter requires …` for the reads, `write DeadLetter requires …` for
`retry()` and `discard()`.  `retry()` gives the row a
fresh attempt budget and the relay delivers it as its original origin;
`discard()` drops it, releasing the later rows it held back.  How many rows are parked is scraped from
`/metrics` as `outbox_parked_deliveries{listener="<destination>"}`, read from
the outbox at each scrape and summed over every tenant.

A context that declares a durable channel has the aggregate always. One that only listens
has it once a `policy` line names it; without the line no route lists its letters, and they
show only in the `event_dead_lettered` log line and the gauge above, and, in a system with a `user`, `ddd parse` warns
(`loom.listener-letters-unlisted`). The line, here for an event of another service:

```ddd
context Billing has handlers {
  policy {
    read  DeadLetter requires currentUser.role == admin
    write DeadLetter requires currentUser.role == admin
  }
  workflow Bill {
    orderId: Orders.Order id
    create(e: Orders.OrderPlaced) by e.order { send NoteInvoice { order: e.order } }
  }
}
```

```ts
// billing/read-scopes.ts
and(isNotNull(schema.deadLettersOfBilling.deadAt),
  or(like(schema.deadLettersOfBilling.type, "Billing.%"),
     like(schema.deadLettersOfBilling.destination, "Billing/%")))
```

A delivery of `Orders.OrderPlaced` to `Bill` is a letter of `Billing`, and of `Orders` too
where one app hosts both. Such a line in a context whose listeners hear `ephemeral`
events only is refused (`loom.policy-unknown-aggregate`): nothing there can park.

`payload` shows the event's `type` and the fields this version of the app declares, each
under its access and its mask. A field or an event that this version does not declare is
left out, because nothing here says who may see it; `type`, `destination` and `error` are
always there.

The context is always in the address, so several contexts of one deployable can
declare durable channels, each behind its own `policy` lines. A context `Orders`
serves:

| Route | Operation |
|---|---|
| `GET /api/dead_letters/orders` | `listOrdersDeadLetters` |
| `GET /api/dead_letters/orders/{id}` | `getOrdersDeadLetterById` |
| `POST /api/dead_letters/orders/{id}/retry` | `retryOrdersDeadLetter` |
| `POST /api/dead_letters/orders/{id}/discard` | `discardOrdersDeadLetter` |

All answer the one record `DeadLetterResponse`. Inside the context the aggregate
keeps its name: `DeadLetter.all()`.

To retry many at once, write a command handler over a filtered, paged read and
a loop.  The filters are `DeadLetter`'s own fields, and the `precondition`
requires at least one:

```ddd
criterion DeadLetterBy(type: string?, destination: string?) of DeadLetter =
  (type == null or this.type == type) and (destination == null or this.destination == destination)
command RetryDeadLettersCommand { type: string?  destination: string? }
response Retried { retried: int  more: bool }
commandHandler RetryDeadLetters(cmd: RetryDeadLettersCommand): Retried {
  precondition cmd.type != null or cmd.destination != null
  let letters = DeadLetter.all(DeadLetterBy(cmd.type, cmd.destination), page: { limit: 500 })
  for letter in letters { letter.retry() }
  return Retried { retried: letters.count, more: letters.count == 500 }
}

// in the api:
route POST "/ops/dead-letters/retry" send Orders.RetryDeadLettersCommand {
  type: query "type", destination: query "destination"
}
```

`POST /api/ops/dead-letters/retry?type=OrderPlaced` answers
`{ "retried": 500, "more": true }`; call it again while `more` is true.  The
caller needs both grants: `read DeadLetter` for the read and `write
DeadLetter` for each `retry()`.  Only the caller's tenant's rows are read, and a
row already retried is no longer a dead letter, so a repeat counts none.  The
read locks the rows it takes and skips rows another transaction holds, so two
people retrying at once share the rows and neither counts the other's.

A bulk discard is left out on purpose: it cannot be undone.

On the other backends, replay a dead row by clearing its marker and its attempt
count. The relay picks it up on the next poll:

```sql
UPDATE _outbox SET dead_at = NULL, attempts = 0 WHERE id = '<row id>';
```

To discard it instead, `DELETE FROM _outbox WHERE id = '<row id>';`.

## Per-broker topology

Addresses are derived, never configured: channel address
`<namespace>.<context>.<channel>`; consumer group `<address>.<deployable>` —
replicas of one deployable compete within their group, distinct deployables
get distinct groups.

| | redis | rabbitmq | kafka |
|---|---|---|---|
| topology | `PUBLISH`/`PSUBSCRIBE` on the address (pub/sub) | durable fanout exchange per address; one durable queue per consuming deployable (replicas compete) | topic per address, admin-created idempotently by the first subscriber (3 partitions, rf 1) |
| ordering | none (ephemeral) | per-queue FIFO | per-partition; partition key = `partitionkey` ?? envelope id |
| ack | fire-and-forget | manual ack; bounded `x-delivery-attempts` retry | consumption always on the deployable's group; offsets commit after the handler resolves |
| dead-letter | — | DLX `<namespace>.dlx.<deployable>` → `<namespace>.dlq.<deployable>.<address>` queue, one of each per consuming deployable | v1 = log + park onto `<address>.dlq` (the partition keeps moving, never a hot loop) |

Kafka's per-deployable groups realise broadcast ACROSS deployables and
competition WITHIN one — the same two knobs, one mechanism.

**New-group start offset** ([D-KAFKA-START-OFFSET](decisions/D-KAFKA-START-OFFSET.md)).
A consumer group with committed offsets always resumes from them. Only a
group's FIRST join (a fresh deployable, or a rejoin after the broker expired
its offsets) picks a start point, and that pick follows the channel:

| channel | new group starts at | per backend |
|---|---|---|
| `delivery: queue` / `retention: work` | **earliest** — an event published before the consuming deployable first booted is still delivered (envelope-id idempotency makes the replay safe) | node `fromBeginning: true` · java `auto.offset.reset=earliest` · dotnet `AutoOffsetReset.Earliest` · python `auto_offset_reset="earliest"` · elixir `begin_offset: :earliest` |
| `delivery: broadcast` / `retention: log` | **latest** — a fresh deployable does not replay the whole log (arbitrary-offset replay is the unshipped replay cursor, below) | the `latest` twin of each |

The choice is one plan fact, `brokerStartPosition` in
`src/ir/plan/delivery.ts`, carried on each generated binding row. Every park emits
the `channel_dead_lettered` obs event (catalog: `channel_published`,
`channel_consumed`, `channel_consume_failed`, `channel_dead_lettered`).

## Auth (v1)

Broker-level, per-deployable credentials, riding the `CHANNEL_*_URL` env
var — production overrides the URL, drivers need no second credential channel
(`src/generator/_channels/auth.ts`):

- **redis** — `requirepass` on the sidecar, single credential v1
  (`redis://:<pass>@bus:6379`).
- **rabbitmq** — one vhost named after the system (`<namespace>`), one user per deployable with
  configure/write/read scoped to its compiler-known exchanges/queues (its channels'
  exchanges, its own queues, its own dead-letter exchange and queues), loaded
  from a generated `broker-init/<slug>-definitions.json` (`load_definitions`
  also suppresses the image's default open `guest` account).
- **kafka** — SASL/PLAIN on the client listener, one JAAS user per wired
  deployable (`kafka://user:pass@…`; topic ACLs deferred).

Dev credentials are deterministic — `dev-<storage>[-<user>]`, the
`POSTGRES_PASSWORD: postgres` stance. A credential-**less** URL keeps every
driver on the plain pre-auth contract. The envelope's `tenantid` names the tenant
the consumer runs the listener in, as the system principal of that tenant: the
listener's gates, tenant filters and stamps are the consuming deployable's own,
evaluated against that principal, so an envelope reaches no tenant but its own.
Only a deployable holding the channel's broker credential can publish it, and a
node consumer runs an event only off a channel that `carries` its type: an
envelope of another type runs nothing and is logged as `channel_consume_failed`, on
every broker. Off a durable channel it is kept for [a version that carries
it](#retries-on-node), and then shows as a dead letter with its type alone.
`causedby` is audit and logs only and never authorizes. `sentfrom` is the tenant the event was sent from: the event's own tenant for a delivery within one, another tenant for a delivery between two, where no `causedby` crosses. A node consumer that finds a `tenantid` with no `sentfrom` does not guess it: it takes no `causedby` from that envelope and logs `envelope_sender_unknown`. The frozen backends send no `sentfrom`, so what they publish is treated that way. What a listener raises in turn goes out with no `sentfrom` either, so the next consumer does not take it for its own tenant's. The line is logged once for each source in a process; `domain_faults_total{kind="envelope_sender_unknown"}` counts every such envelope.

**Upgrading a RabbitMQ broker that keeps its data.** A queue keeps the dead-letter
exchange it was declared with. A broker set up when all services shared
`<namespace>.dlx` therefore needs the regenerated `definitions.json` loaded once (it
replaces each user's permissions). A node consumer goes on with the queue that is
there, and what it parks stays in the old `<namespace>.dlq.<address>`. A frozen
backend declares its queue at every start, and the broker refuses the changed
argument: let its queue run empty and delete it before the new version starts.

## Kubernetes

`generate system --k8s` gives each wired broker storage an enabled-gated
workload in the helm chart (`.Values.brokers.<storage>.enabled`, default
true), auth-provisioned the same way as compose. `CHANNEL_*_URL` rides
the shared chart Secret with an in-cluster default and a per-deployable
`.Values.<deployable>.channels.<ENV>` override for managed brokers. See
[`kubernetes.md`](kubernetes.md) § Broker channels.

## Browser listeners on reconnect

The stream replays nothing. When it reopens (a dropped connection, or the
server closing it after its lifetime), a React ui with a live design pack
refetches every query on screen once.

```ts
// src/components/RealtimeHandlers.tsx
return subscribeRealtime(onEvent, () => {
  void qc.invalidateQueries();
});
```

## Completion notices

A ui listens to a folded projection, or to a workflow with state, with `on <Name>.updated(k)`. After the fold saves a row, or a workflow's command or reaction commits an instance, the producing process tells the browser stream its key and nothing else; the browser reads the row through the authorised read. A handler supports `toast(<expr>)` and `refetch(…)`, with `k` bound to the key as text.

```ddd
projection OrderBoard key: order {
  order: Order id
  placed: int
  on(e: OrderPlaced) { placed := placed + 1 }
}
ui Web { on OrderBoard.updated(k) { toast("board " + k)  refetch(OrderBoard) } … }
```

```ts
// host/projections.ts
publishNotice("OrderBoard.updated", await foldOrderPlacedIntoOrderBoard(db, event));

// web/src/components/RealtimeHandlers.tsx
case "OrderBoard.updated":
  sonnerToast("board " + String(event.key ?? ""));
  qc.invalidateQueries({ queryKey: ["projections","order_board"] });
  qc.invalidateQueries({ queryKey: ["route"] });
  break;
```

```ddd
workflow Shipment requires currentUser.role == agent { orderId: Order id  steps: int = 0 … }
ui Web { on Shipment.updated(k) { refetch(Shipment) } … }
```

```ts
// orders/shipment.workflow.ts — held until the writing transaction commits
await work.raise(raisedBy(work.caller, [workflowNotice("Shipment.updated", String(orderId))]));

// web/src/components/RealtimeHandlers.tsx
case "Shipment.updated":
  qc.invalidateQueries({ queryKey: ["workflow_instances","shipment"] });
```

A notice is under the gates of the read: the projection's `requires` and the read gates of the events it folds, or the workflow's `requires`. A caller those refuse receives nothing. A tenant's row or instance reaches only that tenant's browsers. A notice reaches every replica's browsers when the deployable lists a redis broadcast `channelSource`: the replicas pass notices to each other on a subject of the deployable's own (`noticeBackplane`), whatever that channel carries.

```ts
// host/boot.ts
await connectNoticeBackplane(channelTransports.get("liveBus")!, "shop.orders.live.notices.d");
```

Without one a notice reaches only the browsers connected to the replica that did the work, and the validator warns (`loom.ui-event-single-replica`).

## Browser listeners across replicas

A ui listener (`on Orders.OrderPlaced(e) { … }`) reads the deployable's browser stream (`GET /api/realtime/events`).  Several replicas of one deployable share that stream through a channel, never through anything else: an event reaches the browsers of every replica when a `delivery: broadcast` channel carries it, a `channelSource` binds that channel to a broker storage, and the deployable lists the source in `channels:`.  On node, an event that nothing but the browser stream hears is stored nowhere, a `retention: log` channel's included: its frame goes out after the commit, once.  A number its declared type cannot hold is refused with the call, as in a stored event.

```
channel Live { carries: OrderAccepted  delivery: broadcast  retention: ephemeral }
storage cache { type: redis }
channelSource liveBus { for: Live, use: cache }
deployable api { … channels: [liveBus] }
```

A browser that has not signed in has a stream only where some of what the deployable broadcasts is public: it receives those events as notices (name and source ids), and nothing else ([language reference](language-reference/15-ui-pages-structure.md#live-events--on-contextevent)).

In a system with tenancy, a tenant event reaches only the browsers of its tenant:
a browser joins the room of the tenant its request operates in, and an event is
published to the room of the event's tenant — the tenant of the frame that emitted
it, or the tenant a `with currentTenant = x { emit … }` block raised it
in. A shared (tenant-less)
event reaches every signed-in browser, one message each, whichever tenant it
operates in; a ui may listen to it when it is `published` and carries no masked
field (`loom.cross-tenant-event-ui`):

```
context Catalog has handlers {
  aggregate Product has crud { title: string  operation announce(text: string) { emit ProductNotice { product: id, text: text } } }
  published event ProductNotice { product: Product id  text: string }
  channel Notices { carries: ProductNotice  delivery: broadcast  retention: ephemeral }
}
ui Web { on Catalog.ProductNotice(e) { toast(e.text) } … }
```

The producing replica hands the event to the broker only, and every replica, the producer included, consumes it back and writes it to its own browsers once (`channelPlan(...).streamedFromBroker`; node runs the consumer for it even when no server-side reactor listens). Over kafka, which hands a record to one member of a consumer group, each replica reads such a broadcast a second time in a group of its own (`<group>.browsers.<id>`) for its browsers, and the listeners' copy is not streamed (`fansOutToReplicas`).

```ts
// host/channels.ts
await t.subscribe(b.address, `${b.group}.browsers.${randomUUID()}`, async (envelope) => {
  const event = receivedEvent(b, envelope);
  …
  publishRealtime(event, originOf(envelope));
});
```  Without such a binding the event reaches only the browsers connected to the replica that raised it, and the validator warns (`loom.ui-event-single-replica`).

## Testing

Opt-in runtime gates, per broker × backend (docker sidecars; each boots a
generated multi-deployable system and asserts real cross-process delivery,
exactly-once across competing replicas, ordering-per-key on kafka, DLQ
parking).  Every `channels-e2e-rabbit*` and `channels-e2e-kafka*` leg runs the
shared redelivery witness (`test/e2e/support/redelivery-witness.ts`): one
envelope id redelivered in sequence, twenty ids each delivered to two replicas at once, and an
application that fails once and is redelivered each change the consumer's
state once per id:

```bash
npm run test:channels                # redis, Hono reference   (LOOM_CHANNELS_E2E=1)
npm run test:channels-{python,dotnet,java,elixir}          # redis cross-backend legs
npm run test:channels-rabbit[-{python,dotnet,java,elixir}] # rabbit queue/work legs
npm run test:channels-rabbit-dotnet-dapper  # the .NET rabbit leg on `persistence: dapper`
npm run test:channels-kafka[-{python,dotnet,java,elixir}]  # kafka broadcast/log legs
npm run test:channels-auth           # all three brokers authed at once + credential-less refusal
```

Per-PR, the generator pin suites (`test/generator/**/channels-*.test.ts`) and
the wiring validators (`loom.channelsource-unbound`,
`loom.deployable-channel-unrelated`, `loom.channel-consumer-unwired`) gate the
structural half.

`loom.channel-consumer-unwired` also fires when the system declares no `channelSource` at all: a deployable that consumes a channel's events while the owning context runs on another deployable would never receive them (events only travel in-process).

## Listing errors

What a deployable lists in `channels:` has to match what it raises and listens
to. Each mismatch is a compile error:

```ddd
deployable billing { platform: node, contexts: [Billing], channels: [ordersBus, auditBus] }
```

| Mistake | Diagnostic |
|---|---|
| a listened event reaches the deployable on no listed channel | `loom.channel-consumer-unwired` |
| two listed channels carry a listened event, so it would arrive twice | `loom.channel-duplicate-carrier` |
| the deployables list bindings of one channel to two brokers, and each event is published to one of them | `loom.channel-two-brokers` |
| the deployable raises an event on a broker-bound channel it does not list | `loom.channel-producer-unlisted` |
| a listed channel the deployable neither publishes to (hosts its context), listens to, nor relays to a ui | `loom.deployable-channel-unrelated` |

One pair is allowed: a durable channel (`retention: log` or `work`) beside a
`delivery: broadcast` + `retention: ephemeral` one carrying the same event.  The
durable one feeds the server listeners and the broadcast one feeds browsers. A channel no
`channelSource` binds travels in-process only, so nothing has to list it.

## Event origin — the reactor's tenant across the outbox and the broker

A reactor runs as the **system principal of its triggering event's tenant**
([D-REACTOR-SYSTEM-PRINCIPAL](decisions/D-REACTOR-SYSTEM-PRINCIPAL.md)).
That tenant is the event's tenant: the tenant of the frame that raised it — a
request's operating tenant, the tenant of the event a reaction runs for, or the tenant a
`with currentTenant = x { … }` frame names. A timer's tick is
tenant-less: its reaction runs with no tenant until a `with` block enters one. Once
the event crosses the outbox relay or a broker the raising frame is gone, so on
a deployable with `auth: required` the event carries its **origin**
`{tenant, causedBy}`:

| Hop | Carrier |
|---|---|
| outbox row | reserved key `__origin` inside the JSON `payload` (no schema change; stripped before decode) |
| envelope | CloudEvents extensions `tenantid`, `causedby`, `sentfrom` (omitted when absent; `sentfrom` accompanies every `tenantid`) |

The relay (per row) and the consumer (per envelope) deliver the event inside a
frame whose ambient principal is the system principal of that origin, so the
reactor's gates, tenant filters and stamps all see the event's tenant. An
envelope with no origin (an auth-less producer, a timer's tick) is delivered
tenant-less, fail-closed.

A delivery between tenants carries only the system and the sending tenant. An
event raised in tenant `x` on behalf of another tenant — inside
`with currentTenant = x { emit … }`, or on a row of `x` written from
another tenant — reaches `x` with no user: its origin has no `causedBy` and no
copy of the raiser, and names the sending tenant (`sentFrom`, on the delivery
row; a broker envelope carries neither the user nor the sending tenant). The reaction's
save is stamped by the system id, the copy of its principal reports the
sending tenant as `homeTenant` and `causedBy` null, and
`with currentUser = cause { … }` there has no cause, as on a timer tick (the
block's principal holds no id, role or permission, so only an `isSystem` gate
admits it). The sending side keeps the user: its `cross_org_emit` audit line
names `causedBy`.

```ddd
// sales (producer) and ship (consumer) both `auth: required`
workflow Fulfil {
  orderId: Order id
  create(p: OrderPlaced) by p.order {           // runs in the tenant that placed the order
    let s: Shipment id = send CreateShipment { orderRef: p.order, status: "Pending" }
    send DispatchShipment { id: s }       // its handler's gate: requires currentUser.isSystem
  }
}
```
```json
{ "specversion": "1.0", "type": "Orders.OrderPlaced", "channel": "shop.Orders.Lifecycle",
  "tenantid": "acme", "causedby": "6f1c…", "data": { "order": "…" } }
```

## Not yet

- **Replay cursor** on `retention: log` (M-T4.2) — the durable log ships;
  consuming it from an arbitrary offset does not.
- **Topic/queue ACLs beyond v1** — rabbit permissions are name-scoped per
  deployable; kafka topic ACLs and redis per-service ACLs are deferred.
- **Browser delivery** (M-T1.10) — the edge relay / room topology consumes
  the same `ChannelTransport` seam but is a separate mission; realtime SSE now
  ships on **all five backends** (`backendServesRealtime()`,
  `src/ir/util/channels.ts`), consumed by **all six frontends** —
  react/vue/svelte/angular/feliz, and flutter through a conditional-import
  transport (`src/generator/flutter/realtime.ts`: the browser's own
  `EventSource` on the web, a line parser over a streamed `package:http`
  response natively). Elixir's stream is a chunked Phoenix controller
  (`src/generator/elixir/vanilla/realtime-emit.ts`) fed by the same `"events"`
  PubSub topic every domain `emit` already broadcasts on — so it needs no
  dispatcher decorator, and a HEEx/LiveView ui keeps consuming that topic
  in-process instead (`src/generator/elixir/realtime-liveview.ts`).
  **Tenant rooms ship on the four registry-based SSE backends** —
  node/dotnet/java/python each key subscribers by the tenant from the
  shared `realtimeRoomPlan` derivation (`src/ir/util/realtime-rooms.ts`), so a
  tenant-scoped event reaches only the emitter's tenant room, never
  cross-tenant. Elixir has no emitter room hop — its shared PubSub broadcast
  carries the event struct alone, so the emitter's tenant is not observable at
  the subscriber — and therefore takes the *refetch-ticket* degrade the other
  four specify for a dispatch with no ambient tenant: a tenant-scoped event
  ships `type` + its `<Agg> id` references only, never a scalar payload, and
  the authorized read re-gates on refetch. `loom.ui-realtime-unsupported` no
  longer names a shipped target on either half — it stays as the seam a new
  frontend (or an SSE ui whose serving deployable streams nothing) warns on.
<!-- gate: `test/generator/typescript/realtime-emission.test.ts`, `test/generator/python/realtime-emission.test.ts`, `test/generator/dotnet/realtime-emission.test.ts`, `test/generator/java/realtime-emission.test.ts`, `test/generator/elixir/realtime-sse.test.ts` -->
