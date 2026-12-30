# BUGS-4 handover (2026-12-30): after #9093, the PR for #9104

Coordinator: session_01EvP37GbLt36TtnaHzFN8sq (message it only when a PR is up, something blocks, or it is on main).
#9093 (#8345, #9078; branch `claude/bug-train-19`) is reviewed, auto-merge is on; the session that wrote this lands it.

## Next PR: two points, node only, both adapters. Start from main once #9093 is on it.
1. **#9104.** During a rolling deploy the old version takes a broker event whose type it does not carry, logs
   `channel_consume_failed … envelope discarded` and returns, so the broker counts it as done. The event is lost.
   - Wanted: it survives until a version that knows it takes it, on RabbitMQ and Kafka, and parks visibly if none does.
   - Coordinator's idea: the row rule of #9078 again, store it by its type and let it wait.
   - Reproduced by the reviewer on RabbitMQ only (40 sent, 32 lost). Kafka is read, not run: reproduce it there first.
2. **A letter's `error` text.** Details are in the coordinator's message, not here: the repository is public.
   Reproduce first with a masked, a `secret` and an `internal` event field. Neutral wording on GitHub.
It gets a short review of these two points, then auto-merge. #9105 (warning for a missing `policy` line) is only filed.

## Where things are
- Intake: `src/generator/typescript/emit/channels.ts`, `receivedEvent(b, envelope)` and `if (event === null)` in
  `startChannelConsumers`; `consumeLines` hands a known event to `queue` (`queueConsumedDelivery`).
- `queueConsumedDelivery`, `messageIdOf`, the relay's `failed` and `parked`: `src/platform/hono/shared/workflow/outbox.ts`.
- Pick and park SQL: `deliveryPickSql`, `parkUndeliverableSql`, `deliverables` in `src/ir/plan/delivery.ts`.
- Which letters a context lists: `src/ir/plan/letter-events.ts`. What a payload shows: `emit/stored-event.ts`.
- When an app has an outbox and a relay: `src/ir/plan/channel-plan.ts` (`mapsOutbox`, `hasOutbox`, `outboxEvents`).

## For #9104, not decided
- The old version knows neither the listener nor the order key, so it cannot write the rows the new one would.
  One row per envelope that names no listener needs a version that knows the type to turn it into listener rows.
- `parkUndeliverableSql` parks a row without a destination at the first poll. Such a row must be excepted, or given
  a destination of its own (the channel's address is taken: it means "publish").
- `UNHEARD_EVENTS`: a type this app carries and nobody hears is dropped on purpose. Keep that apart from an unknown type.
- The listing: `letterRows` matches `<Context>.` of the type or of the destination. A letter of an event of another
  app without a listener's destination would be in no context's list.
- An envelope of a type its channel does not carry is refused on purpose (`docs/channels.md`, Auth). Whoever holds the
  broker credential could fill the outbox with unknown types: say in the PR what bounds that.
- The payload of an unknown type shows only `type`; keep it so.

## Checks
- `npx tsc -b` first; do not edit `src/` while a check generates. A resumed container has no docker: start `dockerd`.
- From `test/behavioral` (`npm ci` once): `foreign-dead-letter.mjs [--mikroorm]`, `broker-dead-letter.mjs`,
  `consumed-fold.mjs`, `delivery-relay.mjs [--mikroorm]`, `workflow-stores.mjs [--mikroorm]`,
  `namesake-rows.mjs drizzle|mikroorm` (two versions side by side), `dead-letters-mikroorm.mjs`. MikroORM needs `DATABASE_URL`.
- Brokers, about 5 minutes: `npm run test:channels-rabbit`, `test:channels-rabbit-mikroorm`, `test:channels-kafka`, with
  `LOOM_E2E_CA_DIR=/usr/local/share/ca-certificates`. Kafka has no MikroORM switch: run a copy of the file with
  `platform: node { persistence: mikroorm }` and other container names, and delete it.
- What only CI caught in #9093, so run these too: `test/generator/event-origin-envelope`, `channel-consumer-wiring`,
  `test/system/route-scope-census`, `reserved-type-names` (a new exported type name in an emitter fails it).
- `test/ir` in one run takes over 25 minutes here; `authz-emitted-census-node` alone takes 10.
- The push hook takes 5 to 10 minutes; give the push a 10-minute limit.
