// No node emitter spells `new <X>Repository(…)` itself: each goes through
// `openRepository` (`src/generator/typescript/open-repository.ts`), so what a
// repository is opened with is decided once.
//
// Scaffolding: once a repository is opened with `work`, its constructor's type says so
// and this file goes (#7878, step 10).

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../src/generator/_imports/symbol.js";
import { openRepository } from "../../src/generator/typescript/open-repository.js";
import { expectReach } from "../_helpers/census-reach.js";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");
const HOME = "generator/typescript/open-repository.ts";

/** `new ${…}Repository(` or `new ${repo…}(`, in the text of a template literal. */
const BY_HAND = /new \$\{(?:[^{}]|\{[^{}]*\})*\}(?:Repository)?\(/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : e.name.endsWith(".ts") ? [p] : [];
  });
}

/** The places in `text` that open a repository by hand; comment lines aside. */
function byHand(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line))
    .flatMap((line) => line.match(BY_HAND) ?? [])
    .filter((hit) => /repo/i.test(hit));
}

describe("opening a repository", () => {
  const files = ["platform/hono", "generator/typescript"].flatMap((d) =>
    sources(path.join(src, d)),
  );

  it("is spelled by `openRepository` alone", () => {
    expectReach("node emitter files", files.length, 116);
    const rel = (f: string) => path.relative(src, f);
    const found = files
      .filter((f) => rel(f) !== HOME)
      .flatMap((f) => byHand(readFileSync(f, "utf8")).map((hit) => `${rel(f)}: ${hit}`));
    expect(found).toEqual([]);
  });

  it("is read by the emitters, and the scan sees one spelled by hand", () => {
    const readers = files.filter((f) => readFileSync(f, "utf8").includes("openRepository("));
    expect(readers.length).toBeGreaterThan(10);
    expect(byHand("out.push(`const o = new ${r.aggName}Repository(tx, events);`);")).toHaveLength(
      1,
    );
    expect(byHand("`new ${repositoryClass(agg.name)}(db, events)`")).toHaveLength(1);
  });

  it("opens on the bridge", () => {
    expect(spellMarkers(openRepository("OrderRepository", "tx", "events"))).toBe(
      "new OrderRepository(ambientWork(tx, events))",
    );
  });
});
