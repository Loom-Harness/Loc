// Every schema name the generated node server publishes is a name the plan
// lists (`contractComponents`) or a type the model declares.
//
// `loom.contract-name-taken` refuses a model type that takes a listed name, so
// a body the emitters named without listing it would be open to replacement
// again.  The reference document holds itself to the list; this holds the
// server's own `.openapi("…")` names to it, over the whole corpus.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { contractComponents } from "../../src/ir/plan/contract-components.js";
import { mergeContexts } from "../../src/ir/util/merge-contexts.js";
import { expectReach } from "../_helpers/census-reach.js";
import { buildLoomModel } from "../_helpers/index.js";
import { namedViewsOf, systemsOf } from "../_helpers/system-view.js";
import { corpusSourceFor, generateCorpusCase } from "../fixtures/corpus/harness.js";

const CORPUS = join(import.meta.dirname, "..", "fixtures", "corpus");

it("the node server publishes only listed names and the model's own", async () => {
  const unlisted: string[] = [];
  let published = 0;
  for (const file of readdirSync(CORPUS).filter((f) => f.endsWith(".ddd"))) {
    const feature = file.slice(0, -".ddd".length);
    let files: Map<string, string>;
    try {
      files = await generateCorpusCase(feature, "node");
    } catch {
      continue; // the corpus generation gate's business
    }
    const contexts = systemsOf(await buildLoomModel(corpusSourceFor(feature, "node")))
      .flatMap(namedViewsOf)
      .flatMap((s) => s.subdomains.flatMap((m) => m.contexts));
    const listed = new Set([
      ...contractComponents(mergeContexts(contexts)).map((c) => c.name),
      ...contexts.flatMap((c) => [...c.valueObjects, ...c.enums].map((t) => t.name)),
    ]);
    for (const [path, text] of files) {
      if (!path.endsWith(".ts")) continue;
      for (const m of text.matchAll(/\.openapi\("(\w+)"/g)) {
        published++;
        if (!listed.has(m[1]!)) unlisted.push(`${file} ${path}: ${m[1]}`);
      }
    }
  }
  expectReach("published schema names", published, 2000);
  expect(unlisted).toEqual([]);
}, 1_800_000);
