// The sweep's own rules: which text it takes for a model root.  The tree itself
// is held by the models: one without the line does not validate.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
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

// The sweep moves the line of every `.ddd` and leaves test code alone, so a
// number written into a test's model would stay behind when the major moves.
describe("the models inside tests", () => {
  /** Tests about the line itself. */
  const ABOUT_THE_LINE = new Set([
    "test/language/validators/language-version.test.ts",
    "test/system/diagnostic-firing-census.test.ts",
    "test/system/sweep-version-line.test.ts",
  ]);

  it("state no number: `test/_helpers/versioned.ts` writes the line", () => {
    const files = execFileSync("git", ["ls-files", "-z", "test/*.ts", "test/*.mjs", "test/*.txt"], {
      encoding: "utf8",
    }).split("\0");
    const numbered = files.filter(
      (f) =>
        f &&
        !ABOUT_THE_LINE.has(f) &&
        !f.startsWith("test/language-corpus/") &&
        fs.existsSync(f) &&
        /(?:^|[`"'])version \d+(?=\s*(?:;|\\n|\n))/m.test(fs.readFileSync(f, "utf8")),
    );
    expect(numbered).toEqual([]);
  });
});
