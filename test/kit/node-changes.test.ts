// What a save writes (`kit/node/platform/changes`): the rows that differ from the stored ones.

import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { batches, builtOn, changedLists, changedOwners, changes } from "~/platform/changes";

const byId = (row: { id: string }) => row.id;
const compare = (stored: { id: string }[], rows: { id: string }[]) => {
  const { added, changed, removed } = changes(stored, rows, byId, byId);
  return { added: added.map(byId), changed: changed.map(byId), removed: removed.map(byId) };
};
const differs = (stored: unknown, value: unknown): boolean =>
  compare([{ id: "a", v: stored } as { id: string }], [{ id: "a", v: value } as { id: string }])
    .changed.length === 1;

describe("changes", () => {
  it("tells added, changed and removed rows apart, each in its own order", () => {
    const stored = [
      { id: "a", n: 1 },
      { id: "b", n: 2 },
      { id: "c", n: 3 },
    ];
    const rows = [
      { id: "d", n: 4 },
      { id: "c", n: 9 },
      { id: "b", n: 2 },
    ];
    expect(compare(stored, rows)).toEqual({ added: ["d"], changed: ["c"], removed: ["a"] });
  });

  it("ignores a stored column the save does not write", () => {
    expect(compare([{ id: "a", made: 1 } as { id: string }], [{ id: "a" }]).changed).toEqual([]);
  });

  it.each([
    ["nothing and no value", null, undefined],
    ["a date and the same date", new Date(5), new Date(5)],
    ["a decimal and its text", "1.5", new Decimal("1.5")],
    ["lists", ["x", 1], ["x", 1]],
    [
      "json whose keys the database reordered",
      { a: 1, b: [{ c: null }] },
      { b: [{ c: null }], a: 1 },
    ],
    ["json that leaves out what is undefined", { a: 1 }, { a: 1, b: undefined }],
  ])("sees no difference between %s", (_what, stored, value) => {
    expect(differs(stored, value)).toBe(false);
  });

  it.each([
    ["no value and an empty one", null, ""],
    ["a number and its text", 1, "1"],
    ["two dates", new Date(5), new Date(6)],
    ["a reordered list", ["x", "y"], ["y", "x"]],
    ["a shorter list", ["x"], ["x", "y"]],
    ["a list and an object", ["x"], { 0: "x" }],
    ["json with a null key and without it", { a: 1, b: null }, { a: 1 }],
    ["json with another key", { a: 1, b: null }, { a: 1, c: null }],
    ["json that differs deep down", { a: [{ b: 1 }] }, { a: [{ b: 2 }] }],
  ])("sees the difference between %s", (_what, stored, value) => {
    expect(differs(stored, value)).toBe(true);
  });
});

describe("changedLists", () => {
  const row = (parentId: string, ordinal: number, k: string) => ({ parentId, ordinal, k });

  it("replaces a list that differs whole and leaves the others", () => {
    const stored = [row("a", 0, "x"), row("b", 0, "x"), row("a", 1, "y")];
    const rows = [row("a", 0, "x"), row("a", 1, "z"), row("b", 0, "x"), row("c", 0, "n")];
    expect(changedLists(stored, rows, ["a", "b"])).toEqual({
      replaced: ["a"],
      added: [row("a", 0, "x"), row("a", 1, "z"), row("c", 0, "n")],
    });
  });

  it("deletes the list of an owner that holds nothing any more", () => {
    expect(changedLists([row("a", 0, "x")], [], ["a"])).toEqual({
      replaced: ["a"],
      added: [],
    });
  });

  it("replaces a stored list that was empty, which another request may have filled since", () => {
    const rows = [row("a", 0, "x"), row("new", 0, "y")];
    expect(changedLists([], rows, ["a", "b"])).toEqual({ replaced: ["a"], added: rows });
  });
});

describe("changedOwners", () => {
  it("names the stored owners whose one part the save changes, and no other", () => {
    const part = (id: string, of: string, n = 1) => ({ id, of, n });
    const before = [
      part("1", "same"),
      part("2", "edited"),
      part("3", "replaced"),
      part("4", "gone"),
    ];
    const rows = [
      part("1", "same"),
      part("2", "edited", 2),
      part("5", "replaced"),
      part("6", "filled"),
      part("7", "new"),
    ];
    const owners = ["same", "edited", "replaced", "gone", "filled", "empty"];
    expect(changedOwners(before, rows, (row) => row.of, owners)).toEqual([
      "edited",
      "replaced",
      "gone",
      "filled",
    ]);
  });
});

describe("builtOn", () => {
  it("names the parts a save changes or stores something below, of those that were there", () => {
    const before = ["a", "b", "c"].map((id) => ({ id, n: 1 }));
    const rows = [
      { id: "a", n: 1 },
      { id: "b", n: 2 },
      { id: "c", n: 1 },
      { id: "new", n: 1 },
    ];
    expect(builtOn(before, rows, ["c", "new"])).toEqual(["b", "c"]);
    expect(builtOn(undefined, rows, ["c"])).toEqual([]);
  });
});

describe("batches", () => {
  it("cuts the rows into slices and yields none for no rows", () => {
    expect(batches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(batches([])).toEqual([]);
  });

  it("keeps a batch below the parameters one statement takes", () => {
    const wide = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`c${i}`, i]));
    const sizes = batches(Array.from({ length: 400 }, () => wide)).map((b) => b.length);
    expect(sizes).toEqual([327, 73]);
    expect(batches(Array.from({ length: 501 }, () => "id")).map((b) => b.length)).toEqual([500, 1]);
  });
});
