// The node kit's scheduler pieces (`kit/node/platform/scheduler`), run as the
// real source a deployable with timers ships.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInProcessCronBoss } from "~/platform/scheduler/cron-boss";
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

describe("node kit: in-process cron boss", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:30Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("runs a scheduled worker at each cron boundary until stopped", async () => {
    const boss = createInProcessCronBoss();
    const worker = vi.fn().mockResolvedValue(undefined);
    await boss.start();
    await boss.work("q", worker);
    await boss.schedule("q", "* * * * *", {}, {});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(worker).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(worker).toHaveBeenCalledTimes(2);
    await boss.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(worker).toHaveBeenCalledTimes(2);
  });

  it("send runs the worker at once (the catch-up replay)", async () => {
    const boss = createInProcessCronBoss();
    const worker = vi.fn().mockResolvedValue(undefined);
    await boss.work("q", worker);
    await boss.send("q", {}, {});
    expect(worker).toHaveBeenCalledTimes(1);
  });
});
