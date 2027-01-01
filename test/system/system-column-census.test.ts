import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// The version of a stored row is Loom's own counter, `row_version`
// (`src/generator/typescript/saved-version.ts`).  PostgreSQL's system column for the
// transaction that wrote a row (`xmin`) changes at the same times, and a second check
// built on it is a second mechanism for one rule.
describe("the version of a row is `row_version`", () => {
  it("no compiler or runtime source reads `xmin`", () => {
    const read = (): string => {
      try {
        return execFileSync("git", ["grep", "-n", "-i", "-w", "xmin", "--", "src", "kit"], {
          cwd: REPO,
          encoding: "utf8",
        });
      } catch (error) {
        // `git grep` exits 1 where nothing matches; anything else is a failure to look.
        if ((error as { status?: number }).status === 1) return "";
        throw error;
      }
    };
    expect(read()).toBe("");
  });
});
