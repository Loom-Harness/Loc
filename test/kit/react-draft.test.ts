// D-WRITE-DRAFT: the React kit's write draft, run as the real source the project
// ships.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../kit/react/src/api/client";
import { ATTEMPT_KEY } from "../../kit/react/src/platform/attempt-key";
import { EarlierSave, openDraft } from "../../kit/react/src/platform/draft";
import { REPEATS_FOR_MS } from "../../kit/react/src/platform/draft.params";
import { draftParamsTs } from "../../src/generator/react/write-runtime.js";
import {
  EFFECT_KEY_HEADER,
  REQUEST_KEY_TAKEN,
  REQUEST_RUNNING,
} from "../../src/ir/plan/effect-key.js";

interface Sent {
  id: string | undefined;
  input: string;
  key: string;
  version: string | undefined;
}

/** What the server does with one request: it answers, or the client gets `throws`. */
type Reply = string | { rowVersion: number } | { throws: unknown };

const LOST: Reply = { throws: new TypeError("Failed to fetch") };
const refusal = (status: number, code = "problem.other"): Reply => ({
  throws: new ApiError(status, "no", { code }),
});
const RUNNING = refusal(REQUEST_RUNNING.status, REQUEST_RUNNING.code);
const KEY_TAKEN = refusal(REQUEST_KEY_TAKEN.status, REQUEST_KEY_TAKEN.code);
/** A 409 or 403 with no problem body: a proxy's. */
const bare = (status: number): Reply => ({ throws: new ApiError(status, "no", null) });

function drafting(
  replies: Reply[],
  target: { id?: string; rowVersion?: number } = {},
  repeatsForMs = REPEATS_FOR_MS,
) {
  const sent: Sent[] = [];
  const clock = { now: 0 };
  const draft = openDraft<string, unknown>(
    async (to, input, headers) => {
      sent.push({
        id: to.id,
        input,
        key: headers[ATTEMPT_KEY]!,
        version: headers["If-Match"],
      });
      const reply = replies.shift();
      if (reply === undefined) throw new Error("the test has no reply left");
      if (typeof reply === "object" && "throws" in reply) throw reply.throws;
      return reply;
    },
    target,
    undefined,
    { now: () => clock.now, repeatsForMs },
  );
  return { draft, sent, clock };
}

const outcome = (send: Promise<unknown>): Promise<unknown> =>
  send.then(
    (answer) => answer,
    (err) => (err instanceof EarlierSave ? `earlier: ${err.outcome}` : (err as Error).message),
  );

describe("a write draft", () => {
  it("runs here on the values a server that keeps keys generates", () => {
    expect(ATTEMPT_KEY).toBe(EFFECT_KEY_HEADER);
    const values = (text: string) =>
      [...text.matchAll(/^export const (\w+): \w+ = (.*);$/gm)].map((m) => [m[1], m[2]]);
    const kit = readFileSync(
      join(__dirname, "../../kit/react/src/platform/draft.params.ts"),
      "utf8",
    );
    expect(values(kit)).toHaveLength(3);
    expect(values(draftParamsTs(true))).toEqual(values(kit));
    expect(values(draftParamsTs(false))[0]).toEqual(["REPEATS_FOR_MS", "0 * 60 * 60 * 1000"]);
  });

  it("names no record for a create", async () => {
    const { draft, sent } = drafting(["ok"]);
    await draft.send("x");
    expect(sent).toMatchObject([{ id: undefined, version: undefined }]);
  });

  it("sends the record and the version it was opened with", async () => {
    const { draft, sent } = drafting(["ok"], { id: "a", rowVersion: 3 });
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
    const { draft, sent } = drafting([LOST, refusal(502), RUNNING, "ok"]);
    for (const want of ["Failed to fetch", "no", "no answer yet", "ok"])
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

  it.each([
    401, 403, 409, 500, 503,
  ])("sends the changed values after a declared error of status %d, also one a repeat brought", async (status) => {
    const declared = { throws: new ApiError(status, "no", { type: "/errors/refused" }) };
    const { draft, sent } = drafting([declared, LOST, declared, "ok"]);
    await outcome(draft.send("a"));
    expect(await outcome(draft.send("b"))).toBe("Failed to fetch");
    expect(await outcome(draft.send("b"))).toBe("no");
    expect(await outcome(draft.send("c"))).toBe("ok");
    expect(sent.map((s) => s.input)).toEqual(["a", "b", "b", "c"]);
  });

  it("says that the first save went through, and does not send the changed values", async () => {
    const { draft, sent } = drafting([LOST, "first", "second"], { id: "a", rowVersion: 1 });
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
    const { draft, sent } = drafting([LOST, refusal(422), "ok"], { id: "a", rowVersion: 1 });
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
    ["still running", RUNNING, "no answer yet"],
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
    ["another caller holds the key", KEY_TAKEN],
    ["a 409 that names no reason", bare(409)],
    ["a 403 that names no reason", bare(403)],
  ])("cannot tell, and sends neither: %s", async (_what, reply) => {
    for (const next of ["10", "20"]) {
      const { draft, sent } = drafting([LOST, reply, "ok"]);
      await outcome(draft.send("10"));
      expect(await outcome(draft.send(next))).toBe("earlier: unknown");
      expect(draft.earlier).toBe("unknown");
      expect(sent.map((s) => s.input)).toEqual(["10", "10"]);
      expect(await draft.send(next)).toBe("ok");
      expect(sent[2]!.key).not.toBe(sent[0]!.key);
    }
  });

  it("does not hold a corrected form back for a request that keeps failing", async () => {
    for (const status of [500, 502, 503]) {
      const { draft, sent } = drafting([refusal(status), refusal(status), "ok"]);
      expect(await outcome(draft.send("boom"))).toBe("no");
      expect(await outcome(draft.send("fine"))).toBe("earlier: unknown");
      expect(await outcome(draft.send("fine"))).toBe("ok");
      expect(sent.map((s) => s.input)).toEqual(["boom", "boom", "fine"]);
      expect(sent[2]!.key).not.toBe(sent[0]!.key);
    }
  });

  it("takes the version from the saved record, when the save answers it", async () => {
    const { draft, sent } = drafting([LOST, { rowVersion: 7 }, "ok"], { id: "a", rowVersion: 1 });
    await outcome(draft.send("10"));
    expect(await outcome(draft.send("20"))).toBe("earlier: saved");
    await draft.send("20");
    expect(sent.map((s) => s.version)).toEqual(['"1"', '"1"', '"7"']);
  });

  it("repeats nothing on a server that keeps no keys", async () => {
    for (const next of ["10", "20"]) {
      const { draft, sent } = drafting([LOST, "ok"], {}, 0);
      await outcome(draft.send("10"));
      expect(await outcome(draft.send(next))).toBe("earlier: unknown");
      expect(sent).toHaveLength(1);
      expect(await draft.send(next)).toBe("ok");
    }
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
