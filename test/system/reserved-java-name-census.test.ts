// No generated Java reaches a reader with a reserved name in it.
//
// The java emitters write the locals they invent as `__name` and the members
// other units call as `_name`; the output map (`src/generator/java/java-output.ts`)
// spells each as a word.  This census reads the finished units with string and
// comment text removed, so a use the pass missed shows here.
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Models that between them reach the entity, handler, workflow, projection,
 *  event-sourced, document and provenance emitters. */
const MODELS: readonly string[] = [
  "web/src/examples/storefront-system.ddd",
  "web/src/examples/banking-system.ddd",
  "web/src/examples/persistence-shapes.ddd",
  "web/src/examples/provenance-system.ddd",
  "test/fixtures/corpus/reactor-failure.ddd",
];

const onJava = (source: string): string =>
  source
    .replaceAll("__PLATFORM__", "java")
    .replace(/platform:\s*(node|dotnet|elixir|python)\b/g, "platform: java");

/** Java text with its strings, characters and comments blanked. */
function code(text: string): string {
  return text.replace(
    /"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    " ",
  );
}

describe("reserved names never reach generated Java", () => {
  it("every generated unit spells the names its emitter invented as words", async () => {
    const offenders: string[] = [];
    let files = 0;
    for (const model of MODELS) {
      const source = onJava(readFileSync(path.join(REPO, model), "utf8"));
      for (const [file, text] of await generateSystemFiles(source)) {
        if (!file.endsWith(".java")) continue;
        files++;
        const names = new Set(code(text).match(/(?<![\w$])_{1,2}[A-Za-z]\w*/g));
        if (names.size > 0) {
          offenders.push(`${path.basename(model)} ${file}: ${[...names].join(", ")}`);
        }
      }
    }
    expectReach("generated Java files", files, 300);
    expect(offenders).toEqual([]);
  });
});
