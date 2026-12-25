// A caller is who the entry said for as long as its work lasts (`kit/node/platform/store`).
import { describe, expect, it } from "vitest";
import { principalScope, reactionScope } from "~/platform/store";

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

  it("keeps an instance of a class as it is", () => {
    const held = principalScope(user(), "acme").user;
    held.limit.value = 2;
    expect(held.limit.value).toBe(2);
  });
});
