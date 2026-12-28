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

/** How far ahead of this clock a mark may lie before the timer reports it. */
const AHEAD_MS = 60_000;

export interface CronTick {
  /** One poll.  It returns at once while an earlier one is still running, so a
   *  listener that outlasts the schedule queues nothing: the next poll after it
   *  claims the latest scheduled time only. */
  (nowMs?: number): Promise<void>;
  /** Poll at `nowMs` after any running poll has finished (the test clock). */
  advance(nowMs: number): Promise<void>;
  /** Wait for the running poll; no later poll does anything. */
  stop(): Promise<void>;
}

export function createCronTick<E>(
  name: string,
  cron: string,
  claim: (at: Date) => Promise<E[] | undefined>,
  dispatch: (event: E) => Promise<unknown>,
  lastFired: () => Promise<Date | undefined>,
): CronTick {
  let settled = 0;
  let stopped = false;
  let running: Promise<void> | undefined;
  const failed = (err: unknown): void => {
    baseLogger.error({
      event: "timer_emit_failed",
      timer: name,
      error: err instanceof Error ? err.message : String(err),
    });
  };
  // A mark in the future silences every replica until its time comes: it was
  // written by a replica whose clock ran ahead, so say so.
  const refused = async (nowMs: number): Promise<void> => {
    baseLogger.debug({ event: "timer_lock_contended", timer: name });
    const mark = await lastFired();
    if (mark !== undefined && mark.getTime() > nowMs + AHEAD_MS) {
      failed(`the last-fired mark ${mark.toISOString()} is ahead of this clock`);
    }
  };
  const run = async (nowMs: number): Promise<void> => {
    const at = scheduledAtOrBefore(cron, nowMs);
    // The same time as last poll is already decided.  A different one is asked
    // even when it is earlier: a clock can be put back.
    if (at.getTime() === settled) return;
    let pending: E[] | undefined;
    try {
      pending = await claim(at);
      settled = at.getTime();
      if (pending === undefined) return await refused(nowMs);
    } catch (err) {
      failed(err);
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
  const poll = async (nowMs = Date.now()): Promise<void> => {
    if (stopped || running) return;
    running = run(nowMs).finally(() => {
      running = undefined;
    });
    await running;
  };
  return Object.assign(poll, {
    async advance(nowMs: number): Promise<void> {
      while (running) await running;
      await poll(nowMs);
    },
    async stop(): Promise<void> {
      stopped = true;
      await running;
    },
  });
}
