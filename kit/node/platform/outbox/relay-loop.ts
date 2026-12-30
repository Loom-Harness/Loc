// The outbox relay's schedule: how many deliveries run at once, to how many of one
// destination, when the next one starts, and how long a failed one waits.
//
// One lane runs one delivery.  They are picked one after another and run side by side, so
// a delivery that waits for a slow or hanging service holds its own lane, and at most
// `atOnce` lanes for all deliveries to its destination: the others go on.  A lane that
// comes free picks again at once; the poll finds what was stored meanwhile.
import { loggedText } from "~/platform/obs/quiet";

/** The relay's defaults. */
export const RELAY = {
  intervalMs: 500,
  maxBackoffMs: 30_000,
  maxBackoffDoublings: 6,
  /** Deliveries one process runs at once, and how many of them to one destination. */
  lanes: 8,
  lanesPerDestination: 2,
  /** The connections of the pool that are left to requests. */
  connectionsLeftFree: 2,
  /** The tries of a delivery before it parks, and the wait after the first failed one,
   *  which doubles with each. */
  maxAttempts: 12,
  retryMs: 1_000,
  maxRetryMs: 900_000,
  /** How long a row that this version of the app does not deliver is left to another
   *  version beside it, before it parks. */
  undeliveredMs: 3_600_000,
} as const;

/** The delay after `count` consecutive failures of the relay itself, or of a
 *  destination: the interval doubled per failure, the doublings and the delay capped. */
export function backoffMs(intervalMs: number, count: number): number {
  return Math.min(intervalMs * 2 ** Math.min(count, RELAY.maxBackoffDoublings), RELAY.maxBackoffMs);
}

/** How long a delivery waits after its `attempts`-th failed try. */
export function retryDelayMs(attempts: number, firstMs: number = RELAY.retryMs): number {
  return Math.min(firstMs * 2 ** (attempts - 1), RELAY.maxRetryMs);
}

/** The most of a failure's text that is kept. */
const FAILURE_TEXT = 2_000;

/** What `error` says, as text that a row can hold.  Recording a failure must not fail
 *  itself: PostgreSQL refuses a NUL character, and a thrown value need not be an `Error`
 *  or turn into a string at all. */
export function failureText(error: unknown): string {
  let text: string;
  try {
    text = loggedText(error);
  } catch {
    text = "a value that is no text was thrown";
  }
  return text.replaceAll("\0", "").slice(0, FAILURE_TEXT);
}

/** The lanes of a process whose pool holds `connections`, each of which holds one for as
 *  long as its delivery runs.  One where the size is not known: an in-memory database
 *  has a single connection. */
export function lanesFor(connections: number | undefined): number {
  return Math.max(1, Math.min(RELAY.lanes, (connections ?? 1) - RELAY.connectionsLeftFree));
}

export interface Lanes {
  readonly lanes: number;
  readonly intervalMs: number;
  /** The most deliveries to `destination` that run at once. */
  atOnce(destination: string): number;
  /** `destination`, and those that wait while it has as many as that. */
  along(destination: string): readonly string[];
  /** Runs one delivery, to a destination that is not `busy`.  It calls `picked` once it
   *  holds a message, and returns without that when there is none.  It rejects when the
   *  message, if it holds one, is as it was: the database or the broker is away. */
  deliver(busy: readonly string[], picked: (destination: string) => void): Promise<void>;
  /** Runs ahead of each poll. */
  tidy(): Promise<void>;
  /** The relay itself, or a destination, failed. */
  failed(error: unknown): void;
}

/** Runs the relay's lanes; returns the stop function, which starts no further delivery. */
export function startRelay(relay: Lanes): () => void {
  const running = new Map<string, number>();
  const resting = new Map<string, { readonly failures: number; readonly until: number }>();
  let taken = 0;
  let failures = 0;
  let stopped = false;
  let filling = false;
  let freed = false;
  let timer: ReturnType<typeof setTimeout>;

  const busy = (): string[] =>
    [
      ...[...running].filter(([name, n]) => n >= relay.atOnce(name)),
      ...[...resting].filter(([, { until }]) => until > Date.now()),
    ].flatMap(([name]) => relay.along(name));

  /** Starts one delivery; resolves, once it is known, to whether there was a message. */
  const start = (): Promise<boolean> =>
    new Promise((resolve, reject) => {
      let destination: string | undefined;
      taken++;
      const picked = (name: string): void => {
        destination = name;
        running.set(name, (running.get(name) ?? 0) + 1);
        resolve(true);
      };
      const over = (): void => {
        taken--;
        if (destination === undefined) return;
        const left = running.get(destination)! - 1;
        if (left > 0) running.set(destination, left);
        else running.delete(destination);
      };
      relay.deliver(busy(), picked).then(
        () => {
          over();
          if (destination === undefined) return resolve(false);
          resting.delete(destination);
          if (failures === 0) void fill();
        },
        (error: unknown) => {
          over();
          if (destination === undefined) return reject(error);
          // It would be the first to be picked again, so its destination waits; the
          // others do not.
          const failed = (resting.get(destination)?.failures ?? 0) + 1;
          resting.set(destination, {
            failures: failed,
            until: Date.now() + backoffMs(relay.intervalMs, failed),
          });
          relay.failed(error);
          if (failures === 0) void fill();
        },
      );
    });

  /** Picks until every lane is taken or no message is left that may go out. */
  const fill = async (): Promise<void> => {
    if (filling) {
      freed = true;
      return;
    }
    filling = true;
    try {
      do {
        freed = false;
        while (!stopped && taken < relay.lanes && (await start()));
      } while (freed && !stopped);
      failures = 0;
    } catch (error) {
      failures++;
      relay.failed(error);
    } finally {
      filling = false;
    }
  };

  const poll = async (): Promise<void> => {
    try {
      await relay.tidy();
      await fill();
    } catch (error) {
      failures++;
      relay.failed(error);
    }
    if (stopped) return;
    timer = setTimeout(
      () => void poll(),
      failures === 0 ? relay.intervalMs : backoffMs(relay.intervalMs, failures),
    );
  };
  timer = setTimeout(() => void poll(), relay.intervalMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
