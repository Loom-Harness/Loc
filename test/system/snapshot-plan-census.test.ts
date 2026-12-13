// A snapshot's members and its reduced-member encoding are decided once, in
// `src/ir/plan/snapshot.ts`.  A target renders them; it never re-derives which
// rows a snapshot holds or spells the reduced-member keys itself, so two
// targets cannot answer differently.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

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
  it("scans the generator and platform sources", () => {
    expectReach("source files", targetFiles.length, 500);
  });

  it("reads the call's `stdlibSnapshot` flag in the node expression renderer only", () => {
    const readers = targetFiles
      .filter((f) => fs.readFileSync(f, "utf8").includes("stdlibSnapshot"))
      .map(rel);
    expect(readers).toEqual(["generator/typescript/render-expr.ts"]);
  });

  it("decides how a sensitive member enters a snapshot in the plan only", () => {
    const deciders = targetFiles
      .filter(
        (f) =>
          /sensitiv/i.test(fs.readFileSync(f, "utf8")) &&
          /toSnapshot/.test(fs.readFileSync(f, "utf8")),
      )
      .map(rel);
    expect(deciders).toEqual([]);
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
