// ---------------------------------------------------------------------------
// `contracts/wire-spec.json` is no longer the wire contract: the reference
// OpenAPI 3.1 document (`contracts/<deployable>.openapi.json`, built by
// `src/system/openapi.ts`) is, and `ddd diff` compares those.  The remaining
// wire-spec artifact has a closed set of readers; this census pins it so a new
// consumer cannot quietly re-grow a dependency on the retired contract.
//
// A reader is, in CODE (comments never count — the scan walks the TypeScript
// AST): a string literal naming `wire-spec.json`, or an import / dynamic
// import / re-export of the `wire-spec` module.  Anything outside
// ALLOWLIST fails, and an ALLOWLIST entry that no longer reads it fails too
// (the list ratchets down).
// ---------------------------------------------------------------------------

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** file → why it still reads the artifact / imports `src/system/wire-spec.ts`. */
const ALLOWLIST = new Map<string, string>([
  ["src/system/index.ts", "producer: phase ⑨ renders and writes the artifact"],
  ["src/system/artifact-paths.ts", "the artifact's output path constant"],
  ["src/system/readme.ts", "the generated README lists the artifact by name"],
  ["test/ir/wire/wire-spec.test.ts", "the artifact's own unit tests"],
  ["test/ir/properties.test.ts", "property tests over the artifact builder"],
  ["test/system/wire-spec-requests-census.test.ts", "the artifact's request-record census"],
  ["test/system/wire-spec-provenanced-lineage.test.ts", "the artifact's carrier nullability"],
  ["test/generator/json-primitive-emission.test.ts", "tests the artifact's property renderer"],
  ["test/generator/_packs/money-emission.test.ts", "tests the artifact's property renderer"],
  ["test/generator/hono/hono-wire-conformance.test.ts", "string-tier name check vs the artifact"],
  [
    "test/generator/dotnet/dotnet-wire-conformance.test.ts",
    "string-tier name check vs the artifact",
  ],
  ["test/cli/output-containment.test.ts", "output-path containment sample path"],
  ["test/playground/export-readme.test.ts", "the README's listed artifact path"],
  ["test/system/tool-name-census-fast.test.ts", "path-name sample"],
  ["test/system/wire-spec-reader-census.test.ts", "this census names the artifact"],
]);

const WIRE_SPEC_MODULE = /(^|\/)wire-spec(\.js)?$/;

function listFiles(dir: string, exts: readonly string[], skip: (rel: string) => boolean): string[] {
  const out: string[] = [];
  const abs = path.join(repoRoot, dir);
  if (!fs.existsSync(abs)) return out;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (skip(rel) || e.name === "node_modules") continue;
    if (e.isDirectory()) out.push(...listFiles(rel, exts, skip));
    else if (exts.some((x) => e.name.endsWith(x))) out.push(rel);
  }
  return out;
}

function scanFiles(): string[] {
  const skip = (rel: string) => rel.startsWith("test/fixtures");
  return [
    ...listFiles("src", [".ts"], skip),
    ...listFiles("test", [".ts"], skip),
    ...listFiles("web/src", [".ts", ".tsx", ".vue"], skip),
    ...listFiles("scripts", [".mjs", ".ts"], skip),
  ];
}

/** Does the code (not a comment) of `rel` read the artifact or import its builder? */
function readsWireSpec(rel: string): boolean {
  const text = fs.readFileSync(path.join(repoRoot, rel), "utf8");
  if (!text.includes("wire-spec")) return false;
  // `.vue` and `.mjs` go through the same parser: a script block is TS/JS text,
  // and a template-only mention would only matter as a string literal anyway.
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n)) {
      const v = n.text;
      if (v.includes("wire-spec.json")) found = true;
      else if (
        WIRE_SPEC_MODULE.test(v) &&
        n.parent &&
        (ts.isImportDeclaration(n.parent) ||
          ts.isExportDeclaration(n.parent) ||
          ts.isCallExpression(n.parent) ||
          ts.isExternalModuleReference(n.parent) ||
          ts.isLiteralTypeNode(n.parent))
      ) {
        found = true;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

describe("wire-spec artifact readers", () => {
  const files = scanFiles();
  const readers = files.filter(readsWireSpec).sort();

  it("scans the source universe", () => {
    expectReach("source files", files.length, 4000);
  });

  it("only allowlisted files read contracts/wire-spec.json or import system/wire-spec", () => {
    const rogue = readers.filter((f) => !ALLOWLIST.has(f));
    expect(
      rogue,
      "these files read the retired wire-spec artifact — read the reference OpenAPI document " +
        "(`contracts/<deployable>.openapi.json`) instead",
    ).toEqual([]);
  });

  it("every allowlist entry still reads it (the list only shrinks)", () => {
    const stale = [...ALLOWLIST.keys()].filter((f) => !readers.includes(f));
    expect(stale, "stale allowlist entries — delete them").toEqual([]);
  });
});
