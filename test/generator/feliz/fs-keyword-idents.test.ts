// A model name that lowercases to an F# KEYWORD (`Member`, `Event`, `Type`, …) is
// an ordinary domain noun, and a bare one in binding position does not parse.
// F# escapes any identifier with ``double backticks``, so Feliz escapes rather
// than refuses.
import { describe, expect, it } from "vitest";
import { fsIdent, isFsKeyword } from "../../../src/generator/feliz/fs-ident.js";

describe("Feliz — a model name that lowercases to an F# keyword", () => {
  it("knows the keywords that a plausible aggregate name collides with", () => {
    // Reserved words that are also ordinary domain nouns — the ones this is
    // actually protecting against.
    for (const k of ["member", "event", "type", "component", "process", "method", "object"]) {
      expect(isFsKeyword(k), `${k} is an F# keyword`).toBe(true);
      expect(fsIdent(k)).toBe(`\`\`${k}\`\``);
    }
    expect(isFsKeyword("widget")).toBe(false);
    expect(fsIdent("widget")).toBe("widget");
  });
});
