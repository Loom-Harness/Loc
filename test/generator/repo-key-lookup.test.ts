// Natural-key reads (D-REPO-KEY-LOOKUP) on all five backends.
//
// Each backend emits ONE repository method per used (verb, tuple, `ignoring`
// stance), named from the tuple's columns, with a WHERE on exactly those
// columns; `getBy` answers the find-absence 404 on a miss, `findBy` returns
// absence.  The fixture is the compile-gate one
// (`test/e2e/fixtures/elixir-vanilla-build/key-lookup.ddd`), so what is pinned
// here is what the `LOOM_*_BUILD` legs compile.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { inlineDrizzleScope } from "../_helpers/drizzle-scope.js";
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

describe("node", () => {
  it("emits the methods, throwing on a getBy miss and honouring ignoring *", () => {
    // The scope helper calls are resolved to the predicates they apply.
    const repo = inlineDrizzleScope(files, file("node_api/catalog/product.repository.ts"));
    const get = repo.slice(
      repo.indexOf("async getBySku("),
      repo.indexOf("async findByRegionAndName("),
    );
    expect(get).toContain("eq(schema.products.sku, sku)");
    expect(get).toContain("not(eq(schema.products.isDeleted, true))");
    expect(get).toContain('throw new AggregateNotFoundError("not_found")');
    expect(repo).toContain("async findBySku(sku: string): Promise<LoadedProduct | null>");
    const any = repo.slice(repo.indexOf("async getBySkuIgnoringAll("));
    expect(any.slice(0, any.indexOf("\n  }"))).not.toContain("not(eq(schema.products.isDeleted");
    expect(workflowText(files, "node_api")).toContain("await products.getBySku(sku)");
    expect(file("node_api/catalog/services.ts")).toContain(
      "(await products.findBySku(sku)) !== null",
    );
  });
});
