// The node kit's scheduler pieces (`kit/node/platform/scheduler`), run as the
// real source a deployable with timers ships.
import { afterEach, describe, expect, it, vi } from "vitest";
import { baseLogger } from "~/platform/obs/log";
import { createCronTick, scheduledAtOrBefore } from "~/platform/scheduler/cron-tick";
import { createIntervalTick } from "~/platform/scheduler/interval-tick";

describe("node kit: interval tick", () => {
  it("dispatches the built event once the claim is won", async () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    await createIntervalTick(
      "t",
      async () => true,
      () => ({ type: "Tick" }),
      dispatch,
    )();
    expect(dispatch).toHaveBeenCalledWith({ type: "Tick" });
  });

  it("does not dispatch when another replica holds the period", async () => {
    const dispatch = vi.fn();
    await createIntervalTick(
      "t",
      async () => false,
      () => 1,
      dispatch,
    )();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("claims and builds with one clock reading, so a late claim keeps its time", async () => {
    vi.useFakeTimers({ now: 1000 });
    try {
      const claimed: Date[] = [];
      const dispatch = vi.fn().mockResolvedValue(undefined);
      await createIntervalTick(
        "t",
        async (at) => {
          claimed.push(at);
          vi.setSystemTime(9000); // the claim answers late
          return true;
        },
        (at) => at.getTime(),
        dispatch,
      )();
      expect(claimed.map((d) => d.getTime())).toEqual([1000]);
      expect(dispatch).toHaveBeenCalledWith(1000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips a poll that overlaps a running one and survives a failing dispatch", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const claim = vi.fn(async () => {
      await gate;
      return true;
    });
    const dispatch = vi.fn().mockRejectedValue(new Error("boom"));
    const tick = createIntervalTick("t", claim, () => 1, dispatch);
    const first = tick();
    await tick(); // overlaps: returns without claiming
    expect(claim).toHaveBeenCalledTimes(1);
    release();
    await expect(first).resolves.toBeUndefined(); // the dispatch error is logged, not thrown
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

describe("node kit: cron tick", () => {
  const at = (iso: string): number => new Date(iso).getTime();
  /** The store's claim: one winner per scheduled time, the mark only moving on. */
  const marks = () => {
    let mark = 0;
    return async (scheduled: Date): Promise<string[] | undefined> => {
      if (scheduled.getTime() <= mark) return undefined;
      mark = scheduled.getTime();
      return [scheduled.toISOString()];
    };
  };

  afterEach(() => vi.unstubAllEnvs());

  it("reads the schedule in UTC, the scheduled instant included", () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    const nine = "2026-01-02T09:00:00.000Z";
    expect(scheduledAtOrBefore("0 9 * * *", at(nine)).toISOString()).toBe(nine);
    expect(scheduledAtOrBefore("0 9 * * *", at(nine) - 1).toISOString()).toBe(
      "2026-01-01T09:00:00.000Z",
    );
  });

  it("raises one tick per scheduled time across two replicas", async () => {
    const claim = marks();
    const dispatch = vi.fn().mockResolvedValue(undefined);
    const replicas = [1, 2].map(() =>
      createCronTick("t", "* * * * *", claim, dispatch, async () => undefined),
    );
    for (const second of ["00", "30"]) {
      for (const tick of replicas) await tick(at(`2026-01-01T00:01:${second}Z`));
    }
    expect(dispatch.mock.calls).toEqual([["2026-01-01T00:01:00.000Z"]]);
  });

  it("raises one tick, for the latest time, after downtime", async () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    const tick = createCronTick("t", "0 * * * *", marks(), dispatch, async () => undefined);
    await tick(at("2026-01-01T05:30:00Z"));
    expect(dispatch.mock.calls).toEqual([["2026-01-01T05:00:00.000Z"]]);
  });

  it("asks a failed claim again, and never raises a claimed tick twice", async () => {
    const claim = vi
      .fn<(scheduled: Date) => Promise<string[] | undefined>>()
      .mockRejectedValueOnce(new Error("database down"))
      .mockResolvedValue(["tick"]);
    const dispatch = vi.fn().mockRejectedValue(new Error("boom"));
    const tick = createCronTick("t", "0 * * * *", claim, dispatch, async () => undefined);
    const now = at("2026-01-01T05:00:01Z");
    await tick(now);
    await tick(now);
    await tick(now);
    expect(claim).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("asks for an earlier time after the clock was put back", async () => {
    const claim = vi.fn(async () => undefined);
    const tick = createCronTick("t", "0 * * * *", claim, vi.fn(), async () => undefined);
    await tick(at("2026-02-01T00:00:00Z"));
    await tick(at("2026-01-01T00:00:00Z"));
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it("queues no poll behind a slow listener, and raises nothing after stop", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const dispatch = vi.fn(async (_event: string) => gate);
    const tick = createCronTick("t", "* * * * *", marks(), dispatch, async () => undefined);
    const first = tick(at("2026-01-01T00:01:00Z"));
    // Returns while the first is still running.
    await tick(at("2026-01-01T00:02:00Z"));
    await tick(at("2026-01-01T00:03:00Z"));
    const stopped = tick.stop();
    release();
    await Promise.all([first, stopped]);
    await tick(at("2026-01-01T00:04:00Z"));
    expect(dispatch.mock.calls).toEqual([["2026-01-01T00:01:00.000Z"]]);
  });

  it("reports a mark that lies ahead of the clock", async () => {
    const error = vi.spyOn(baseLogger, "error");
    const tick = createCronTick(
      "t",
      "0 * * * *",
      async () => undefined,
      vi.fn(),
      async () => new Date("2026-01-04T00:00:00Z"),
    );
    await tick(at("2026-01-01T00:00:00Z"));
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: "timer_emit_failed", timer: "t" }),
    );
  });
});
