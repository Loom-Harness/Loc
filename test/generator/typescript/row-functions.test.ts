// A repository module turns a stored row into an instance in one place per class, on both
// adapters: a field added to one read and not to the next would load half an aggregate.

import { describe, expect, it } from "vitest";
import { generateCorpusCase } from "../../fixtures/corpus/harness.js";

/** Parts and lists in tables of their own, in the root's row, at several places, and a shared
 *  table. */
const FEATURES = [
  "part-value-collection",
  "embedded",
  "embedded-values",
  "repeated-part-tables",
  "tph",
] as const;

describe("the row functions of a repository module", () => {
  for (const feature of FEATURES) {
    for (const persistence of [undefined, "mikroorm"]) {
      it(`${feature} on ${persistence ?? "drizzle"}: each instance is built once`, async () => {
        const files = await generateCorpusCase(feature, "node", persistence);
        const modules = [...files].filter(([path]) => path.endsWith(".repository.ts"));
        expect(modules.length).toBeGreaterThan(0);
        for (const [path, text] of modules) {
          const built = [...text.matchAll(/^const (\w+FromRow) = .*=>$/gm)].map((m) => m[1]);
          expect(built, path).toEqual([...new Set(built)]);
          // Outside those functions, and the `…FromDoc` ones of a part in `jsonb`, none is.
          const methods = text.slice(text.indexOf("export class "), text.indexOf("\n}\n"));
          expect(methods, path).not.toContain("._rehydrate(");
        }
      });
    }
  }
});
