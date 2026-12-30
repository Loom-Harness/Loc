// The node kit's outbox relay schedule (`kit/node/platform/outbox`), run as the
// real source a deployable with a durable listener or channel ships.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backoffMs,
  failureText,
  type Lanes,
  lanesFor,
  RELAY,
  retryDelayMs,
  startRelay,
} from "~/platform/outbox/relay-loop";
import { NODE_RELAY } from "../../src/generator/_channels/delivery-policy.js";

/** An outbox of messages by destination, each delivery held open until it is ended. */
function outbox(messages: string[], over: Partial<Lanes> = {}) {
  const open: { to: string; end: () => void; fail: (error: Error) => void }[] = [];
  const failed: string[] = [];
  const picks = { count: 0 };
  const stop = startRelay({
    lanes: 8,
    intervalMs: 100,
    atOnce: (to) => (to.startsWith("fold") ? 1 : 2),
    along: (to) => (to.startsWith("fold.") ? ["fold.a", "fold.b"] : [to]),
    async deliver(busy, picked) {
      picks.count++;
      const at = messages.findIndex((to) => !busy.includes(to));
      if (at < 0) return;
      const [to] = messages.splice(at, 1) as [string];
      picked(to);
      await new Promise<void>((end, fail) => open.push({ to, end, fail }));
    },
    tidy: async () => {},
    failed: (error) => failed.push((error as Error).message),
    ...over,
  });
  const running = () => open.map(({ to }) => to);
  const finish = async (to: string, error?: Error): Promise<void> => {
    const [one] = open.splice(
      open.findIndex((d) => d.to === to),
      1,
    );
    if (error) {
      messages.unshift(to);
      one!.fail(error);
    } else one!.end();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { messages, running, finish, failed, picks, stop };
}

describe("node kit: relay loop", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("carries the numbers the delivery policy names", () => {
    expect(RELAY).toEqual(NODE_RELAY);
  });

  it("caps the backoff of the relay", () => {
    expect(backoffMs(500, 1)).toBe(1000);
    expect(backoffMs(500, 3)).toBe(4000);
    expect(backoffMs(500, 6)).toBe(30_000);
    expect(backoffMs(500, 50)).toBe(30_000);
  });

  it("keeps a failing delivery for about half an hour before it parks", () => {
    const waits = Array.from({ length: RELAY.maxAttempts - 1 }, (_, i) => retryDelayMs(i + 1));
    expect(waits.slice(0, 4)).toEqual([1000, 2000, 4000, 8000]);
    expect(waits.at(-1)).toBe(15 * 60_000);
    expect(waits.reduce((a, b) => a + b, 0) / 60_000).toBeCloseTo(32, 0);
  });

  it("leaves two connections of the pool to requests, and always has a lane", () => {
    expect([undefined, 1, 2, 3, 6, 10, 50].map(lanesFor)).toEqual([1, 1, 1, 1, 4, 8, 8]);
  });

  it("holds two lanes for a destination that hangs, and one for a fold", async () => {
    const box = outbox(["mail", "mail", "mail", "fold", "fold", "other"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(box.running()).toEqual(["mail", "mail", "fold", "other"]);
    await box.finish("fold");
    expect(box.running()).toEqual(["mail", "mail", "other", "fold"]);
    await box.finish("mail");
    expect(box.running()).toEqual(["mail", "other", "fold", "mail"]);
    box.stop();
  });

  it("runs the folds of one projection one after another, whichever event they are for", async () => {
    const box = outbox(["fold.a", "fold.b", "other"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(box.running()).toEqual(["fold.a", "other"]);
    await box.finish("fold.a");
    expect(box.running()).toEqual(["other", "fold.b"]);
    box.stop();
  });

  it("says why a delivery failed as text a row can hold, whatever was thrown", () => {
    expect(failureText(new Error("bad \0byte"))).toBe("bad byte");
    expect(failureText("x".repeat(9_000))).toHaveLength(2_000);
    expect(failureText(undefined)).toBe("undefined");
    expect(failureText(Object.create(null))).toBe("a value that is no text was thrown");
  });

  it("never runs more than its lanes", async () => {
    const box = outbox(["a", "b", "c", "d"], { lanes: 3 });
    await vi.advanceTimersByTimeAsync(100);
    expect(box.running()).toEqual(["a", "b", "c"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(box.running()).toHaveLength(3);
    await box.finish("b");
    expect(box.running()).toEqual(["a", "c", "d"]);
    box.stop();
  });

  it("picks what arrives while a delivery hangs, at the next poll", async () => {
    const box = outbox(["mail"]);
    await vi.advanceTimersByTimeAsync(100);
    box.messages.push("late");
    await vi.advanceTimersByTimeAsync(100);
    expect(box.running()).toEqual(["mail", "late"]);
    box.stop();
  });

  it("lets only the destination rest whose delivery was nobody's fault, longer each time", async () => {
    const box = outbox(["broker", "other", "other", "other"], { lanes: 1 });
    await vi.advanceTimersByTimeAsync(100);
    await box.finish("broker", new Error("away"));
    expect(box.failed).toEqual(["away"]);
    expect(box.running()).toEqual(["other"]);
    await vi.advanceTimersByTimeAsync(200); // rested 200 ms
    await box.finish("other");
    expect(box.running()).toEqual(["broker"]);
    await box.finish("broker", new Error("away"));
    await box.finish("other");
    await box.finish("other");
    await vi.advanceTimersByTimeAsync(300);
    expect(box.running()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200); // rested 400 ms
    expect(box.running()).toEqual(["broker"]);
    box.stop();
  });

  it("backs its polls off while it cannot pick, and resets after a clean one", async () => {
    let away = true;
    const box = outbox([], {
      deliver: async () => {
        box.picks.count++;
        if (away) throw new Error("no database");
      },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(box.picks.count).toBe(1);
    await vi.advanceTimersByTimeAsync(199);
    expect(box.picks.count).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(box.picks.count).toBe(2);
    away = false;
    await vi.advanceTimersByTimeAsync(400);
    expect(box.picks.count).toBe(3);
    await vi.advanceTimersByTimeAsync(100);
    expect(box.picks.count).toBe(4);
    expect(box.failed).toEqual(["no database", "no database"]);
    box.stop();
  });

  it("starts nothing once it is stopped", async () => {
    const box = outbox(["a", "a", "a"]);
    await vi.advanceTimersByTimeAsync(100);
    box.stop();
    await box.finish("a");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(box.running()).toEqual(["a"]);
  });
});
