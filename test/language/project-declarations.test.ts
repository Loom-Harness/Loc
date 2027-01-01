// `declarationsIn` finds a declaration without walking the bodies.  It is asked for these
// kinds in place of a whole-tree walk, so it must find each of them wherever the grammar
// lets it stand, in the order a walk finds them.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AstUtils, EmptyFileSystem } from "langium";
import { describe, expect, it } from "vitest";
import { declarationsIn } from "../../src/language/composed-roots.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";

/** The kinds its callers look for. */
const KINDS = [
  "Aggregate",
  "Api",
  "BoundedContext",
  "Capability",
  "Channel",
  "Component",
  "Criterion",
  "Deployable",
  "DomainService",
  "EntityPart",
  "EnumDecl",
  "EventDecl",
  "FunctionDecl",
  "PayloadDecl",
  "PolicyDecl",
  "PortDecl",
  "Projection",
  "Retrieval",
  "RolesBlock",
  "Subdomain",
  "System",
  "Ui",
  "UiFunction",
  "UserBlock",
  "ValueObject",
  "Workflow",
];

const DIRS = ["web/src/examples", "test/language-corpus/surface", "test/fixtures/corpus"];
const sources = DIRS.flatMap((dir) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ddd"))
    .map((f) => readFileSync(join(dir, f), "utf8")),
);

describe("declarationsIn", () => {
  it("finds every declaration a walk of the whole tree finds, in its order", () => {
    const { Ddd } = createDddServices(EmptyFileSystem);
    const found = new Set<string>();
    for (const source of sources) {
      const root = Ddd.parser.LangiumParser.parse<Model>(source).value;
      const walked = AstUtils.streamAllContents(root).toArray();
      const declared = declarationsIn(root);
      for (const kind of KINDS) {
        const want = walked.filter((n) => n.$type === kind);
        if (want.length > 0) found.add(kind);
        const got = declared.filter((n) => n.$type === kind);
        expect(got.length === want.length && got.every((n, i) => n === want[i]), kind).toBe(true);
      }
    }
    // A kind no model declares would pass without being looked for.
    expect([...found].sort()).toEqual(KINDS);
  }, 120_000);
});
