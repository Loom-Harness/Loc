// No generated TypeScript reaches a reader with a reserved local in it.
//
// Emitters write the locals they invent as `__name`, and `spellLocals`
// (`src/generator/_symbols/ts-locals.ts`) turns each into a word.  This census
// reads generated node and React apps and their e2e suites with the TypeScript parser, so it does not share the lexical
// reading the pass itself relies on: a binding the pass missed, a use it left
// behind and text it broke all show here.
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Models that between them reach the handler, workflow, projection, channel,
 *  provenance, union-result, masked-read and scaffolded-page emitters. */
const MODELS: readonly string[] = [
  "web/src/examples/storefront-system.ddd",
  "web/src/examples/dashboard-system.ddd",
  "web/src/examples/expression-showcase.ddd",
  "web/src/examples/data-grid-showcase.ddd",
  "web/src/examples/banking-system.ddd",
  "journey/03-projects.ddd",
];

/** A name the build tool or the platform binds. */
const AMBIENT = new Set(["__dirname", "__filename"]);

function reservedNames(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const broken = (source as unknown as { parseDiagnostics: { messageText: unknown }[] })
    .parseDiagnostics;
  const found = broken.map((d) => `does not parse: ${JSON.stringify(d.messageText)}`);
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && /^__\w*[^_]$/.test(n.text) && !AMBIENT.has(n.text)) {
      const p = n.parent;
      const memberName =
        (ts.isPropertyAccessExpression(p) && p.name === n) ||
        (ts.isPropertyAssignment(p) && p.name === n) ||
        (ts.isPropertySignature(p) && p.name === n) ||
        (ts.isBindingElement(p) && p.propertyName === n);
      if (!memberName) found.push(n.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return [...new Set(found)];
}

describe("reserved locals never reach generated TypeScript", () => {
  it("every generated file of the reference pair spells its locals as words", async () => {
    const offenders: string[] = [];
    let files = 0;
    for (const model of MODELS) {
      const source = readFileSync(path.join(REPO, model), "utf8");
      for (const [file, text] of await generateSystemFiles(source)) {
        if (!/\.tsx?$/.test(file)) continue;
        files++;
        const names = reservedNames(file, text);
        if (names.length > 0)
          offenders.push(`${path.basename(model)} ${file}: ${names.join(", ")}`);
      }
    }
    expectReach("generated TypeScript files", files, 400);
    expect(offenders).toEqual([]);
  });
});
