// Which cross-context references carry a foreign key is decided once, in
// `crossContextForeignKeys` (`src/ir/plan/cross-context-fk.ts`).  The schema
// derivation reads it and stamps `refSchema`; the renderers and the chain order
// read `refSchema` off the shape.  A module that sets `refSchema` itself, or
// that rebuilds the decision from `foreignReferences`' `reach`, decides it a
// second time and drifts from the probe and the constraint.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const repo = path.resolve(__dirname, "../..");
const SCHEMA_HOME = "src/system/migrations-builder.ts";
/** Says which keys of a foreign key tell two migrations apart; builds none. */
const IDENTITY = "src/ir/util/migration-identity.ts";

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tsFiles(p);
    return e.name.endsWith(".ts") ? [p] : [];
  });
}
const rel = (p: string) => path.relative(repo, p).split(path.sep).join("/");
const code = (f: string) =>
  fs
    .readFileSync(path.join(repo, f), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

const files = tsFiles(path.join(repo, "src")).map(rel);

describe("cross-context foreign-key census", () => {
  it("only the schema derivation stamps a foreign key's refSchema", () => {
    expectReach("source files", files.length, 800);
    const offenders = files.filter(
      (f) =>
        f !== SCHEMA_HOME &&
        f !== IDENTITY &&
        /\brefSchema\s*[:,}]/.test(code(f)) &&
        !/types\/migrations-ir/.test(f),
    );
    // The readers (renderer, chain order, differ) read `fk.refSchema`; none builds one.
    expect(offenders.filter((f) => /\brefSchema\s*:/.test(code(f)))).toEqual([]);
  });

  it("the schema derivation asks the plan, not foreignReferences", () => {
    const src = code(SCHEMA_HOME);
    expect(src).toMatch(/\bcrossContextForeignKeys\(/);
    expect(src).not.toMatch(/\bforeignReferences\b/);
    expect(src).not.toMatch(/reach\s*===/);
  });
});
