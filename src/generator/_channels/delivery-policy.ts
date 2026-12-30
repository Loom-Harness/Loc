// Channel delivery policy — the retry / backoff numbers every backend's
// broker client and outbox relay share.
//
// These are decisions, not shapes: how long a consumer waits before it
// redials a broker that dropped, is the same answer on every backend.  The
// broker client wiring that acts on it stays idiomatic per backend (amqplib,
// amqp-client, AMQP for Elixir, …); only the numbers live here, so the
// emitters cannot drift on them.

/** A broker client whose connection dropped redials with capped exponential
 *  backoff, and re-attaches every subscription once it is back. */
export const CHANNEL_RECONNECT = {
  /** Delay after the first failed redial; doubles per failed attempt. */
  baseDelayMs: 500,
  /** Cap on a single delay. */
  maxDelayMs: 15_000,
} as const;

/** The transactional-outbox relay of the frozen backends: a poll of the pending
 *  rows (undispatched, not dead), oldest first.  Node's is `NODE_RELAY`.
 *
 *  - A row whose delivery fails spends one attempt; at `maxAttempts` it is
 *    stamped dead and leaves the poll.
 *  - A publish that fails because the BROKER is unreachable is not the row's
 *    fault: the pass halts there, no attempt is spent, and the next pass waits
 *    `relayBackoffMs(failures)`.  A pass that fails on the database backs off
 *    the same way.  So an outage of any length delays rows and dead-letters
 *    none of them. */
export const OUTBOX_RELAY = {
  /** Delay between two passes that both succeeded. */
  intervalMs: 500,
  /** Attempts a row may spend before it is dead-lettered. */
  maxAttempts: 5,
  /** Rows taken per pass. */
  batchSize: 50,
  /** Cap on the delay after consecutive failed passes. */
  maxBackoffMs: 30_000,
  /** Failed passes past which the delay stops doubling. */
  maxBackoffDoublings: 6,
  /** How long a row waits that its broker has no queue for (`platform: node`). */
  unroutedRetryMs: 5_000,
  /** How a pass claims its batch: it takes the pending rows inside one
   *  transaction with this lock, skipping rows another relay holds, and marks
   *  them before it commits — so competing relays (replicas of one
   *  deployable, or two deployables sharing an outbox) never deliver the same
   *  row.  Reactors a relay runs in-process use their own connection, never
   *  the claim's. */
  claimLock: "FOR UPDATE SKIP LOCKED",
} as const;

/** The relay of `platform: node` (`kit/node/platform/outbox/relay-loop.ts`).
 *
 *  - A failed delivery waits and is tried again; at `maxAttempts` it parks.  The numbers
 *    outlast an ordinary outage of a service a listener calls: about half an hour in all.
 *    `OUTBOX_MAX_ATTEMPTS` is a deployment's own number.
 *  - A delivery its own rule refuses (a `precondition`, an `invariant`), or whose stored
 *    event does not decode, or that enters a closed tenant, would be refused again, so it parks at once and does not hold
 *    back its key.
 *  - An unreachable broker is not the message's fault: it spends no attempt, and its
 *    destination alone rests.
 *  - A row this version of the app has no listener or channel for is left alone for
 *    `undeliveredMs`: another version may run beside it and have one, as during a deploy.
 *    One that nobody has delivered by then parks.
 *  - `lanes` deliveries run at once, `lanesPerDestination` of them to one destination, so
 *    one that waits for a slow service delays its own destination and nothing else. */
export const NODE_RELAY = {
  intervalMs: OUTBOX_RELAY.intervalMs,
  maxBackoffMs: OUTBOX_RELAY.maxBackoffMs,
  maxBackoffDoublings: OUTBOX_RELAY.maxBackoffDoublings,
  lanes: 8,
  lanesPerDestination: 2,
  connectionsLeftFree: 2,
  maxAttempts: 12,
  retryMs: 1_000,
  maxRetryMs: 900_000,
  undeliveredMs: 3_600_000,
} as const;

/** Delay (ms) before the next pass after `failures` consecutive failed passes
 *  (0 = the last pass succeeded). */
export function relayBackoffMs(failures: number): number {
  if (failures <= 0) return OUTBOX_RELAY.intervalMs;
  return Math.min(
    OUTBOX_RELAY.intervalMs * 2 ** Math.min(failures, OUTBOX_RELAY.maxBackoffDoublings),
    OUTBOX_RELAY.maxBackoffMs,
  );
}

/** A broker consumer whose handler keeps failing: the delivery is retried
 *  (republished with an attempt header) and, at `maxAttempts`, parked in the
 *  channel's dead-letter queue. */
export const CHANNEL_CONSUMER = {
  maxAttempts: 5,
} as const;

/** The messages a `platform: node` redis subscriber holds while the consumer's own
 *  database is away.  Redis keeps none of them, so past this many they are lost, as
 *  they are to a consumer that is itself away; RabbitMQ and Kafka keep theirs. */
export const REDIS_HELD_MESSAGES = 1000;

/** How long the node publisher waits for RabbitMQ to confirm that it holds a message.
 *  One that is not confirmed in time counts as unpublished: it is sent again, and the
 *  consumer's inbox drops the copy. */
export const RABBIT_CONFIRM_TIMEOUT_MS = 10_000;

/** The flags of every RabbitMQ exchange and queue Loom declares, on every
 *  backend and in the broker's boot-time definitions.  A redeclare whose flags
 *  differ from the existing object is refused (`406 PRECONDITION_FAILED
 *  inequivalent arg`), and RabbitMQ 4.1 records a definitions row that omits a
 *  flag as `undefined`, which matches no client's declare — so the definitions
 *  spell every flag out, and the clients declare with exactly these. */
export const RABBIT_DECLARE = {
  exchange: { durable: true, auto_delete: false, internal: false },
  queue: { durable: true, auto_delete: false, exclusive: false },
} as const;
