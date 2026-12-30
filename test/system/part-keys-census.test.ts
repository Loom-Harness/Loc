// A part may sit in several `contains` clauses, so "the parent of this part" has one answer
// only on a frozen target, which refuses a second clause in tables.  Everything else asks
// `partKeys` (`src/ir/plan/part-keys.ts`) which columns tie a row to its clause.  A reader
// that asks for the one parent instead reads and writes the first clause's rows alone.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TARGET_FACTS } from "../../src/platform/target-facts.js";
import { expectReach } from "../_helpers/census-reach.js";

const SRC = path.resolve(import.meta.dirname, "../../src");

/** Who may ask for the first clause's owner, and why. */
const ALLOWED: Readonly<Record<string, string>> = {
  "ir/util/containment-parent.ts": "declares it",
  "generator/typescript/repository-document-builder.ts": "names the id type of a stored parentId",
  "generator/typescript/repository-embedded-builder.ts": "names the id type of a stored parentId",
  "generator/typescript/emit/mikroorm-document.ts": "names the id type of a stored parentId",
  "generator/typescript/emit/mikroorm-embedded.ts": "names the id type of a stored parentId",
};

const isFrozen = (file: string): boolean =>
  Object.entries(TARGET_FACTS).some(
    ([name, facts]) => facts.frozen && file.startsWith(`generator/${name}/`),
  );

const scanned = (fs.readdirSync(SRC, { recursive: true }) as string[])
  .map((f) => f.split(path.sep).join("/"))
  .filter((f) => f.endsWith(".ts") && !isFrozen(f));
const askers = scanned
  .filter((f) => /\bdirectParent(Of|Name)\(/.test(fs.readFileSync(path.join(SRC, f), "utf8")))
  .sort();

describe("part keys census", () => {
  it("only the listed files ask for a part's one parent", () => {
    expectReach("source files", scanned.length, 1000);
    expect(askers).toEqual(Object.keys(ALLOWED).sort());
  });
});
