// The rows a load keeps for the save (`kit/node/platform/kept-rows`, D-REQUEST-TX).
// What they are worth against a second writer runs on a real Postgres:
// `test/behavioral/kept-rows.mjs`.

import { describe, expect, it } from "vitest";
import { keepLoaded, keepSaved, keptAt, keptBelow } from "~/platform/kept-rows";
import { type Db, principalScope } from "~/platform/store";
import { type Delivery, type Work, withWork } from "~/platform/work";

const db = {
  transaction: (body: (tx: Db) => Promise<unknown>) => body(db),
} as unknown as Db;
const quiet: Delivery = {
  record: async (raised) => raised,
  deliver: async () => undefined,
  failed: () => undefined,
  unwritten: () => undefined,
};
const request = (body: (work: Work<unknown>) => Promise<void>, reads = false): Promise<void> =>
  withWork(db, principalScope({ id: "ann" }, "acme"), quiet, (work) =>
    work.request(body, { reads }),
  );

type Below = { line: object[] };
/** What a save of order 1 that has found its root at `version` compares with. */
const save = (work: Work<unknown>, version: number) => keptAt<Below>(work, "Order", "1", version);
const below = (work: Work<unknown>, version: number) =>
  keptBelow<Below>(work, "Order", "1", version);
/** A load that reads `line` where nothing is kept; answers its lines. */
const load = (work: Work<unknown>, version: number, line: object[]): object[] => {
  const kept = below(work, version);
  keepLoaded(work, "Order", "1", version, kept, () => ({ line }));
  return kept.rows?.line ?? line;
};
const nothing = { entry: undefined, rows: undefined };

describe("the rows a load kept", () => {
  it("are what a save compares with, while the root is the one it read", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a" }]);
      expect(save(work, 7)).toEqual({ line: [{ id: "a" }] });
    }));

  it("are left by a save that found the root at another version", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a" }]);
      expect(save(work, 8)).toBeUndefined();
    }));

  it("are of one aggregate and one row", () =>
    request(async (work) => {
      keepLoaded(work, "Order", "2", 7, nothing, () => ({ line: [] }));
      keepLoaded(work, "Shop.Order", "1", 7, nothing, () => ({ line: [] }));
      expect(save(work, 7)).toBeUndefined();
    }));

  it("do not follow what a body changes in place", () =>
    request(async (work) => {
      const line = { id: "a", at: new Date(5), words: ["x"], raw: { deep: [{ n: 1 }] } };
      load(work, 7, [line]);
      line.at.setTime(6);
      line.words.push("y");
      line.raw.deep[0]!.n = 2;
      expect(save(work, 7)?.line).toEqual([
        { id: "a", at: new Date(5), words: ["x"], raw: { deep: [{ n: 1 }] } },
      ]);
    }));

  it("are not kept, nor listed, in a request that only reads", () =>
    request(async (work) => {
      let listed = false;
      keepLoaded(work, "Order", "1", 7, nothing, () => {
        listed = true;
        return { line: [] };
      });
      expect([listed, save(work, 7)]).toEqual([false, undefined]);
    }, true));
});

describe("the rows a save kept", () => {
  it("are what the next save compares with, at the version that one left", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a" }]);
      keepSaved(work, "Order", "1", 8, { line: [{ id: "b" }] });
      expect(save(work, 8)).toEqual({ line: [{ id: "b" }] });
      expect(save(work, 7)).toBeUndefined();
    }));

  it("go with a savepoint that is rolled back, and leave what the load kept", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a" }]);
      await work
        .transaction(async (inner) => {
          keepSaved(inner, "Order", "1", 8, { line: [] });
          throw new Error("refused");
        })
        .catch(() => undefined);
      expect(save(work, 7)).toEqual({ line: [{ id: "a" }] });
    }));
});

describe("a second load", () => {
  it("takes the rows from memory, while the root is the one it read", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a" }]);
      expect(load(work, 7, [{ id: "not read" }])).toEqual([{ id: "a" }]);
      // Somebody else has saved the root since.
      expect(load(work, 8, [{ id: "b" }])).toEqual([{ id: "b" }]);
      expect(load(work, 8, [{ id: "not read" }])).toEqual([{ id: "b" }]);
    }));

  it("takes them after a save that left them as they were", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a", raw: { at: "x" } }]);
      keepSaved(work, "Order", "1", 8, { line: [{ id: "a", raw: { at: "x" } }] });
      expect(load(work, 8, [{ id: "not read" }])).toEqual([{ id: "a", raw: { at: "x" } }]);
    }));

  it("reads them again after a save that changed one, and keeps what it read", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a", n: "1.50" }]);
      keepSaved(work, "Order", "1", 8, { line: [{ id: "a", n: "2" }] });
      expect(load(work, 8, [{ id: "a", n: "2.00" }])).toEqual([{ id: "a", n: "2.00" }]);
      expect(load(work, 8, [])).toEqual([{ id: "a", n: "2.00" }]);
    }));

  it("gets a copy of its own", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a", raw: { n: 1 } }]);
      const [first] = load(work, 7, []) as { raw: { n: number } }[];
      first!.raw.n = 2;
      expect(load(work, 7, [])).toEqual([{ id: "a", raw: { n: 1 } }]);
    }));

  it("keeps nothing it read while a save went on", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a" }]);
      const kept = below(work, 9);
      keepSaved(work, "Order", "1", 8, { line: [{ id: "b" }] });
      keepLoaded(work, "Order", "1", 9, kept, () => ({ line: [{ id: "a" }] }));
      expect(save(work, 8)).toEqual({ line: [{ id: "b" }] });
    }));
});
