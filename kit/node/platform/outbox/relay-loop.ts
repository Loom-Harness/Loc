// The outbox relay's schedule, shared by the drizzle and mikro relays: the
// default knobs, the capped exponential backoff, and the self-rescheduling pass
// loop.  A pass reports whether it succeeded; a failed pass (database or broker
// unreachable) backs the next one off, a clean pass resets the delay.

/** The relay's defaults, mirroring the shared relay policy every backend reads. */
export const RELAY = {
  intervalMs: 500,
  maxAttempts: 5,
  batchSize: 50,
  maxBackoffMs: 30_000,
  maxBackoffDoublings: 6,
} as const;

/** The delay after `count` consecutive failures (or spent attempts): the
 *  interval doubled per failure, the doublings and the delay both capped. */
export function backoffMs(intervalMs: number, count: number): number {
  return Math.min(intervalMs * 2 ** Math.min(count, RELAY.maxBackoffDoublings), RELAY.maxBackoffMs);
}

/** Runs `drain` every `intervalMs` while it succeeds and at `backoffMs` after
 *  each failed pass; returns the stop function. */
export function startRelayLoop(drain: () => Promise<boolean>, intervalMs: number): () => void {
  let failures = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const pass = async (): Promise<void> => {
    failures = (await drain()) ? 0 : failures + 1;
    if (stopped) return;
    timer = setTimeout(
      () => void pass(),
      failures === 0 ? intervalMs : backoffMs(intervalMs, failures),
    );
  };
  timer = setTimeout(() => void pass(), intervalMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
