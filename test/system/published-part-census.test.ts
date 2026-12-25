// Published-part census: no module decides what a context publishes.
//
// A context's published part — every aggregate's id and the declarations
// marked `published` — is answered by the plan fact `isPublishedDecl`
// (`src/ir/plan/published-part.ts`).  The layout a backend generates, the
// import census over generated code and every boundary check read that one
// answer.  So the IR flag it reads, `declaredPublished`, is read nowhere else:
// a second reader could answer differently from the model the author wrote.
// Outside `src/ir/`, `tsc` refuses the read (`src/ir/types/lowered.ts`); this
// scans `src/ir/`.  The files listed here declare, stamp or classify the flag;
// none decides with it.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");
const FLAG = /\bdeclaredPublished\b/;

/** `file` → why it may name the flag. */
const ALLOWED: Readonly<Record<string, string>> = {
  "src/ir/plan/published-part.ts": "the fact itself",
  "src/ir/types/lowered.ts": "declares the field",
  "src/ir/lower/lower.ts": "stamps the source keyword onto the IR",
  "src/ir/contract/frontend-contract.ts": "classifies the field off the Frontend Contract",
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "generated") out.push(...sourceFiles(rel));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

describe("published-part census", () => {
  const files = sourceFiles("src/ir");
  const naming = files.filter((f) => FLAG.test(fs.readFileSync(path.join(ROOT, f), "utf8")));

  it("reaches the source tree", () => {
    expectReach("source files", files.length, 450);
  });

  it("reads `declaredPublished` only through the plan fact", () => {
    expect(naming.filter((f) => !(f in ALLOWED))).toEqual([]);
  });

  it("keeps no stale allowance", () => {
    expect(Object.keys(ALLOWED).filter((f) => !naming.includes(f))).toEqual([]);
  });
});
