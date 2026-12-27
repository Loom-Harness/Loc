// The node kit's outbox relay schedule (`kit/node/platform/outbox`), run as the
// real source a deployable with a durable channel ships.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backoffMs,
  isRefusal,
  maxAttemptsFrom,
  RELAY,
  RETRY,
  retryAt,
  startRelayLoop,
} from "~/platform/outbox/relay-loop";
import { DELIVERY_RETRY, OUTBOX_RELAY } from "../../src/generator/_channels/delivery-policy.js";

describe("node kit: relay loop", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("carries the defaults the shared relay policy names", () => {
    expect(RELAY).toEqual({
      intervalMs: OUTBOX_RELAY.intervalMs,
      batchSize: OUTBOX_RELAY.batchSize,
      maxBackoffMs: OUTBOX_RELAY.maxBackoffMs,
      maxBackoffDoublings: OUTBOX_RELAY.maxBackoffDoublings,
    });
    expect(RETRY).toEqual(DELIVERY_RETRY);
  });

  it("doubles per failure and caps at both the doublings and the delay", () => {
    expect(backoffMs(500, 1)).toBe(1000);
    expect(backoffMs(500, 3)).toBe(4000);
    expect(backoffMs(500, 6)).toBe(30_000);
    expect(backoffMs(500, 50)).toBe(30_000);
  });

  it("passes at the interval, backs off after a failed pass and resets after a clean one", async () => {
    const results = [true, false, false, true, true];
    const drain = vi.fn(async () => results.shift() ?? true);
    const stop = startRelayLoop(drain, 100);
    await vi.advanceTimersByTimeAsync(100); // pass 1 ok
    expect(drain).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100); // pass 2 fails
    expect(drain).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(150); // backoff 200ms: not yet
    expect(drain).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(50); // pass 3 fails
    expect(drain).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(400); // backoff 400ms → pass 4 ok
    expect(drain).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(100); // reset: back to the interval
    expect(drain).toHaveBeenCalledTimes(5);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(drain).toHaveBeenCalledTimes(5);
  });
});

describe("node kit: a delivery that failed", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const named = (name: string, more: object = {}) => Object.assign(new Error("no"), { name }, more);

  /** The waits a delivery that always fails with `err` gets, in seconds. */
  const waits = (err: unknown, maxAttempts: number = RETRY.maxAttempts): number[] => {
    const out: number[] = [];
    for (let attempts = 1; ; attempts++) {
      const at = retryAt(err, attempts, { intervalMs: RELAY.intervalMs, maxAttempts });
      if (!at) return out;
      out.push((at.getTime() - Date.now()) / 1000);
    }
  };

  it("is tried for about half an hour while the failure may pass", () => {
    const outage = waits(new Error("connect ECONNREFUSED"));
    expect(outage).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 900]);
    expect(outage.reduce((a, b) => a + b) / 60).toBeGreaterThan(30);
  });

  it("parks after five tries when it was refused", () => {
    expect(waits(named("DomainError"))).toEqual([1, 2, 4, 8]);
    expect(waits(named("DomainError"), 2)).toEqual([1]);
  });

  it.each([
    ["a failed precondition or invariant", named("DomainError"), true],
    ["a row that is not there", named("AggregateNotFoundError"), true],
    [
      "a broken constraint",
      new Error("Failed query", { cause: named("e", { code: "23505" }) }),
      true,
    ],
    ["a 4xx of the service it called", named("RemoteCallError", { status: 422 }), true],
    ["a 5xx of the service it called", named("RemoteCallError", { status: 503 }), false],
    ["a 429 of the service it called", named("RemoteCallError", { status: 429 }), false],
    ["a call that never arrived", named("RemoteCallError", { status: 0 }), false],
    ["a full disk", named("e", { code: "53100" }), false],
    ["a mail server that is away", named("e", { code: "ECONNREFUSED" }), false],
  ])("counts %s as refused: %#", (_what, err, refused) => {
    expect(isRefusal(err)).toBe(refused);
  });

  it("takes the deployment's number of attempts, and the default for none", () => {
    expect(maxAttemptsFrom("3")).toBe(3);
    for (const none of [undefined, "", "0", "-1", "2.5", "many"])
      expect(maxAttemptsFrom(none)).toBe(RETRY.maxAttempts);
  });
});
