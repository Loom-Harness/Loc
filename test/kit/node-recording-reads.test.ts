// The node kit's recorded reads (`kit/node/platform/recording-reads`): the
// record is written before the answer comes back, one call per recorder, and a
// failed record answers nothing.
import { describe, expect, it } from "vitest";
import {
  bySubject,
  type Disclosed,
  disclosing,
  type ReadsAt,
  type Recorder,
  recordingReads,
  type ServedRow,
  type ServedRows,
  servedFields,
} from "~/platform/recording-reads";

const row = (id: string, more: Partial<ServedRow> = {}): ServedRow => ({
  shape: "Visit",
  id,
  fields: ["notes"],
  disclosed: [],
  ...more,
});
const phi = (field: string, id: string): Disclosed => ({
  field,
  tags: ["phi"],
  of: ["Patient", id],
});

const at: ReadsAt = { db: {}, events: {} };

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
    await expect(recordingReads(at, "R", read)).rejects.toThrow("no room");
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
      served.add(write, row("1", { disclosed: [phi("notes", "p")] }));
      served.add(
        write,
        row("1", { fields: ["fee"], disclosed: [phi("notes", "p"), phi("fee", "p")] }),
      );
      served.add(write, row("1", { shape: "Card" }));
    });
    expect(calls[0]?.rows).toEqual([
      row("1", { fields: ["notes", "fee"], disclosed: [phi("notes", "p"), phi("fee", "p")] }),
      row("1", { shape: "Card" }),
    ]);
  });

  it("cannot be made by hand", async () => {
    const { write } = recorder();
    const read = async (served: ServedRows) => served.add(write, row("1"));
    // @ts-expect-error only `recordingReads` hands one out
    await read({ add: () => {}, record: () => Promise.resolve() });
  });
});

describe("the values disclosed", () => {
  const both = row("1", {
    disclosed: [
      phi("notes", "p"),
      phi("fee", "p"),
      { field: "remark", tags: ["pii"], of: ["Doctor", "d"] },
    ],
  });

  it("make one group per data subject", () => {
    expect(bySubject(both)).toEqual([
      { fields: ["notes", "fee"], subjectType: "Patient", subjectId: "p" },
      { fields: ["remark"], subjectType: "Doctor", subjectId: "d" },
    ]);
  });

  it("are picked by tag", () => {
    expect(bySubject(both, ["pii"]).map((g) => g.fields)).toEqual([["remark"]]);
    expect(bySubject(both, ["none"])).toEqual([]);
  });

  it("are those the serialized row holds: a masked one is null", () => {
    const body = { id: "1", notes: null, fee: 0, open: false };
    expect(servedFields(body)).toEqual(["id", "fee", "open"]);
    expect(disclosing(body.notes, "notes", ["phi"], ["Patient", "p"])).toEqual([]);
    expect(disclosing(body.fee, "fee", ["phi"], ["Patient", "p"])).toEqual([phi("fee", "p")]);
  });
});
