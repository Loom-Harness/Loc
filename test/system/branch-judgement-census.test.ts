import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

// A validator that reads `typeOf(value)` into a local and judges that local
// sees only one branch of a `match` / `?:` / `??`.  `misfit` / `notBool`
// (validators/branch-values.ts) is the one way to compare a value with an
// expected type.

const DIR = join(__dirname, "../../src/language/validators");

describe("expected-type gates judge every branch", () => {
  it("no validator compares a `typeOf` result with an expected type itself", () => {
    const hits: string[] = [];
    let judged = 0;
    for (const file of readdirSync(DIR).filter((f) => f.endsWith(".ts"))) {
      const src = readFileSync(join(DIR, file), "utf8");
      const lines = src.split("\n");
      for (const [i, line] of lines.entries()) {
        const m = line.match(/^(\s*)const (\w+) = typeOf\(/);
        if (!m) continue;
        judged++;
        const [, indent, name] = m as unknown as [string, string, string];
        // The rest of the block the local lives in.
        for (const next of lines.slice(i + 1)) {
          if (next.trim() !== "" && !next.startsWith(indent)) break;
          if (new RegExp(`isAssignable\\(${name}\\b|\\b${name}\\.name !== "bool"`).test(next)) {
            hits.push(`${file}:${i + 1}`);
            break;
          }
        }
      }
    }
    expectReach("`const x = typeOf(…)` locals", judged, 8);
    expect(hits).toEqual([]);
  });
});
