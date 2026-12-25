// Unique-key census.
//
// The fields a `unique (…)` index covers are decided once, in
// `src/ir/plan/unique-key.ts` (`uniqueKeyFields`): on a `tenantOwned`
// aggregate the key is unique inside each tenant, so its index leads with
// `tenant_id` unless the key says `ignoring tenantOwned`.  A renderer that reads
// the key as written emits a global index where the migration chain emits a
// per-tenant one, and the ORM schema then diffs against the migrated database.
//
// THE DETECTOR.  Every `<recv>.columns` property access in the renderers
// (`src/generator/**`, `src/platform/**`, `src/system/**`) whose receiver's
// STATIC TYPE is a `UniqueKeyIR`, verified with the real TypeScript checker.
// There is no waiver list: a site is fixed by rendering
// `uniqueKeyFields(agg, uk)` (or `uniqueKeyIndex`, which reads it).

import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { isLiveSource } from "../_helpers/live-sources.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RENDERERS = ["src/generator/", "src/platform/", "src/system/"];

interface Scan {
  /** `.columns` accesses scanned in the renderers. */
  reads: number;
  /** Accesses on a `UniqueKeyIR` receiver. */
  sites: string[];
  /** Files calling `uniqueKeyFields(`. */
  consumers: Set<string>;
}

let cached: Scan | null = null;

function scan(): Scan {
  if (cached) return cached;
  const configFile = ts.readConfigFile(path.join(repoRoot, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot);
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
  const checker = program.getTypeChecker();
  const out: Scan = { reads: 0, sites: [], consumers: new Set() };
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    const rel = path.relative(repoRoot, sf.fileName).replaceAll(path.sep, "/");
    if (!rel.startsWith("src/") || !isLiveSource(rel)) continue;
    const renderer = RENDERERS.some((r) => rel.startsWith(r));
    const visit = (node: ts.Node): void => {
      if (renderer && ts.isPropertyAccessExpression(node) && node.name.text === "columns") {
        out.reads++;
        const recv = checker.typeToString(
          checker.getTypeAtLocation(node.expression),
          undefined,
          ts.TypeFormatFlags.NoTruncation,
        );
        if (/\bUniqueKeyIR\b/.test(recv)) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          out.sites.push(`${rel}:${line} \`${node.getText(sf)}\``);
        }
      }
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "uniqueKeyFields"
      ) {
        out.consumers.add(rel);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  cached = out;
  return out;
}

describe("unique-key census — a unique index's fields come from src/ir/plan/unique-key.ts", () => {
  it("scans the renderers' `.columns` reads", () => {
    expectReach("`.columns` reads", scan().reads, 46);
  });

  it("the migration chain, the ORM schemas and the TPH index name read the fact", () => {
    const { consumers } = scan();
    for (const f of [
      "src/system/migrations-builder.ts",
      "src/generator/typescript/emit/schema.ts",
      "src/generator/typescript/emit/mikroorm-entities.ts",
      "src/ir/util/inheritance.ts",
      "src/ir/util/fk-index-fields.ts",
    ]) {
      expect([...consumers], `${f} must call uniqueKeyFields`).toContain(f);
    }
  });

  it("reads no `UniqueKeyIR.columns` in a renderer", () => {
    const { sites } = scan();
    expect(
      sites,
      `${sites.join("\n")}\n— render the index over \`uniqueKeyFields(agg, uk)\` ` +
        "(src/ir/plan/unique-key.ts) instead of the key as written.",
    ).toEqual([]);
  });
});
