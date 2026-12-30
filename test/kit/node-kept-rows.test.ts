// The rows a load keeps for the save (`kit/node/platform/kept-rows`, D-REQUEST-TX).
// What they are worth against a second writer runs on a real Postgres:
// `test/behavioral/kept-rows.mjs`.

import { describe, expect, it } from "vitest";
import { keepLoaded, keepSaved, keptBelow, updateKept } from "~/platform/kept-rows";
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

/** A save of order 1, whose stored root has the version `xmin`: the rows it compares with,
 *  and the version each of its updates asked for. */
async function save(work: Work<unknown>, xmin: string) {
  const asked: (string | undefined)[] = [];
  const { updated, rows } = await updateKept<{ line: object[] }>(work, "Order", "1", async (on) => {
    asked.push(on);
    return on === undefined || on === xmin ? 1 : 0;
  });
  return { asked, updated, rows };
}
type Below = { line: object[] };
const below = (work: Work<unknown>, xmin: string) => keptBelow<Below>(work, "Order", "1", xmin);
/** A load that reads `line` where nothing is kept; answers its lines. */
const load = (work: Work<unknown>, xmin: string, line: object[]): object[] => {
  const kept = below(work, xmin);
  keepLoaded(work, "Order", "1", xmin, kept, () => ({ line }));
  return kept.rows?.line ?? line;
};
const nothing = { entry: undefined, rows: undefined };

describe("the rows a load kept", () => {
  it("are what a save compares with, while the root is the one it read", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a" }]);
      expect(await save(work, "7")).toEqual({
        asked: ["7"],
        updated: 1,
        rows: { line: [{ id: "a" }] },
      });
    }));

  it("are left once somebody else has saved the root", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a" }]);
      expect(await save(work, "8")).toEqual({
        asked: ["7", undefined],
        updated: 1,
        rows: undefined,
      });
    }));

  it("are of one aggregate and one row", () =>
    request(async (work) => {
      keepLoaded(work, "Order", "2", "7", nothing, () => ({ line: [] }));
      keepLoaded(work, "Shop.Order", "1", "7", nothing, () => ({ line: [] }));
      expect(await save(work, "7")).toEqual({ asked: [undefined], updated: 1, rows: undefined });
    }));

  it("do not follow what a body changes in place", () =>
    request(async (work) => {
      const line = { id: "a", at: new Date(5), words: ["x"], raw: { deep: [{ n: 1 }] } };
      load(work, "7", [line]);
      line.at.setTime(6);
      line.words.push("y");
      line.raw.deep[0]!.n = 2;
      const { rows } = await save(work, "7");
      expect(rows?.line).toEqual([
        { id: "a", at: new Date(5), words: ["x"], raw: { deep: [{ n: 1 }] } },
      ]);
    }));

  it("are not kept, nor listed, in a request that only reads", () =>
    request(async (work) => {
      let listed = false;
      keepLoaded(work, "Order", "1", "7", nothing, () => {
        listed = true;
        return { line: [] };
      });
      expect([listed, (await save(work, "7")).rows]).toEqual([false, undefined]);
    }, true));
});

describe("the rows a save kept", () => {
  it("need no version", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a" }]);
      keepSaved(work, "Order", "1", { line: [{ id: "b" }] });
      expect(await save(work, "9")).toEqual({
        asked: [undefined],
        updated: 1,
        rows: { line: [{ id: "b" }] },
      });
    }));

  it("go with a savepoint that is rolled back, and leave what the load kept", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a" }]);
      await work
        .transaction(async (inner) => {
          keepSaved(inner, "Order", "1", { line: [] });
          throw new Error("refused");
        })
        .catch(() => undefined);
      expect((await save(work, "7")).rows).toEqual({ line: [{ id: "a" }] });
    }));

  it("do not answer for a root that is gone", () =>
    request(async (work) => {
      keepSaved(work, "Order", "1", { line: [] });
      const gone = await updateKept(work, "Order", "1", async () => 0);
      expect(gone).toEqual({ updated: 0, rows: undefined });
    }));
});

describe("a second load", () => {
  it("takes the rows from memory, while the root is the one it read", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a" }]);
      expect(load(work, "7", [{ id: "not read" }])).toEqual([{ id: "a" }]);
      // Somebody else has saved the root since.
      expect(load(work, "8", [{ id: "b" }])).toEqual([{ id: "b" }]);
      expect(load(work, "8", [{ id: "not read" }])).toEqual([{ id: "b" }]);
    }));

  it("takes them after a save that left them as they were", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a", raw: { at: "x" } }]);
      keepSaved(work, "Order", "1", { line: [{ id: "a", raw: { at: "x" } }] });
      expect(load(work, "9", [{ id: "not read" }])).toEqual([{ id: "a", raw: { at: "x" } }]);
    }));

  it("reads them again after a save that changed one, and keeps what it read", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a", n: "1.50" }]);
      keepSaved(work, "Order", "1", { line: [{ id: "a", n: "2" }] });
      expect(load(work, "9", [{ id: "a", n: "2.00" }])).toEqual([{ id: "a", n: "2.00" }]);
      expect(load(work, "9", [])).toEqual([{ id: "a", n: "2.00" }]);
    }));

  it("gets a copy of its own", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a", raw: { n: 1 } }]);
      const [first] = load(work, "7", []) as { raw: { n: number } }[];
      first!.raw.n = 2;
      expect(load(work, "7", [])).toEqual([{ id: "a", raw: { n: 1 } }]);
    }));

  it("keeps nothing it read while a save went on", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a" }]);
      const kept = below(work, "8");
      keepSaved(work, "Order", "1", { line: [{ id: "b" }] });
      keepLoaded(work, "Order", "1", "9", kept, () => ({ line: [{ id: "a" }] }));
      expect((await save(work, "9")).rows).toEqual({ line: [{ id: "b" }] });
    }));

  it("reads what a failed update of the root left unproven", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a" }]);
      await updateKept(work, "Order", "1", async () => 0);
      expect(load(work, "7", [{ id: "read" }])).toEqual([{ id: "read" }]);
    }));
});
