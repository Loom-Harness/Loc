## Spike S12: one delivery table (wave 5). Verdict: **it works**

Tags: RAN = executed in this session. READ = read from code or issues. The prototype is the generated `ddd generate system` output for a two-context model, with Orders (fold + listener) in `salesApi` and Shipping (`create … by`) in `shipApi`, joined by `channel Lifecycle { key: order }`. The new outbox, relay and receiver were written by hand in plain `pg` against Postgres 17. The broker is an in-memory retained log with per-group offsets (Streams/Kafka shape).

### 1. Today (READ)
| | node | dotnet | java | python | elixir |
|---|---|---|---|---|---|
| `_outbox` | one row **per event**. Shared DDL (`migrations-builder.ts:509`): `id, occurred_at, type, payload, dispatched_at, attempts, dead_at`. No tenant, key, origin or destination columns. | same | same | same | same |
| relay pick | batch of 50 in **one tx**, SKIP LOCKED (`out/sales_api/http/workflows.ts:86`) | SKIP LOCKED (`emit/outbox.ts:413`) | broker relay locks; `LocalOutboxRelay` **no lock** (`emit/channels.ts:2200`) | SKIP LOCKED | `LocalOutboxRelay` **no lock** (`channels-emit.ts:415`) |
| sibling on failure | whole row retried | whole row (`IsolateReactorFailures=false`) | later handlers skipped | whole row | `Enum.each` aborts |
| browser frame | after commit | durable: **before commit** (`realtime.ts:385`) | **before commit** (`@EventListener`) | after commit | after commit |
| dedupe | `_inbox(consumer,event_id)`, claim in the effect tx (`plan/consumer-inbox.ts:44`) | same | claim at top of handler | same | same |
| tenant/origin | `payload.__origin` + envelope `tenantid` (`util/channels.ts:131,148`) | same | same | same | same |
| per-key order | none: global `ORDER BY occurred_at`. Kafka `partitionkey` only | same | same | same | same |

### 2. Target and prototype (RAN, 14/14)
```sql
_outbox( id uuid pk, seq bigserial, message_id uuid, kind text /*listener|handler|channel*/,
  destination text, type, payload jsonb, order_key text null, tenant text null, origin jsonb null,
  correlation_id, causation_id, reply_to_run uuid null, occurred_at, next_attempt_at, attempts,
  last_error, done_at, dead_at,  UNIQUE(message_id, destination) )   -- the UNIQUE is the inbox
idx pending (next_attempt_at, seq) WHERE done_at IS NULL AND dead_at IS NULL
idx key     (destination, order_key, seq) WHERE done_at IS NULL
```
**Claim:** one row per transaction, using `BEGIN; SELECT … WHERE pending AND (order_key IS NULL OR NOT EXISTS (an older undone row with the same destination and key)) ORDER BY seq LIMIT 1 FOR UPDATE SKIP LOCKED; SAVEPOINT; handler(tx); SET done_at; COMMIT`. On failure: `ROLLBACK TO SAVEPOINT`, then `attempts+1`, backoff, and `dead_at` once the policy is spent. **Broker receive:** one tx runs `INSERT local rows … ON CONFLICT DO NOTHING` and then acks. The consumer skips its own `producer`.

Proved (RAN):
- At-least-once with dedupe: replaying the broker log writes 0 new rows.
- Own messages are skipped. Own listeners get their rows at commit (row 527).
- Order per key: holds through a transient failure and with 3 concurrent relays. Keys that are not held keep flowing.
- A poison listener becomes a dead row with `tenant = globex`. Its effects are rolled back and its sibling fold finishes.
- `retry()` from another tenant matches 0 rows. From the owner it re-runs once. A parked keyed row holds back only that listener's key, and `retry()` releases it in order. `discard()` works.
- A crash between commit and relay loses nothing. A connection killed mid-listener leaves no partial effect, and the listener later applies once.
- The channel `tenant: target` arm sets `initech` on both the local and the remote rows.

**Mutation-proved (RAN):** each mutation below made the named checks fail.
- Dropping the `NOT EXISTS` broke 3 ordering checks.
- Dropping the UNIQUE made the deduped row count go 4 → 8.
- Dropping the savepoint rollback made audit effects 4 instead of 1.

Not run: command (`handler`) rows, real brokers, the other four backends.

### 3. Plan facts (#6244) and language (#6242)
Every backend must read these facts and nothing else:
- `deliveryRows` (destinations, plus tenant/origin/order_key per row)
- `listenerOrderKey` + the pick SQL above
- consumer/destination naming (replaces `consumer-inbox.ts`)
- `eventTenant` with the channel `tenant:` arm
- the envelope fields (replace `LOOM_ENVELOPE_*`)
- start position: always earliest (replaces `kafkaStartsAtEarliest`)
- the retry policy (`delivery-policy.ts`, already shared)
- dead-letter scope

The runtime needs **no new surface** (RAN parse): `on(e: OrderPlaced)`, `keyed by`, `by`, and channel `key:` all parse today. Durability ignores `delivery:`/`retention:` (row 160), so removing them is subtraction. `DeadLetter` can be an ambient stdlib aggregate like `ParseError`. A field-less `workflow Notify { on(e: OrderPlaced) { … } }` parses but is refused (`loom.workflow-correlation-required`, `loom.reactor-without-starter`). That refusal is a validator rule (#4071), not grammar.

### 4. Migration (RAN)
Reshaping `_outbox` in `migrations-builder.ts` and then running `ddd migrate add` fails with `loom.migration-ambiguous-rename` on `_outbox`. Its fix text proposes `migration { <Aggregate>.<old> -> … }`, which cannot name a runtime table. With `--allow-destructive`, it records a `dropColumn dispatched_at` and NOT NULL columns marked "TODO backfill", which fails on a non-empty outbox. No committed `migrations/` chain in the repo holds `_outbox` today (RAN grep).

### Contradictions
- #6248's body still has `deadLetters requires …` and "nothing generated without one". Row 577 replaced that, and #6248 has no correction comment. The same applies to #6242's comment 7083848642.
- Row 595 says "no new syntax" and "`tenant:` stays on `channel`", but `channel … { key: order tenant: order }` is a parse error today (RAN). It is new grammar.
- #6245's column list lacks `origin`/`reply_to_run` (row 366) and names no inbox. Rows 10/14/193 rule a separate `_inbox` table.
- Row 217 ("deploys do not drain first") cannot hold under a destructive reshape.
- #6232's body still says `CommandFailed` and `__loom_outbox` (superseded by row 351; the real table is `_outbox`).
- #6657 uses `payload: json`, which is not a type (still open in the plan).

### Owner questions (unruled)
**Q1: how existing `_outbox` tables move.** Today a reshape is refused or destructive (above). Options:
- **A.** A new `_delivery` table, with the old one dropped via `--allow-destructive`. Pending and dead rows are lost.
- **B.** Keep `_outbox`. Make every new column nullable or defaulted, and keep `dispatched_at` as the done mark. `migrate add` is then purely additive. Old rows have `destination IS NULL`, so they park and show as dead letters (row 217).
- **C.** Take runtime tables out of the user chain.

**Recommend B:** no aid, no surface, row 217 holds.

**Q2: separate `_inbox` (rows 10/14) or `UNIQUE(message_id, destination)` on the delivery table?** The prototype shows the key alone dedupes broker redelivery. Command handler rows are delivery rows too. **Recommend the key.** It removes a table and a purge.

**Q3: is the channel `tenant:` clause the one grammar addition?** Example: `channel ShareFeed { carries: Shared  key: target  tenant: target }`. Options: add it beside `key:`, or always derive the tenant from `key:`. **Recommend adding it** as ruled. `key:` and the tenant can differ.

### Exposures on main (not filed)
- `migrate add` stamps impossible dates: `20261131…`, `20261132…` (RAN).
- The ambiguous-rename hint is wrong for runtime tables (RAN).
- Redis channels allow only broadcast/ephemeral (pub/sub) (RAN). Streams are unbuilt (row 213).
- `correlationid`/`scopeid` are declared in the envelope but no backend writes them (READ).
- Node's non-tx `dispatch` writes the outbox via `db`, outside the caller's tx (`workflows.ts:44`, READ).
- The four-backend defects of row 198, confirmed (READ, table above).

### PR order (each ≤ 1 day; row 605)
1. Plan PR: `src/ir/plan/delivery.ts` (`deliveryRows`, `listenerOrderKey` + pick SQL, consumer key, envelope, start position) plus censuses. Byte-identical.
2. Plan PR: the `eventTenant` channel arm + dead-letter scope. Byte-identical.
3. One train, one commit per piece, each proven by compile + behavioural leg:
   - the shared Q1-B `_outbox` shape
   - node
   - dotnet EF
   - dotnet Dapper
   - java
   - python
   - elixir
   - a corpus fixture (needs `settle` or a poll)
4. Broker-hop train (#6246): fan-out on receive, Streams, earliest start.
5. `DeadLetter` aggregate (#6657, after #6656).
6. Cross-tenant arm (#5240, after #4071 and #6737).
7. Grammar (#6242): `published`, `over:`, `tenant:`, knob removal, with every model rewritten (row 59).

Prototype: `delivery.mjs` and `run.mjs`, scratch only, not committed.

---
_Generated by [Claude Code](https://claude.ai/code)_
