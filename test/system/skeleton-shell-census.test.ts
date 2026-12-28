// Skeleton form C's shell is a second node emitter for routes, request types
// and sign-in.  It must not re-derive what the contract already decided: what
// it mounts, each route's inputs and answers, and every refusal's status and
// code come from the reference OpenAPI document (rendered from the entry
// surface and the route and wire plan facts), the briefs (rendered from
// `entryRules`) and the wire policy; the principal's claims come from
// `claimShapes`, the decision the node verifier reads.  This census holds the
// emitter to those sources: it imports nothing else from the pipeline, and it
// never walks the model's structure.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DIR = "src/platform/hono/shared/skeleton-shell";

/** The modules the shell may import, from the repository root. */
const ALLOWED = new Set([
  // Which claim names the audience: the sign-in's, not the surface's.
  "src/generator/_auth/audience.ts",
  "src/generator/_auth/claim-decode.ts",
  "src/generator/_kit/kit.ts",
  // The table of project file names, for the kit file the shell copies.
  "src/generator/typescript/layout.ts",
  "src/ir/plan/referenced-delete.ts",
  // Orders the contract's own operations; it reads their method and path alone.
  "src/ir/plan/route-order.ts",
  "src/ir/types/loom-ir.ts",
  // The status and code of a body over its maximum, nothing else of it.
  "src/ir/util/routed-handler.ts",
  "src/ir/util/wire-policy.ts",
  "src/util/auth-providers.ts",
  "src/util/code-builder.ts",
  "src/util/emission-sink.ts",
  "src/util/service-slug.ts",
  "src/platform/surface.ts",
  "src/platform/hono/shared/emit.ts",
  `${DIR}/zod-schema.ts`,
]);

/** The model's structure: the members a shell that re-derived its surface
 *  would read off the system, a deployable or a context. */
const MODEL_MEMBERS = new Set([
  "subdomains",
  "contexts",
  "contextNames",
  "aggregates",
  "apis",
  "routes",
  "handlers",
  "workflows",
  "projections",
  "deployables",
  "serves",
]);

/** The shell's own file table: `SHELL_FILES.routes` names a file it writes. */
const OWN_TABLES = new Set(["SHELL_FILES"]);

const parse = (file: string) =>
  ts.createSourceFile(
    file,
    fs.readFileSync(path.join(ROOT, file), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );

const sources = fs
  .readdirSync(path.join(ROOT, DIR))
  .filter((f) => f.endsWith(".ts"))
  .map((f) => `${DIR}/${f}`);

/** The emitter's own relative imports, resolved from the repository root
 *  (import lines inside emitted text are strings, not declarations). */
function importsOf(file: string): string[] {
  return parse(file)
    .statements.filter(ts.isImportDeclaration)
    .map((d) => (d.moduleSpecifier as ts.StringLiteral).text)
    .filter((spec) => spec.startsWith("."))
    .map((spec) =>
      path.posix.normalize(path.posix.join(path.posix.dirname(file), spec.replace(/\.js$/, ".ts"))),
    );
}

/** Every read of a model member in `file`, as `line: text`. */
function modelReads(file: string): string[] {
  const sf = parse(file);
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(n) &&
      MODEL_MEMBERS.has(n.name.text) &&
      !OWN_TABLES.has(n.expression.getText(sf))
    ) {
      out.push(`${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: ${n.getText(sf)}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe("skeleton shell census", () => {
  it("reaches the emitter", () => {
    expectReach("skeleton shell sources", sources.length, 2);
    expectReach("skeleton shell imports", importsOf(`${DIR}/index.ts`).length, 8);
  });

  it("imports only the contract's decisions, never a route or entry derivation", () => {
    const offenders = sources.flatMap((f) =>
      importsOf(f)
        .filter((i) => !ALLOWED.has(i))
        .map((i) => `${f} imports ${i}`),
    );
    expect(offenders, "render it from the contract, not the model").toEqual([]);
  });

  it("never walks the model's structure", () => {
    const offenders = sources.flatMap((f) => modelReads(f).map((r) => `${f}:${r}`));
    expect(offenders, "read the contract or a plan fact instead").toEqual([]);
  });
});
