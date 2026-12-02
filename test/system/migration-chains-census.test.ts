import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

// Migration-chain census: which chains a system records is ONE plan fact,
// `migrationChains` (`src/ir/plan/migration-chains.ts`).  The migration
// pipeline — the builder, the chain, the system orchestrator — reads it
// instead of re-deriving the set from `migrationsOwner`, so the generation
// the builder derives, the drift check and the chain the backends render are
// keyed by the same units.  A copy that filtered subdomains itself would keep
// its own idea of the set the moment the chain unit changes.

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PIPELINE = [
  "src/system/migrations-builder.ts",
  "src/system/migration-chain.ts",
  "src/system/index.ts",
];

/** Source with comments removed, so a comment naming the field never counts. */
function code(file: string): string {
  return fs
    .readFileSync(path.join(repo, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
}

describe("migration-chain census", () => {
  it("reaches every pipeline file", () => {
    expectReach(
      "pipeline files",
      PIPELINE.filter((f) => fs.existsSync(path.join(repo, f))).length,
      3,
    );
  });

  it.each(PIPELINE)("%s reads the chains from migrationChains, not migrationsOwner", (file) => {
    expect(code(file)).not.toMatch(/\.migrationsOwner\b/);
  });

  it("the plan fact is what the pipeline reads", () => {
    expect(code("src/system/migrations-builder.ts")).toMatch(/\bmigrationChains\(/);
    expect(code("src/system/index.ts")).toMatch(/\bmigrationChains\(/);
  });
});
