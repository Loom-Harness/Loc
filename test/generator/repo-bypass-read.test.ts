// `ignoring …` on the single-row reads `Repo.find(<Criterion>)` and
// `Repo.findById(id)`, on all five backends.
//
// A widened read calls a repository method of its own
// (`findFirstProductsInRegionIgnoringSoftDeletable`, `findByIdIgnoringSoftDeletable`)
// that skips the capability filter it names, while the plain read keeps
// running the shared method — the criterion's retrieval, which still filters.
// The fixture is the compile-gate one
// (`test/e2e/fixtures/elixir-vanilla-build/key-lookup.ddd`), so what is pinned
// here is what the `LOOM_*_BUILD` legs compile.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesOnBackendsPyRoles as generateSystemFilesOnBackends } from "../_helpers/index.js";
import { workflowText } from "../_helpers/node-layout.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, "..", "e2e", "fixtures", "elixir-vanilla-build", "key-lookup.ddd");

let files: Map<string, string>;
beforeAll(async () => {
  // The fixture's one backend `api`, generated once per backend platform.
  files = await generateSystemFilesOnBackends(fs.readFileSync(FIXTURE, "utf8"), "api", {
    node: "nodeApi",
    dotnet: "dotnetApi",
    java: "javaApi",
    python: "pythonApi",
    elixir: "elixirApi",
  });
});

function file(suffix: string): string {
  const hit = dotnetPaths(files, suffix)[0];
  if (!hit) throw new Error(`no generated file ends with ${suffix}`);
  return files.get(hit)!;
}

/** The text of `src` from `start` up to the first `end` after it. */
function block(src: string, start: string, end: string): string {
  const at = src.indexOf(start);
  expect(at, `${start} not emitted`).toBeGreaterThanOrEqual(0);
  return src.slice(at, src.indexOf(end, at + start.length));
}

describe("node", () => {
  it("the widened reads drop the softDeletable predicate; the plain retrieval keeps it", () => {
    const repo = file("node-api/catalog/product.repository.ts");
    const crit = block(
      repo,
      "async findFirstProductsInRegionIgnoringSoftDeletable(region: string): Promise<LoadedProduct | null>",
      "\n  }\n",
    );
    expect(crit).toContain("where(productsInRegionCriterion(region))");
    expect(crit).toContain(".limit(1)");
    expect(crit).not.toContain("productScope()");
    const byId = block(
      repo,
      "async findByIdIgnoringSoftDeletable(id: Ids.ProductId): Promise<LoadedProduct | null>",
      "\n  }\n",
    );
    expect(byId).toContain("where(eq(schema.products.id, id))");
    expect(byId).not.toContain("productScope()");
    expect(block(repo, "async findInRegion(", "\n  }\n")).toContain("productScope()");
    const wf = workflowText(files, "node-api");
    expect(wf).toContain("await products.findFirstProductsInRegionIgnoringSoftDeletable(region)");
    expect(wf).toContain("await products.findFirstProductsInRegionIgnoringAll(region)");
    expect(wf).toContain("await products.findFirstProductsInRegionIgnoringSoftDeletable(c.region)");
    const svc = file("node-api/catalog/services.ts");
    expect(svc).toContain("(await products.findFirstProductsInRegionIgnoringAll(region)) !== null");
    expect(svc).toContain("(await products.findByIdIgnoringSoftDeletable(id)) !== null");
  });
});
