// A caller is who the entry said for as long as its work lasts (`kit/node/platform/store`).
import { describe, expect, it } from "vitest";
import {
  anonymousScope,
  type Db,
  principalScope,
  reactionScope,
  systemScope,
  tenantScope,
} from "~/platform/store";
import { type Delivery, unboundedWork, type Work, withWork } from "~/platform/work";

class Amount {
  value = 1;
}
const user = () => ({
  id: "ann",
  role: "clerk",
  lists: ["read"],
  cause: { id: "bob" },
  limit: new Amount(),
});

describe("the user of a caller", () => {
  it.each([
    ["a principal", () => principalScope(user(), "acme").user],
    ["a reaction", () => reactionScope(user(), "acme", "a test").user],
  ])("cannot be changed, nor what it holds: %s", (_, make) => {
    const held = make();
    expect(() => {
      held.role = "admin";
    }).toThrow(TypeError);
    expect(() => held.lists.push("write")).toThrow(TypeError);
    expect(() => {
      held.cause.id = "ann";
    }).toThrow(TypeError);
    expect(held).toEqual(user());
  });

  it("is frozen to the bottom also when its outside was already", () => {
    const { user: held } = principalScope(Object.freeze({ lists: ["read"] }), "acme");
    expect(() => held.lists.push("write")).toThrow(TypeError);
  });

  it.each([
    ["a principal", (u: object) => principalScope(u, "acme").user],
    ["a reaction", (u: object) => reactionScope(u, "acme", "a test").user],
  ])("holds dates that are read only: %s", (_, scope) => {
    const at = "2027-03-01T10:30:00.000Z";
    const held = scope(
      Object.freeze({ until: new Date(at), days: [new Date(at)], cause: { until: new Date(at) } }),
    ) as { until: Date; days: Date[]; cause: { until: Date } };
    const setters = Object.getOwnPropertyNames(Date.prototype).filter((n) => /^set/.test(n));
    expect(setters).toContain("setTime");
    for (const date of [held.until, held.days[0]!, held.cause.until]) {
      for (const name of setters) {
        const set = (date as unknown as Record<string, (v: number) => void>)[name]!;
        expect(() => set.call(date, 1), name).toThrow(TypeError);
      }
      expect(date).toEqual(new Date(at));
      expect(JSON.stringify(date)).toBe(JSON.stringify(at));
      const copy = new Date(date);
      copy.setFullYear(2030);
      expect(copy.getFullYear()).toBe(2030);
      expect(date.toISOString()).toBe(at);
    }
  });

  it("keeps an instance of a class as it is", () => {
    const held = principalScope(user(), "acme").user;
    held.limit.value = 2;
    expect(held.limit.value).toBe(2);
  });
});

describe("the caller", () => {
  it.each([
    ["a principal", principalScope(user(), "acme")],
    ["a reaction", reactionScope(user(), "acme", "a test")],
    ["nobody", anonymousScope()],
    ["one tenant", tenantScope("acme", "a test")],
    ["the system", systemScope("a test")],
  ])("cannot be changed: %s", (_, caller) => {
    const cast = caller as unknown as Record<string, unknown>;
    for (const member of ["tenant", "user", "kind"])
      expect(() => {
        cast[member] = "globex";
      }, member).toThrow(TypeError);
  });

  // Code that was handed a `work` may cast it.
  const replace = (work: Work<unknown>) => {
    const cast = work as unknown as { caller: unknown };
    expect(() => {
      cast.caller = principalScope({ id: "eve" }, "globex");
    }).toThrow(TypeError);
    expect(() => Object.defineProperty(cast, "caller", { value: null })).toThrow(TypeError);
  };
  const db = {} as Db;
  const quiet = {} as Delivery;

  it("cannot be replaced on a work, nor on one opened from it", async () => {
    const ann = principalScope(user(), "acme");
    await withWork(db, ann, quiet, async (work) => {
      replace(work);
      replace(work.as(ann));
      expect(work.caller).toBe(ann);
    });
    const bridge = unboundedWork(db, () => ann, quiet);
    replace(bridge);
    expect(bridge.caller).toBe(ann);
  });
});
