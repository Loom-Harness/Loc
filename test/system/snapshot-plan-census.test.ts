// A snapshot's members and its reduced-member encoding are decided once, in
// `src/ir/plan/snapshot.ts`.  A target renders them; it never re-derives which
// rows a snapshot holds or spells the reduced-member keys itself, so two
// targets cannot answer differently.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../../src");

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : p.endsWith(".ts") ? [p] : [];
  });
}

const rel = (p: string) => path.relative(SRC, p).split(path.sep).join("/");
const targetFiles = [
  ...sources(path.join(SRC, "generator")),
  ...sources(path.join(SRC, "platform")),
];

describe("the snapshot plan census", () => {
  it("reads the call's `stdlibSnapshot` flag in the node expression renderer only", () => {
    const readers = targetFiles
      .filter((f) => fs.readFileSync(f, "utf8").includes("stdlibSnapshot"))
      .map(rel);
    expect(readers).toEqual(["generator/typescript/render-expr.ts"]);
  });

  it("spells the reduced-member keys nowhere in a target", () => {
    const spellers = targetFiles
      .filter((f) => /["'`]\$(changed|set)["'`]/.test(fs.readFileSync(f, "utf8")))
      .map(rel);
    expect(spellers).toEqual([]);
  });

  it("derives a snapshot's members through the plan, not from the response rows", () => {
    const derivers = targetFiles
      .filter((f) => {
        const text = fs.readFileSync(f, "utf8");
        return text.includes("toSnapshot") && text.includes("historyDiffFields");
      })
      .map(rel);
    expect(derivers).toEqual([]);
  });
});
