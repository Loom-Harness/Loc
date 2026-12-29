// The node kit's wait for a database that is away (`kit/node/platform/await-database`),
// and which errors say so (`databaseTrouble`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AWAIT_DATABASE, awaitDatabase } from "~/platform/await-database";
import { DatabaseUnavailable, databaseTrouble, watchDatabase } from "~/platform/obs/database";
import {
  CHANNEL_CONSUMER,
  CHANNEL_RECONNECT,
} from "../../src/generator/_channels/delivery-policy.js";

const refused = () => new DatabaseUnavailable(new Error("connect ECONNREFUSED"));
const query = (cause: unknown) => new Error("Failed query", { cause });
const coded = (code: string, message = "refused") => Object.assign(new Error(message), { code });

describe("node kit: what an error says of the database", () => {
  it.each([
    ["no connection", query(refused()), "away"],
    ["a server that shuts down", query(coded("57P01")), "lost"],
    ["a connection exception", coded("08006"), "lost"],
    ["a dropped connection", query(new Error("Connection terminated unexpectedly")), "lost"],
    [
      "a rollback on a dropped connection",
      query(new Error("Client has encountered a connection error and is not queryable")),
      "lost",
    ],
    ["a refused row", query(coded("23505")), undefined],
    ["a cancelled statement", query(coded("57014")), undefined],
    ["another system that is away", query(coded("ECONNREFUSED")), undefined],
    ["no error at all", "text", undefined],
  ])("%s", (_name, err, trouble) => {
    expect(databaseTrouble(err)).toBe(trouble);
  });

  it("knows a socket error of the database's own connection from any other", () => {
    let connected: (client: unknown) => void = () => {};
    let broke: (err: unknown) => void = () => {};
    watchDatabase({
      options: {},
      on: (_event: string, listen: typeof connected) => {
        connected = listen;
      },
      connect: () => undefined,
    });
    connected({
      query: () => undefined,
      on: (event: string, listen: typeof broke) => {
        if (event === "error") broke = listen;
      },
    });
    const reset = coded("ECONNRESET", "read ECONNRESET");
    expect(databaseTrouble(query(reset))).toBeUndefined();
    // `pg` fails the running statement with the error it emits.
    broke(reset);
    expect(databaseTrouble(query(reset))).toBe("lost");
  });
});

describe("node kit: a delivery while the database is away", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("carries the numbers the shared delivery policy names", () => {
    expect(AWAIT_DATABASE).toEqual({
      ...CHANNEL_RECONNECT,
      maxLost: CHANNEL_CONSUMER.maxAttempts,
    });
  });

  it("is run again until the database answers, however long that takes", async () => {
    const back = Date.now() + 3_600_000;
    const ran: boolean[] = [];
    const waiting = vi.fn();
    const delivery = awaitDatabase(
      async (again) => {
        ran.push(again);
        if (Date.now() < back) throw refused();
      },
      { waiting, alive: () => true },
    );
    await vi.advanceTimersByTimeAsync(3_600_000 + AWAIT_DATABASE.maxDelayMs);
    expect(await delivery).toEqual({ ended: "done" });
    expect(ran.slice(0, 3)).toEqual([false, true, true]);
    expect(waiting).toHaveBeenCalledTimes(ran.length - 1);
    // Backed off: about one run in 15 s.
    expect(ran.length).toBeLessThan(260);
  });

  it("fails at once for a reason of its own, and after an outage too", async () => {
    const own = new Error("no such order");
    const opts = { waiting: () => {}, alive: () => true };
    expect(await awaitDatabase(() => Promise.reject(own), opts)).toEqual({
      ended: "failed",
      error: own,
    });
    const later = awaitDatabase((again) => Promise.reject(again ? own : refused()), opts);
    await vi.advanceTimersByTimeAsync(AWAIT_DATABASE.baseDelayMs);
    expect(await later).toEqual({ ended: "failed", error: own });
  });

  it("fails when it loses its connection every time", async () => {
    const work = vi.fn(() => Promise.reject(coded("57P02")));
    const delivery = awaitDatabase(work, { waiting: () => {}, alive: () => true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await delivery).toMatchObject({ ended: "failed" });
    expect(work).toHaveBeenCalledTimes(AWAIT_DATABASE.maxLost);
  });

  it("is given up when the message is no longer its own", async () => {
    let mine = true;
    const work = vi.fn(() => Promise.reject(refused()));
    const delivery = awaitDatabase(work, { waiting: () => {}, alive: () => mine });
    await vi.advanceTimersByTimeAsync(0);
    mine = false;
    await vi.advanceTimersByTimeAsync(AWAIT_DATABASE.baseDelayMs);
    expect(await delivery).toEqual({ ended: "left" });
    expect(work).toHaveBeenCalledTimes(1);
  });
});
