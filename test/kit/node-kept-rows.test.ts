// The rows a load keeps for the save (`kit/node/platform/kept-rows`, D-REQUEST-TX).
// What they are worth against a second writer runs on a real Postgres:
// `test/behavioral/kept-rows.mjs`.

import { describe, expect, it } from "vitest";
import { keepLoaded, keepSaved, updateKept } from "~/platform/kept-rows";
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
const load = (work: Work<unknown>, xmin: string, line: object[]) =>
  keepLoaded(work, "Order", "1", xmin, () => ({ line }));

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
      keepLoaded(work, "Order", "2", "7", () => ({ line: [] }));
      keepLoaded(work, "Shop.Order", "1", "7", () => ({ line: [] }));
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
      keepLoaded(work, "Order", "1", "7", () => {
        listed = true;
        return { line: [] };
      });
      expect([listed, (await save(work, "7")).rows]).toEqual([false, undefined]);
    }, true));
});

describe("the rows a save kept", () => {
  it("need no version, and a load does not replace them", () =>
    request(async (work) => {
      load(work, "7", [{ id: "a" }]);
      keepSaved(work, "Order", "1", { line: [{ id: "b" }] });
      load(work, "9", [{ id: "stale" }]);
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
