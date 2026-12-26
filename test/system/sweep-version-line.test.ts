// The sweep's own rules: which text it takes for a model root.  The tree itself
// is held by the models: one without the line does not validate.

import { describe, expect, it } from "vitest";
import { sweepMarkdown } from "../../scripts/sweep-version-line.mjs";
import { LANGUAGE_VERSION } from "../../src/util/toolchain-version.js";

const V = `version ${LANGUAGE_VERSION}`;
const fence = (body: string, indent = "") =>
  `Text.\n\n${indent}\`\`\`ddd\n${body}${indent}\`\`\`\n`;

describe("the version-line sweep over Markdown", () => {
  it("writes the line into a whole program, once", () => {
    const swept = sweepMarkdown(fence("system S { }\n"));
    expect(swept).toBe(fence(`${V}\n\nsystem S { }\n`));
    expect(sweepMarkdown(swept)).toBe(swept);
  });

  it("moves a line that names another version", () => {
    expect(sweepMarkdown(fence("version 977\n\nsystem S { }\n"))).toBe(
      fence(`${V}\n\nsystem S { }\n`),
    );
  });

  it("keeps the indentation of a fence inside a list", () => {
    expect(sweepMarkdown(fence("  system S {\n  }\n", "  "))).toBe(
      fence(`  ${V}\n\n  system S {\n  }\n`, "  "),
    );
  });

  it.each([
    ["a fragment", "context C { }\n"],
    ["a sketch", "system S { … }\n"],
    ["a program that does not parse", "system S {\n"],
  ])("leaves %s alone", (_what, body) => {
    expect(sweepMarkdown(fence(body))).toBe(fence(body));
  });
});
