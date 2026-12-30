// Gate for D-ONE-SCHEMA (docs/decisions).
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

// ---------------------------------------------------------------------------
// Optional value-object absence census (D-ONE-SCHEMA).
//
// THE INVARIANT.  An optional value object stored as leaf columns reads back
// as absent when the leaves it requires are NULL — one rule, decided once by
// `absenceProbe` (`src/ir/plan/value-object-columns.ts`), and made exact by the
// shared null-consistency CHECK.  A reader that picks its own probe leaves (the
// first leaf, the first required leaf, every leaf) answers differently on a
// row the next reader takes the other way, the defect the CHECK and the
// multi-backend matrix exist to rule out.
//
// THE DETECTOR.  In every emitter file that walks value-object leaves
// (mentions `voLeaves`, a `VoLeaf` type or a `…LeafPaths` helper), a
// `filter`/`find` that picks leaves by `!x.nullable` / `!x.optional` is a
// re-derivation of the probe.  No waivers: such a file asks `absenceProbe`.
//
// THE READERS.  Each file that renders an optional value object's absence
// takes its probe from `absenceProbe`; a listed reader that stops importing it
// fails, so the list stays the live set.
//
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOTS = ["src/generator", "src/platform"];
const PLAN = "src/ir/plan/value-object-columns.ts";

/** The emitters that render an optional value object's absence. */
const READERS = [
  "src/generator/typescript/repository-find-hydrate.ts",
  "src/generator/typescript/instance-wire.ts",
  "src/generator/typescript/emit/mikroorm-entities.ts",
];

const WALKS_LEAVES = /\bvoLeaves\b|\bVoLeaf\b|\b(?:stored|element)Columns\b|\w+LeafPaths\b/;
const PICKS_BY_OPTIONALITY =
  /\b(?:filter|find)\(\s*\(?(\w+)\)?\s*=>\s*!\s*\1\.(?:nullable|optional)\b/g;

/** `file:line` of every leaf pick by optionality in a leaf-walking file. */
function reDerivations(rel: string, text: string): string[] {
  if (!WALKS_LEAVES.test(text)) return [];
  const out: string[] = [];
  for (const m of text.matchAll(PICKS_BY_OPTIONALITY)) {
    out.push(`${rel}:${text.slice(0, m.index).split("\n").length}`);
  }
  return out;
}

describe("optional value-object absence census", () => {
  it("the detector sees a probe picked from the leaves", () => {
    const seeded = "interface VoLeaf {}\nconst p = leaves.find((l) => !l.optional);\n";
    expect(reDerivations("seeded.ts", seeded)).toEqual(["seeded.ts:2"]);
    expect(reDerivations("seeded.ts", "const p = fields.find((f) => !f.optional);\n")).toEqual([]);
  });

  it("no emitter picks probe leaves by optionality — it asks absenceProbe", () => {
    const all = ROOTS.flatMap(liveSourceFiles);
    expectReach("emitter sources", all.length, 380);
    expectReach(
      "leaf-walking emitter sources",
      all.filter((rel) => WALKS_LEAVES.test(readFileSync(path.join(repoRoot, rel), "utf8"))).length,
      2,
    );
    const found = all.flatMap((rel) =>
      reDerivations(rel, readFileSync(path.join(repoRoot, rel), "utf8")),
    );
    expect(found).toEqual([]);
  });

  it("every listed reader takes its probe from absenceProbe", () => {
    const stale = READERS.filter((rel) => {
      const text = readFileSync(path.join(repoRoot, rel), "utf8");
      return !/\babsenceProbe\b[^;]*from "[./]*ir\/plan\/value-object-columns\.js"/.test(text);
    });
    expect(stale).toEqual([]);
    expect(readFileSync(path.join(repoRoot, PLAN), "utf8")).toContain(
      "export function absenceProbe(",
    );
  });
});
