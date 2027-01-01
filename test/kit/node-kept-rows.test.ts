// The rows a load keeps for the next one (`kit/node/platform/kept-rows`, D-REQUEST-TX).
// What they are worth against a second writer runs on a real Postgres:
// `test/behavioral/kept-rows.mjs`.

import { describe, expect, it } from "vitest";
import { keepLoaded, keepSaved, keptBelow } from "~/platform/kept-rows";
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
/** A load of order 1 whose root has `version`, undefined without the capability.  It reads
 *  `line` where nothing is kept; answers its lines. */
const load = (work: Work<unknown>, version: number | undefined, line: object[]): object[] => {
  const kept = keptBelow<Below>(work, "Order", "1", version);
  keepLoaded(work, "Order", "1", version, kept, () => ({ line }));
  return kept.rows?.line ?? line;
};
const save = (work: Work<unknown>, version: number | undefined, line: object[]): void =>
  keepSaved(work, "Order", "1", version, { line });
const nothing = { entry: undefined, rows: undefined };
const notRead = [{ id: "not read" }];

describe("a second load of a row with a version", () => {
  it("takes the rows from memory, while the root is the one it read", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a" }]);
      expect(load(work, 7, notRead)).toEqual([{ id: "a" }]);
      // Somebody else has saved the root since.
      expect(load(work, 8, [{ id: "b" }])).toEqual([{ id: "b" }]);
      expect(load(work, 8, notRead)).toEqual([{ id: "b" }]);
    }));

  it("takes them after a save that left them as they were", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a", raw: { at: "x" } }]);
      save(work, 8, [{ id: "a", raw: { at: "x" } }]);
      expect(load(work, 8, notRead)).toEqual([{ id: "a", raw: { at: "x" } }]);
    }));

  it("reads them again after a save that changed one, and keeps what it read", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a", n: "1.50" }]);
      save(work, 8, [{ id: "a", n: "2" }]);
      expect(load(work, 8, [{ id: "a", n: "2.00" }])).toEqual([{ id: "a", n: "2.00" }]);
      expect(load(work, 8, notRead)).toEqual([{ id: "a", n: "2.00" }]);
    }));

  it("reads them after a save of a version the kept ones are not of", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a" }]);
      save(work, 9, [{ id: "a" }]);
      expect(load(work, 9, [{ id: "read" }])).toEqual([{ id: "read" }]);
    }));
});

describe("a second load of a row without a version", () => {
  it("reads the rows again: nothing says that they are current", () =>
    request(async (work) => {
      let listed = false;
      keepLoaded(work, "Order", "1", undefined, nothing, () => {
        listed = true;
        return { line: [] };
      });
      expect([listed, load(work, undefined, [{ id: "theirs" }])]).toEqual([
        false,
        [{ id: "theirs" }],
      ]);
    }));

  it("takes those read since this transaction saved the root, whose row it has locked", () =>
    request(async (work) => {
      load(work, undefined, [{ id: "a" }]);
      // The save does not know whether the table holds more by now.
      save(work, undefined, [{ id: "a" }]);
      expect(load(work, undefined, [{ id: "a" }, { id: "theirs" }])).toHaveLength(2);
      expect(load(work, undefined, notRead)).toHaveLength(2);
      save(work, undefined, [{ id: "a" }, { id: "theirs" }]);
      expect(load(work, undefined, notRead)).toHaveLength(2);
      save(work, undefined, [{ id: "a" }]);
      expect(load(work, undefined, [{ id: "a" }])).toHaveLength(1);
    }));

  it("reads them again once the savepoint of that save is rolled back, and its lock with it", () =>
    request(async (work) => {
      await work
        .transaction(async (inner) => {
          save(inner, undefined, []);
          load(inner, undefined, []);
          throw new Error("refused");
        })
        .catch(() => undefined);
      expect(load(work, undefined, [{ id: "theirs" }])).toEqual([{ id: "theirs" }]);
    }));
});

describe("the rows a load kept", () => {
  it("are of one aggregate and one row", () =>
    request(async (work) => {
      keepLoaded(work, "Order", "2", 7, nothing, () => ({ line: notRead }));
      keepLoaded(work, "Shop.Order", "1", 7, nothing, () => ({ line: notRead }));
      expect(load(work, 7, [])).toEqual([]);
    }));

  it("do not follow what a body changes in place, and each load gets a copy", () =>
    request(async (work) => {
      const line = { id: "a", at: new Date(5), words: ["x"], raw: { deep: [{ n: 1 }] } };
      load(work, 7, [line]);
      const was = { id: "a", at: new Date(5), words: ["x"], raw: { deep: [{ n: 1 }] } };
      for (const held of [line, ...(load(work, 7, notRead) as (typeof line)[])]) {
        held.at.setTime(6);
        held.words.push("y");
        held.raw.deep[0]!.n = 2;
        expect(load(work, 7, notRead)).toEqual([was]);
      }
    }));

  it("are not kept, nor listed, in a request that only reads", () =>
    request(async (work) => {
      let listed = false;
      keepLoaded(work, "Order", "1", 7, nothing, () => {
        listed = true;
        return { line: [] };
      });
      expect([listed, load(work, 7, notRead)]).toEqual([false, notRead]);
    }, true));

  it("stay when a savepoint with a save is rolled back", () =>
    request(async (work) => {
      load(work, 7, [{ id: "a" }]);
      await work
        .transaction(async (inner) => {
          save(inner, 8, []);
          throw new Error("refused");
        })
        .catch(() => undefined);
      expect(load(work, 7, notRead)).toEqual([{ id: "a" }]);
    }));

  it("are none of those it read while a save went on", () =>
    request(async (work) => {
      const kept = keptBelow<Below>(work, "Order", "1", 8);
      save(work, 9, [{ id: "b" }]);
      keepLoaded(work, "Order", "1", 9, kept, () => ({ line: [{ id: "a" }] }));
      expect(load(work, 9, [{ id: "b" }])).toEqual([{ id: "b" }]);
    }));
});
