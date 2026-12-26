import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

// Migration-chain census: which chains a system records, and which deployable
// hosts each, is ONE plan fact, `migrationChains`
// (`src/ir/plan/migration-chains.ts`).  The migration pipeline — the builder,
// the chain, the diff, the system orchestrator, the playground's storage plan
// — reads it instead of re-deriving the set from `migrationsOwner` or from a
// deployable's `contextNames`, so the generation the builder derives, the
// drift check, the chains each backend carries and the playground's databases
// are keyed by the same units.  A copy that walked subdomains or deployables
// itself would keep its own idea of the set the moment the chain unit changes.

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PIPELINE = [
  "src/system/migrations-builder.ts",
  "src/system/migration-chain.ts",
  "src/system/migration-diff.ts",
  "src/system/index.ts",
  "web/src/build/evolution.ts",
];

/** The pipeline files that decide nothing about hosting besides the chains:
 *  the orchestrator also composes services from `contextNames`. */
const CHAIN_ONLY = PIPELINE.filter((f) => f !== "src/system/index.ts");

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
      5,
    );
  });

  it.each(PIPELINE)("%s reads the chains from migrationChains, not migrationsOwner", (file) => {
    expect(code(file)).not.toMatch(/\.migrationsOwner\b/);
  });

  it.each(CHAIN_ONLY)("%s reads a chain's host from migrationChains, not contextNames", (file) => {
    expect(code(file)).not.toMatch(/\.contextNames\b/);
  });

  // `schemaFromModule` answers a system-wide question (a file index, a foreign
  // key into another context, an outbox) with "none" unless its caller passes
  // the resolver.  `buildMigrations` passes them all, so a second caller would
  // record or compare another schema than the one rendered.
  it("only buildMigrations derives a schema", () => {
    const files = ["src", "web/src"].flatMap((root) =>
      fs
        .readdirSync(path.join(repo, root), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.tsx?$/.test(f))
        .map((f) => `${root}/${f.split(path.sep).join("/")}`),
    );
    expectReach("product sources", files.length, 500);
    const uses = files.flatMap((f) => [...code(f).matchAll(/\bschemaFromModule\b/g)].map(() => f));
    // The declaration, and the call in `buildMigrations`.
    expect(uses).toEqual(Array(2).fill("src/system/migrations-builder.ts"));
    const builder = code("src/system/migrations-builder.ts");
    const inBuild = builder.slice(builder.indexOf("export function buildMigrations("));
    expect(inBuild).toMatch(/\bschemaFromModule\(/);
  });

  it("the plan fact is what the pipeline reads", () => {
    expect(code("src/system/migrations-builder.ts")).toMatch(/\bmigrationChains\(/);
    expect(code("src/system/index.ts")).toMatch(/\bmigrationChains\(/);
    expect(code("web/src/build/evolution.ts")).toMatch(/\bmigrationChains\(/);
  });
});

// Each backend's migration emitter lays its chains out, and its runner keeps
// their histories, from ONE answer: `chainHistories` (node: `chainPasses`, over
// the same histories) — the chains a deployable
// applies, in apply order, each with the schema its own history lives in.  An
// emitter that walked the flat generation list itself would put every chain's
// files back into one history.
const BACKEND_EMITTERS = [
  "src/generator/typescript/emit/migrations.ts",
  "src/generator/python/emit/migrations.ts",
  "src/generator/java/emit/migrations.ts",
  "src/generator/dotnet/emit/migrations.ts",
  "src/generator/dotnet/emit/dapper-migrations.ts",
  "src/generator/elixir/migrations-emit.ts",
];

describe("migration-history census", () => {
  it("reaches every backend migration emitter", () => {
    expectReach(
      "backend migration emitters",
      BACKEND_EMITTERS.filter((f) => fs.existsSync(path.join(repo, f))).length,
      6,
    );
  });

  it.each(BACKEND_EMITTERS)("%s lays its chains out from the plan's order", (file) => {
    const src = code(file);
    // The node runner applies the chains in passes, every frozen one whole.
    const order = file.includes("/typescript/") ? /\bchainPasses\(/ : /\bchainHistories\(/;
    expect(src).toMatch(order);
    // Walking the generations it was handed, rather than a chain's own.
    expect(src).not.toMatch(/for \(const \w+ of migrations\)/);
  });
});
