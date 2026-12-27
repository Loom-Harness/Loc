// What a route declares (`kit/node/platform/route-isolation.ts`), read back as
// the request-key middleware does, off the handlers hono registered.

import { describe, expect, it } from "vitest";
import {
  atIsolation,
  countsFirst,
  declaredIsolation,
  declaresCount,
} from "~/platform/route-isolation";

describe("what a route declares", () => {
  it("reads the level a route declares off its registered handlers", async () => {
    const route = atIsolation("serializable");
    expect(declaredIsolation([() => undefined, route])).toBe("serializable");
    expect(declaredIsolation([() => undefined])).toBeUndefined();
    let ran = false;
    await route(undefined, async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it("reads whether a route counts its caller first", async () => {
    expect(declaresCount([() => undefined, countsFirst])).toBe(true);
    expect(declaresCount([atIsolation("serializable")])).toBe(false);
  });
});
