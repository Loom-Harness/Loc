// The node kit's test clock (`kit/node/platform/test-clock.ts`), run as the
// real source a deployable whose tests move time ships.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  advanceTestClock,
  installTestClock,
  onClockAdvance,
  realNow,
  resetTestClock,
} from "~/platform/test-clock";

const DAY = 86_400_000;
const Real = Date;

afterEach(() => {
  resetTestClock();
  globalThis.Date = Real;
});

describe("node kit: test clock", () => {
  it("moves every read of the time, and leaves dates built from a value alone", async () => {
    installTestClock();
    const before = Date.now();
    await advanceTestClock(31 * DAY);
    expect(Date.now() - before).toBeGreaterThanOrEqual(31 * DAY);
    // The constructor with no argument is its own path through the proxy.
    // biome-ignore lint/complexity/useDateNow: the constructor is what is under test
    expect(new Date().getTime() - before).toBeGreaterThanOrEqual(31 * DAY);
    expect(realNow().getTime() - before).toBeLessThan(DAY);
    expect(new Date("2026-01-01T00:00:00Z").toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(new Date(0).getTime()).toBe(0);
    expect(new Date() instanceof Real).toBe(true);
  });

  it("tells each listener the span it slept through, and reset reports a moved clock", async () => {
    const listener = vi.fn(async () => {});
    const remove = onClockAdvance(listener);
    await advanceTestClock(DAY);
    const [from, to] = listener.mock.calls[0] as unknown as [number, number];
    expect(to - from).toBeGreaterThanOrEqual(DAY);
    expect(resetTestClock()).toBe(true);
    expect(resetTestClock()).toBe(false);
    remove();
    await advanceTestClock(DAY);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
