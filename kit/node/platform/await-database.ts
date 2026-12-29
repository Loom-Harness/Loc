// Auto-generated.
// A message off a broker whose delivery finds the database away is not at fault:
// it stays where it is, and its delivery is run again, with capped exponential
// backoff, until the database answers.
import { databaseTrouble } from "~/platform/obs/database";

export const AWAIT_DATABASE = {
  baseDelayMs: 500,
  maxDelayMs: 15_000,
  /** Deliveries of one message that may lose the connection they run on.  A message
   *  that ends its own connection every time is at fault after all. */
  maxLost: 5,
} as const;

/** How often a waiting delivery looks whether it still has its message. */
const LOOK_MS = 1000;

/** What became of a delivery: `left` is given up with its message not settled. */
export type Delivered = { ended: "done" | "left" } | { ended: "failed"; error: unknown };

/** Run `work` until it ends with a database there.  `again` tells it that it ran
 *  before.  What `alive` throws ends the wait and is the caller's. */
export async function awaitDatabase(
  work: (again: boolean) => Promise<void>,
  opts: {
    /** Called before each wait. */
    waiting: (err: unknown) => void;
    /** Whether the message is still this delivery's; asked all through a wait. */
    alive: () => boolean | Promise<boolean>;
  },
): Promise<Delivered> {
  let lost = 0;
  let delay: number = AWAIT_DATABASE.baseDelayMs;
  for (let again = false; ; again = true) {
    try {
      await work(again);
      return { ended: "done" };
    } catch (error) {
      const trouble = databaseTrouble(error);
      if (trouble === "lost") lost++;
      if (trouble === undefined || lost >= AWAIT_DATABASE.maxLost)
        return { ended: "failed", error };
      opts.waiting(error);
    }
    for (let left = delay; left > 0; left -= LOOK_MS) {
      if (!(await opts.alive())) return { ended: "left" };
      await new Promise((resolve) => setTimeout(resolve, Math.min(left, LOOK_MS)));
    }
    if (!(await opts.alive())) return { ended: "left" };
    delay = Math.min(delay * 2, AWAIT_DATABASE.maxDelayMs);
  }
}
