// The outbox relay's schedule: the default knobs, the capped exponential backoff,
// when a failed delivery is tried again, and the self-rescheduling pass loop.  A pass reports whether it succeeded; a failed pass (database or broker
// unreachable) backs the next one off, a clean pass resets the delay.

/** The relay's defaults. */
export const RELAY = {
  intervalMs: 500,
  batchSize: 50,
  maxBackoffMs: 30_000,
  maxBackoffDoublings: 6,
} as const;

/** One delivery that failed: how often it is tried while the failure may pass, how
 *  often when the app itself refused it, and the longest wait between two tries. */
export const RETRY = {
  maxAttempts: 12,
  refusedAttempts: 5,
  maxDelayMs: 900_000,
} as const;

/** The attempts a delivery gets: the deployment's `OUTBOX_MAX_ATTEMPTS`, or the
 *  default where that is no whole number above zero. */
export function maxAttemptsFrom(value: string | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : RETRY.maxAttempts;
}

/** The app's own refusals, by the name each error class gives itself. */
const REFUSALS: ReadonlySet<string> = new Set([
  "AggregateNotFoundError",
  "DisallowedError",
  "DomainError",
  "ForbiddenError",
  "InvariantError",
  "ReferencedInUseError",
]);

/** Whether the delivery was refused, so that trying again seldom helps: by the app's
 *  rules (an error above), by the stored data (Postgres' class 22 or 23: a value or a
 *  constraint), or by the service it called (a 4xx that is no "later").  An error it
 *  does not know may pass. */
export function isRefusal(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if (REFUSALS.has(e.name)) return true;
    const { code, status } = e as { code?: unknown; status?: unknown };
    if (e.name === "RemoteCallError" && typeof status === "number")
      return status >= 400 && status < 500 && status !== 408 && status !== 429;
    if (typeof code === "string" && /^2[23][0-9A-Z]{3}$/.test(code)) return true;
  }
  return false;
}

/** When a delivery that failed with `err`, its `attempts`th try, is tried again; null
 *  when its attempts are spent and it parks. */
export function retryAt(
  err: unknown,
  attempts: number,
  { intervalMs, maxAttempts }: { intervalMs: number; maxAttempts: number },
): Date | null {
  const allowed = isRefusal(err) ? Math.min(RETRY.refusedAttempts, maxAttempts) : maxAttempts;
  if (attempts >= allowed) return null;
  return new Date(Date.now() + Math.min(intervalMs * 2 ** attempts, RETRY.maxDelayMs));
}

/** The delay after `count` consecutive failed passes: the interval doubled per
 *  failure, the doublings and the delay both capped. */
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
