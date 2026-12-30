// The node kit's recorded reads (`kit/node/platform/recording-reads`): the
// record is written before the answer comes back, one call per recorder, and a
// failed record answers nothing.
import { describe, expect, it } from "vitest";
import {
  type Disclosed,
  disclosedFields,
  heldRows,
  type ReadsAt,
  type Recorder,
  recordingReads,
  type ServedRow,
  type ServedRows,
} from "~/platform/recording-reads";

const row = (id: string, more: Partial<ServedRow> = {}): ServedRow => ({
  shape: "Visit",
  id,
  fields: ["notes"],
  disclosed: [],
  ...more,
});
const phi = (field: string): Disclosed => ({ field, tags: ["phi"] });

// The recorded reads hand it on and look at nothing in it.
const at = {} as ReadsAt;

function recorder() {
  const calls: { at: ReadsAt; name: string; rows: readonly ServedRow[] }[] = [];
  const write: Recorder = async (on, name, rows) => {
    await Promise.resolve();
    calls.push({ at: on, name, rows });
  };
  return { calls, write };
}

describe("a recorded read", () => {
  it("writes every row of the answer in one call, before the answer", async () => {
    const { calls, write } = recorder();
    const answer = await recordingReads(at, "ListVisits", async (served) => {
      for (const id of ["1", "2", "3"]) served.add(write, row(id));
      expect(calls).toEqual([]);
      return "page";
    });
    expect(answer).toBe("page");
    expect(calls).toEqual([{ at, name: "ListVisits", rows: [row("1"), row("2"), row("3")] }]);
  });

  it("answers nothing when the record fails, and records nothing when the read does", async () => {
    const fails: Recorder = () => Promise.reject(new Error("no room"));
    const read = async (served: ServedRows) => served.add(fails, row("1"));
    // An internal error whatever the recorder raised, which stays as its cause.
    await expect(recordingReads(at, "R", read)).rejects.toMatchObject({
      message: "the read R was not recorded",
      cause: { message: "no room" },
    });
    const { calls, write } = recorder();
    const refused = recordingReads(at, "R", async (served) => {
      served.add(write, row("1"));
      throw new Error("forbidden");
    });
    await expect(refused).rejects.toThrow("forbidden");
    expect(calls).toEqual([]);
  });

  it("calls no recorder for an answer with no observed row", async () => {
    const { calls } = recorder();
    expect(await recordingReads(at, "R", async () => null)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("records a row the answer holds twice once, with all it served", async () => {
    const { calls, write } = recorder();
    await recordingReads(at, "R", async (served) => {
      served.add(write, row("1", { disclosed: [phi("notes")] }));
      served.add(write, row("1", { fields: ["fee"], disclosed: [phi("notes"), phi("fee")] }));
      served.add(write, row("1", { shape: "Card" }));
    });
    expect(calls[0]?.rows).toEqual([
      row("1", { fields: ["notes", "fee"], disclosed: [phi("notes"), phi("fee")] }),
      row("1", { shape: "Card" }),
    ]);
  });

  it("cannot be made by hand", async () => {
    const { write } = recorder();
    const read = async (served: ServedRows) => served.add(write, row("1"));
    const made = { add: () => {}, addAll: () => {}, record: () => Promise.resolve() };
    // The claim is the next line's type error; at run time the double takes the row.
    // @ts-expect-error only `recordingReads` hands one out
    expect(await read(made)).toBeUndefined();
  });
});

describe("rows held until their reader knows whether it answers them", () => {
  const held = (write: Recorder) =>
    heldRows((served) => {
      served.add(write, row("1"));
      return ["one"];
    });

  it("are recorded by the answer that takes them", async () => {
    const { calls, write } = recorder();
    const answer = await recordingReads(at, "R", async (served) => held(write).answer(served));
    expect(answer).toEqual(["one"]);
    expect(calls).toEqual([{ at, name: "R", rows: [row("1")] }]);
  });

  it("leave nothing when a body only computes on them", async () => {
    const { calls, write } = recorder();
    expect(await recordingReads(at, "R", async () => held(write).unanswered().length)).toBe(1);
    expect(calls).toEqual([]);
  });
});

describe("the fields disclosed", () => {
  const both = row("1", {
    disclosed: [phi("notes"), phi("fee"), phi("notes"), { field: "remark", tags: ["pii"] }],
  });

  it("are listed once each", () => {
    expect(disclosedFields(both)).toEqual(["notes", "fee", "remark"]);
  });

  it("are picked by tag", () => {
    expect(disclosedFields(both, ["pii"])).toEqual(["remark"]);
    expect(disclosedFields(both, ["none"])).toEqual([]);
  });
});
