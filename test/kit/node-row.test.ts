// The node kit's row marks (`kit/node/platform/row`) and the wait for an act
// whose gate queries (`kit/node/platform/gate`), which D-GATED-WRITES rests on.  What must NOT compile is
// stated with `@ts-expect-error`: `npm run test:typecheck` fails when one of
// those lines starts to compile.
import { describe, expect, it } from "vitest";
import { assertPassed, change, gatedAsync, pass, stored } from "~/platform/gate";
import type { Acted, Actor, Changed, Loaded, New, ReadOnlyRow, Removed } from "~/platform/row";
import { anonymousScope, principalScope, reactionScope } from "~/platform/store";

class Order {
  private _code = "A";
  _version = 1;
  tags: string[] = ["x"];
  extra: string[] | null = ["x"];
  get code(): string {
    return this._code;
  }
  ship(carrier: string): void {
    this._code = carrier;
  }
  pullEvents(): string[] {
    return [];
  }
}
type Row = ReadOnlyRow<Order, "ship">;
const store = {
  save: (row: Changed<Row>) => row.code,
  insert: (row: New<Row>) => row.code,
  remove: (row: Removed<Row>) => row.code,
};
const loaded = new Order() as unknown as Loaded<Row>;
const changed = new Order() as unknown as Changed<Row>;
const fresh = new Order() as unknown as New<Row>;
const removed = new Order() as unknown as Removed<Row>;

describe("a marked row", () => {
  it("goes to its own store method and to no other", () => {
    expect([store.save(changed), store.insert(fresh), store.remove(removed)]).toEqual([
      "A",
      "A",
      "A",
    ]);
    // @ts-expect-error nothing has changed a row that was only loaded
    store.save(loaded);
    // @ts-expect-error a new row is inserted
    store.save(fresh);
    // @ts-expect-error a removed row is not saved again
    store.save(removed);
    // @ts-expect-error a loaded row exists already
    store.insert(loaded);
    // @ts-expect-error
    store.insert(removed);
    // @ts-expect-error a loaded row has not passed its destroy gate
    store.remove(loaded);
    // @ts-expect-error
    store.remove(fresh);
  });

  it("may have a field named like a mark", () => {
    class Parcel {
      loaded = false;
      changed = 1;
      fresh = "f";
      removed: Date | null = null;
    }
    type ParcelRow = ReadOnlyRow<Parcel>;
    // A mark that were a plain field would make each of these `never`.
    const parcel = new Parcel() as Parcel & Loaded<ParcelRow>;
    const loadedField: boolean = parcel.loaded;
    const changedField: number = (parcel as unknown as Changed<ParcelRow>).changed;
    const freshField: string = (parcel as unknown as New<ParcelRow>).fresh;
    const removedField: Date | null = (parcel as unknown as Removed<ParcelRow>).removed;
    expect([loadedField, changedField, freshField, removedField]).toEqual([false, 1, "f", null]);
    // @ts-expect-error the fields do not stand in for the mark
    const unmarked: Loaded<ParcelRow> = new Parcel();
    expect(unmarked.loaded).toBe(false);
  });

  it("is not made by hand or by copying", () => {
    // @ts-expect-error a domain object carries no mark
    store.save(new Order());
    // @ts-expect-error a copy loses it
    store.save({ ...changed });
    // @ts-expect-error
    store.insert({ ...fresh });
    // @ts-expect-error
    store.remove({ ...removed });
    expect(loaded.code).toBe("A");
  });

  it("is read, and changed by nothing on it", () => {
    const changes = [
      // @ts-expect-error an operation
      () => loaded.ship("DHL"),
      // @ts-expect-error a store's hook
      () => loaded.pullEvents(),
      // @ts-expect-error a store's field
      () => loaded._version,
      // @ts-expect-error a list
      () => loaded.tags.push("y"),
      // @ts-expect-error a list that may be absent
      () => loaded.extra?.push("y"),
      // @ts-expect-error
      () => loaded.extra?.reverse(),
      // @ts-expect-error a field
      () => (loaded.tags = []),
    ];
    expect(changes).toHaveLength(7);
    expect(loaded.tags[0]).toBe("x");
  });
});

describe("what an act hands back", () => {
  it("is saved, and for a new row still inserted", () => {
    const act = <T extends Loaded<Row> | New<Row> | Changed<Row>>(row: T) =>
      row as unknown as Acted<T, New<Row>, Changed<Row>>;
    expect([
      store.save(act(loaded)),
      store.save(act(act(loaded))),
      store.insert(act(fresh)),
    ]).toEqual(["A", "A", "A"]);
    // @ts-expect-error
    store.save(act(fresh));
    // @ts-expect-error
    store.insert(act(loaded));
  });
});

describe("whom a gate judges", () => {
  it("is somebody", () => {
    const judge = (actor: Actor<{ id: string }>) => actor.user.id;
    expect(judge(principalScope({ id: "ana" }, null))).toBe("ana");
    expect(judge(reactionScope({ id: "" }, null, "Paid"))).toBe("");
    // @ts-expect-error nobody is signed in
    expect(() => judge(anonymousScope())).toThrow();
  });
});

describe("an act whose gate queries", () => {
  const settle = () => new Promise((done) => setTimeout(done, 0));

  it("keeps its row from being saved until it settles", async () => {
    const row = {};
    const act = gatedAsync(row, "relabelNote", async () => 7);
    expect(() => assertPassed(row, "changed", "Order")).toThrow(
      "relabelNote was not awaited before the row was saved",
    );
    expect(await act).toBe(7);
    expect(() => assertPassed(row, "changed", "Order")).not.toThrow();
  });

  it("hands a refusal to the caller that awaits, and crashes nobody that does not", async () => {
    const refuse = async () => {
      throw new Error("Forbidden");
    };
    await expect(gatedAsync({}, "a", refuse)).rejects.toThrow("Forbidden");
    const unhandled: unknown[] = [];
    const note = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", note);
    const row = {};
    void gatedAsync(row, "b", refuse);
    expect(() => assertPassed(row, "changed", "Order")).toThrow("b was not awaited");
    await settle();
    process.off("unhandledRejection", note);
    expect(unhandled).toEqual([]);
    expect(() => assertPassed(row, "changed", "Order")).toThrow("as it was loaded");
  });

  it("holds back its own row only", async () => {
    const row = {};
    await gatedAsync(row, "b", async () => undefined);
    const act = gatedAsync({}, "a", async () => undefined);
    expect(() => assertPassed(row, "changed", "Order")).not.toThrow();
    await act;
  });

  it("takes a row by what a gate made it, whatever its type says", async () => {
    const row = {};
    for (const as of ["new", "changed", "removed"] as const)
      expect(() => assertPassed(row, as, "Order"), as).toThrow("as it was loaded");
    pass(row, "new");
    await gatedAsync(row, "relabelNote", async () => undefined);
    expect(() => assertPassed(row, "new", "Order")).not.toThrow();
    expect(() => assertPassed(row, "changed", "Order")).toThrow("this one is new");
    stored(row);
    expect(() => assertPassed(row, "changed", "Order")).toThrow("as it was loaded");
    await gatedAsync(row, "relabelNote", async () => undefined);
    expect(() => assertPassed(row, "changed", "Order")).not.toThrow();
    expect(() => assertPassed(row, "removed", "Order")).toThrow("this one is changed");
  });

  it("keeps a row whose gate refused, and refuses one whose operation failed partway", async () => {
    const row = { status: "open" };
    await gatedAsync(row, "relabelNote", async () => undefined);
    const refused = gatedAsync(row, "shipNote", async () => {
      throw new Error("Forbidden");
    });
    await expect(refused).rejects.toThrow("Forbidden");
    expect(() => assertPassed(row, "changed", "Order")).not.toThrow();
    const half = gatedAsync(row, "bumpNote", async () =>
      change(row, "bumpNote", () => {
        row.status = "bumped";
        throw new Error("Precondition failed");
      }),
    );
    await expect(half).rejects.toThrow("Precondition failed");
    await gatedAsync(row, "relabelNote", async () => undefined);
    expect(() => assertPassed(row, "changed", "Order")).toThrow("bumpNote failed partway");
  });

  it("counts every act still running on a row", async () => {
    const row = {};
    let finish = () => {};
    const slow = gatedAsync(row, "slow", () => new Promise<void>((done) => (finish = done)));
    await gatedAsync(row, "quick", async () => undefined);
    expect(() => assertPassed(row, "changed", "Order")).toThrow("slow was not awaited");
    finish();
    await slow;
    expect(() => assertPassed(row, "changed", "Order")).not.toThrow();
  });
});
