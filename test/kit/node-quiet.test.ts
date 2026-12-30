// The node kit's quiet log (`kit/node/platform/obs/quiet`): while an event with a
// protected field is handled no line holds the text of a failure.

import { describe, expect, it } from "vitest";
import { loggedText, quietLine, quietly } from "~/platform/obs/quiet";

const line = { event: "port_call_failed", port: "Pay", error: "no DE44", message: "DE44" };

describe("a log line", () => {
  it("is itself outside", () => {
    expect(quietLine(line)).toEqual(line);
    expect(loggedText(new Error("no DE44"))).toBe("no DE44");
  });

  it("holds no text of a failure inside, however deep, and none of its failure after", async () => {
    const failure = new Error("no DE44");
    const inside = await quietly(async () => {
      await Promise.resolve();
      return [quietLine(line), loggedText("DE44")];
    });
    expect(inside[0]).toMatchObject({ event: "port_call_failed", port: "Pay" });
    expect(JSON.stringify(inside)).not.toContain("DE44");
    await expect(quietly(() => Promise.reject(failure))).rejects.toBe(failure);
    expect(loggedText(failure)).not.toContain("DE44");
  });
});
