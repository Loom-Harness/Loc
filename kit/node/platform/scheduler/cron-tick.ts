// The `cron:` timer tick: one tick per scheduled time, in UTC.  Each poll reads
// the latest scheduled time and hands it to `claim`, which advances the timer's
// "last fired" mark and writes the tick's delivery rows in one transaction.
// Only the replica whose claim advanced the mark raises the tick.  The mark is
// also the catch-up: after downtime the latest scheduled time is newer than it,
// so it fires once, and the older missed times do not.  A claim that fails
// committed nothing and is asked again on the next poll; a listener that fails
// after the claim is retried by its own delivery rule, never by the timer.
import { CronExpressionParser } from "cron-parser";
import { baseLogger } from "~/platform/obs/log";

/** A claimed tick older than this was missed while no replica was running. */
const LATE_MS = 60_000;

/** The latest time `cron` scheduled at or before `nowMs`, read in UTC. */
export function scheduledAtOrBefore(cron: string, nowMs: number): Date {
  return CronExpressionParser.parse(cron, { currentDate: new Date(nowMs + 1), tz: "UTC" })
    .prev()
    .toDate();
}

export function createCronTick<E>(
  name: string,
  cron: string,
  claim: (at: Date) => Promise<E[] | undefined>,
  dispatch: (event: E) => Promise<unknown>,
): (nowMs?: number) => Promise<void> {
  let settled = 0;
  let running: Promise<void> | undefined;
  const failed = (err: unknown): void => {
    baseLogger.error({
      event: "timer_emit_failed",
      timer: name,
      error: err instanceof Error ? err.message : String(err),
    });
  };
  const run = async (nowMs: number): Promise<void> => {
    const at = scheduledAtOrBefore(cron, nowMs);
    // The same time as last poll is already decided.  A different one is asked
    // even when it is earlier: a clock can be put back.
    if (at.getTime() === settled) return;
    let pending: E[] | undefined;
    try {
      pending = await claim(at);
    } catch (err) {
      failed(err);
      return;
    }
    settled = at.getTime();
    if (pending === undefined) {
      baseLogger.debug({ event: "timer_lock_contended", timer: name });
      return;
    }
    if (nowMs - at.getTime() >= LATE_MS) {
      baseLogger.info({ event: "timer_catchup", timer: name, boundary: at.toISOString() });
    }
    try {
      for (const event of pending) await dispatch(event);
      baseLogger.info({ event: "timer_fired", timer: name });
    } catch (err) {
      failed(err);
    }
  };
  return async (nowMs = Date.now()) => {
    // A caller that arrives during a poll waits for it, then reads its own time.
    while (running) await running;
    running = run(nowMs).finally(() => {
      running = undefined;
    });
    await running;
  };
}
