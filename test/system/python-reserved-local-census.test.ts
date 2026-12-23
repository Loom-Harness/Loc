// No generated Python reaches a reader with a reserved local in it.
//
// The Python emitters write the locals they invent as `__name`, and
// `respellPy` (`src/generator/_symbols/py-locals.ts`) turns each into a word.
// This census reads generated apps for one the pass missed.  An absence claim,
// so no compile or booted tier can observe it.
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Models that between them reach the repository, handler, workflow,
 *  event-sourced, projection, channel and provenance emitters. */
const MODELS: readonly string[] = [
  "web/src/examples/storefront-system.ddd",
  "web/src/examples/inventory-system.ddd",
  "web/src/examples/sales-system.ddd",
  "web/src/examples/banking-system.ddd",
  "web/src/examples/expression-showcase.ddd",
];

/** A migration's bookkeeping table, named in SQL text. */
const AMBIENT = new Set(["__drizzle_migrations"]);

describe("reserved locals never reach generated Python", () => {
  it("every generated Python file spells its locals as words", async () => {
    const offenders: string[] = [];
    let files = 0;
    for (const model of MODELS) {
      const source = readFileSync(path.join(REPO, model), "utf8").replace(
        /platform:\s*node\b/g,
        "platform: python",
      );
      for (const [file, text] of await generateSystemFiles(source)) {
        if (!file.endsWith(".py")) continue;
        files++;
        const names = new Set(
          [...text.matchAll(/(?<![\w.])__[A-Za-z]\w*/g)]
            .map((m) => m[0])
            .filter((n) => !n.endsWith("_") && !AMBIENT.has(n)),
        );
        if (names.size > 0) offenders.push(`${path.basename(model)} ${file}: ${[...names]}`);
      }
    }
    expectReach("generated Python files", files, 180);
    expect(offenders).toEqual([]);
  });
});
