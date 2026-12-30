// Whom a refusal is answered to (`kit/node/platform/refused-params`): the caller of the
// act, named by the function that ran it.
import { describe, expect, it } from "vitest";
import { guardedParams, refusedTo } from "~/platform/refused-params";

interface Person {
  readonly role: string;
}
class Refusal extends Error {
  readonly params: Record<string, unknown> | undefined = undefined;
}

const refuse = (): never => {
  throw guardedParams(new Refusal(), (viewer: Person | null) => ({
    ...(viewer !== null && viewer.role === "hr" ? { cost: 412 } : {}),
    to: 1,
  }));
};
const paramsOf = (act: () => unknown): unknown => {
  try {
    act();
  } catch (err) {
    return (err as Refusal).params;
  }
  throw new Error("nothing was refused");
};

describe("the params of a refused rule", () => {
  it("show the value a mask hides to a viewer who may read it, and to nobody else", () => {
    expect(paramsOf(() => refusedTo({ role: "hr" }, refuse))).toEqual({ cost: 412, to: 1 });
    expect(paramsOf(() => refusedTo({ role: "clerk" }, refuse))).toEqual({ to: 1 });
    expect(paramsOf(() => refusedTo(null, refuse))).toEqual({ to: 1 });
  });

  it("leave it out where nobody says who is asking", () => {
    expect(paramsOf(refuse)).toEqual({ to: 1 });
  });

  it("are left alone on any other error, and a result is handed back", () => {
    expect(() =>
      refusedTo(null, () => {
        throw "plain";
      }),
    ).toThrow("plain");
    expect(refusedTo(null, () => 3)).toBe(3);
  });
});
