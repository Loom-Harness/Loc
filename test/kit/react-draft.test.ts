// D-WRITE-DRAFT: the React kit's write draft, run as the real source the project
// ships.
import { describe, expect, it } from "vitest";
import { ApiError } from "../../kit/react/src/api/client";
import { ATTEMPT_KEY } from "../../kit/react/src/platform/attempt-key";
import {
  ANOTHER_CALLER,
  EarlierSave,
  openDraft,
  REPEATS_FOR_MS,
  STILL_RUNNING,
} from "../../kit/react/src/platform/draft";
import {
  EFFECT_KEY_HEADER,
  IDEMPOTENCY_IN_FLIGHT_DETAIL,
  IDEMPOTENCY_KEY_TTL_HOURS,
  IDEMPOTENCY_OTHER_CALLER_DETAIL,
} from "../../src/ir/plan/effect-key.js";

interface Sent {
  id: string;
  input: string;
  key: string;
  version: string | undefined;
}

/** What the server does with one request: it answers, or the client gets `throws`. */
type Reply = string | { throws: unknown };

const LOST: Reply = { throws: new TypeError("Failed to fetch") };
const refusal = (status: number, detail = "no"): Reply => ({
  throws: new ApiError(status, detail, { detail }),
});

function drafting(replies: Reply[], target: { id?: string; version?: number } = {}) {
  const sent: Sent[] = [];
  const clock = { now: 0 };
  const draft = openDraft<string, string>(
    async (to, input, headers) => {
      sent.push({
        id: to.id,
        input,
        key: headers[ATTEMPT_KEY]!,
        version: headers["If-Match"],
      });
      const reply = replies.shift();
      if (reply === undefined) throw new Error("the test has no reply left");
      if (typeof reply !== "string") throw reply.throws;
      return reply;
    },
    target,
    undefined,
    () => clock.now,
  );
  return { draft, sent, clock };
}

const outcome = (send: Promise<unknown>): Promise<unknown> =>
  send.then(
    (answer) => answer,
    (err) => (err instanceof EarlierSave ? `earlier: ${err.outcome}` : (err as Error).message),
  );

describe("a write draft", () => {
  it("shares the key store's words with the server", () => {
    expect(ATTEMPT_KEY).toBe(EFFECT_KEY_HEADER);
    expect(STILL_RUNNING).toBe(IDEMPOTENCY_IN_FLIGHT_DETAIL);
    expect(ANOTHER_CALLER).toBe(IDEMPOTENCY_OTHER_CALLER_DETAIL);
    expect(REPEATS_FOR_MS).toBeLessThanOrEqual((IDEMPOTENCY_KEY_TTL_HOURS * 3_600_000) / 2);
  });

  it("sends the record and the version it was opened with", async () => {
    const { draft, sent } = drafting(["ok"], { id: "a", version: 3 });
    await draft.send("x");
    expect(sent).toMatchObject([{ id: "a", version: '"3"' }]);
  });

  it("is one send while a send runs", async () => {
    const { draft, sent } = drafting(["ok"]);
    const [first, second] = await Promise.all([draft.send("x"), draft.send("x")]);
    expect([first, second, sent.length]).toEqual(["ok", "ok", 1]);
  });

  it("makes an equal write again on purpose, once the first has its answer", async () => {
    const { draft, sent } = drafting(["one", "two"]);
    expect([await draft.send("x"), await draft.send("x")]).toEqual(["one", "two"]);
    expect(sent[0]!.key).not.toBe(sent[1]!.key);
  });

  it("repeats the key of an unanswered write with the same values", async () => {
    const { draft, sent } = drafting([LOST, refusal(502), refusal(409, STILL_RUNNING), "ok"]);
    for (const want of ["Failed to fetch", "no", STILL_RUNNING, "ok"])
      expect(await outcome(draft.send("x"))).toBe(want);
    expect(new Set(sent.map((s) => s.key)).size).toBe(1);
    expect(draft.settled).toBe(true);
  });

  it("does not repeat the key of a refused write", async () => {
    const { draft, sent } = drafting([refusal(422), "ok"]);
    await outcome(draft.send("x"));
    await draft.send("x");
    expect(sent[0]!.key).not.toBe(sent[1]!.key);
  });

  it("says that the first save went through, and does not send the changed values", async () => {
    const { draft, sent } = drafting([LOST, "first", "second"], { id: "a", version: 1 });
    await outcome(draft.send("10"));
    expect(await outcome(draft.send("20"))).toBe("earlier: saved");
    expect(draft.earlier).toEqual({ saved: "first" });
    expect(sent.map((s) => s.input)).toEqual(["10", "10"]);
    expect(sent[0]!.key).toBe(sent[1]!.key);

    // The next submit is a write of its own, on the version the first save made.
    expect(await draft.send("20")).toBe("second");
    expect(draft.earlier).toBeUndefined();
    expect(sent[2]).toMatchObject({ input: "20", version: '"2"' });
    expect(sent[2]!.key).not.toBe(sent[0]!.key);
  });

  it("sends the changed values once the server refuses the old ones", async () => {
    const { draft, sent } = drafting([LOST, refusal(422), "ok"], { id: "a", version: 1 });
    await outcome(draft.send("10"));
    expect(await draft.send("20")).toBe("ok");
    expect(sent.map((s) => [s.input, s.version])).toEqual([
      ["10", '"1"'],
      ["10", '"1"'],
      ["20", '"1"'],
    ]);
    expect(sent[2]!.key).not.toBe(sent[0]!.key);
  });

  it.each([
    ["lost again", LOST, "Failed to fetch"],
    ["still running", refusal(409, STILL_RUNNING), STILL_RUNNING],
    ["signed out", refusal(401), "no"],
  ])("sends nothing else while the old request is open: %s", async (_what, reply, message) => {
    const { draft, sent } = drafting([LOST, reply, "first"]);
    await outcome(draft.send("10"));
    expect(await outcome(draft.send("20"))).toBe(message);
    expect(await outcome(draft.send("20"))).toBe("earlier: saved");
    expect(sent.map((s) => s.input)).toEqual(["10", "10", "10"]);
    expect(new Set(sent.map((s) => s.key)).size).toBe(1);
  });

  it.each([
    "10",
    "20",
  ])("cannot tell once the caller is another one (then sends %s)", async (next) => {
    const { draft, sent } = drafting([LOST, refusal(403, ANOTHER_CALLER), "ok"]);
    await outcome(draft.send("10"));
    expect(await outcome(draft.send(next))).toBe("earlier: unknown");
    expect(draft.earlier).toBe("unknown");
    expect(sent.map((s) => s.input)).toEqual(["10", "10"]);
    expect(await draft.send(next)).toBe("ok");
    expect(sent[2]!.key).not.toBe(sent[0]!.key);
  });

  it("takes a refusal of the write itself, 403 included, as nothing saved", async () => {
    const { draft, sent } = drafting([LOST, refusal(403), "ok"]);
    await outcome(draft.send("10"));
    expect(await draft.send("20")).toBe("ok");
    expect(sent.map((s) => s.input)).toEqual(["10", "10", "20"]);
  });

  it("does not repeat a key the server may have dropped", async () => {
    const { draft, sent, clock } = drafting([LOST, "ok"]);
    await outcome(draft.send("x"));
    clock.now = REPEATS_FOR_MS;
    expect(await outcome(draft.send("x"))).toBe("earlier: unknown");
    expect(sent).toHaveLength(1);
    expect(await draft.send("x")).toBe("ok");
    expect(sent[0]!.key).not.toBe(sent[1]!.key);
  });

  it("is a value to await, not a promise", async () => {
    const { draft } = drafting([]);
    expect("then" in draft).toBe(false);
    expect(await draft).toBe(draft);
  });
});
