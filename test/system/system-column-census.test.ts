// D-REQUEST-TX: `is optimisticallyConcurrent` is the one mechanism against lost changes, and
// the counter it gives a row, `row_version`, is the one version of a row.  PostgreSQL's system
// column for the transaction that wrote a row (`xmin`) changes at the same times, so a check
// built on it is a second mechanism, on aggregates that asked for none.

import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("the version of a row is `row_version`", () => {
  it("no compiler or runtime source reads `xmin`", () => {
    const linesWith = (word: string): string[] => {
      try {
        return execFileSync("git", ["grep", "-n", "-i", "-w", word, "--", "src", "kit"], {
          cwd: REPO,
          encoding: "utf8",
        })
          .trim()
          .split("\n");
      } catch (error) {
        // `git grep` exits 1 where nothing matches; anything else is a failure to look.
        if ((error as { status?: number }).status === 1) return [];
        throw error;
      }
    };
    expectReach("lines that name the counter", linesWith("row_version").length, 10);
    expect(linesWith("xmin")).toEqual([]);
  });
});
