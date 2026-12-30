// Auto-generated.
// While an event with a protected field is handled, no log line holds the text of a
// failure: an author's code, a library or another service may have written a value of the
// event into it.
//
//   await quietly(() => reactor(event));       // a line logged inside says `WITHHELD`
//   log.warn({ error: loggedText(err) });      // outside: so does one about its failure
import { AsyncLocalStorage } from "node:async_hooks";

const quiet = new AsyncLocalStorage<true>();
const failures = new WeakSet<object>();

const WITHHELD = "withheld: the event has a protected field";
/** The members of a log line that carry the text of a failure. */
const TEXTS = ["error", "reason", "message", "detail"] as const;

/** Runs `run`, and remembers what it throws. */
export function quietly<T>(run: () => Promise<T>): Promise<T> {
  return quiet.run(true, async () => {
    try {
      return await run();
    } catch (err) {
      if (typeof err === "object" && err !== null) failures.add(err);
      throw err;
    }
  });
}

/** What a log line says of `err`. */
export function loggedText(err: unknown): string {
  if (quiet.getStore() || (typeof err === "object" && err !== null && failures.has(err)))
    return WITHHELD;
  return err instanceof Error ? err.message : String(err);
}

/** A log line as it may be written where it is logged. */
export function quietLine(line: object): Record<string, unknown> {
  const kept: Record<string, unknown> = { ...line };
  if (!quiet.getStore()) return kept;
  for (const key of TEXTS) if (kept[key] !== undefined) kept[key] = WITHHELD;
  return kept;
}
