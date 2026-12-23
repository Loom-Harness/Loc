// A drop the emitter has no place for is refused by the canvas, not lost on Apply.

import { describe, expect, it } from "vitest";
import { canReceive } from "../../../web/src/builder/page/model.js";

describe("page builder drop rules", () => {
  it("gives the page root one body", () => {
    expect(canReceive("Root", [], "Stack")).toBe(true);
    expect(canReceive("Root", ["Stack"], "Button")).toBe(false);
  });

  it("gives a lambda and a match value one child each", () => {
    for (const parent of ["Lambda", "MatchArm", "MatchElse"]) {
      expect(canReceive(parent, [], "Text"), parent).toBe(true);
      expect(canReceive(parent, ["Text"], "Button"), parent).toBe(false);
    }
  });

  it("takes only arms, and one else, into a match", () => {
    expect(canReceive("Match", ["MatchArm"], "MatchArm")).toBe(true);
    expect(canReceive("Match", ["MatchArm"], "MatchElse")).toBe(true);
    expect(canReceive("Match", ["MatchArm", "MatchElse"], "MatchElse")).toBe(false);
    expect(canReceive("Match", [], "Button")).toBe(false);
  });

  it("leaves an ordinary container open", () => {
    expect(canReceive("Stack", ["Text", "Text"], "Button")).toBe(true);
  });
});
