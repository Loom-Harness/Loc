// The toolchain version `/info`, the CLI's `--version` and the toolkit reports
// carry is this package's version.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TOOLCHAIN_VERSION } from "../../src/util/toolchain-version.js";

describe("toolchain version", () => {
  it("is the package's version", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8")) as {
      version: string;
    };
    expect(TOOLCHAIN_VERSION).toBe(pkg.version);
  });
});
