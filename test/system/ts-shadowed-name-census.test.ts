import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

// ---------------------------------------------------------------------------
// A domain type may share a name with a JavaScript container (`Map`, `Set`) or
// with a runtime error class (`NotImplementedError`).  The node import
// finalizer moves the platform side of such a clash, and can only move a
// reference it can tell apart from the model's:
//
//   - `new Set(x)` reads the same as constructing a value object `Set`, so an
//     emitter writes `new ${jsGlobal("Set")}(x)` (a generic `Set<…>` needs
//     nothing: model types are never generic);
//   - a runtime error class is named through its symbol (`T.DomainError`).
//
// The census reads every string and template literal of the node emitters.
// ---------------------------------------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DIRS = ["src/generator/typescript", "src/platform/hono"];

/** `emit.ts` writes the runtime's errors module, which declares the classes and
 *  binds no model name. */
const ERRORS_MODULE_EMITTER = "src/platform/hono/shared/emit.ts";

const BARE_CONTAINER = /(?<![\w$])new (Map|Set|WeakMap|WeakSet)\(/;
const BARE_RUNTIME_ERROR =
  /(?<![\w$])(?:new|instanceof) (AggregateNotFoundError|ConcurrencyError|DisallowedError|DomainError|ExternHandlerError|ForbiddenError|NotImplementedError|ReferencedInUseError|SavePreconditionError|ValueObjectInvariantError)\b/;

function files(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return files(rel);
    return e.name.endsWith(".ts") ? [rel] : [];
  });
}

function literalPieces(file: string): { line: number; text: string }[] {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(path.join(ROOT, file), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const out: { line: number; text: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      out.push({ line, text: node.getText(source) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function offenders(pattern: RegExp, skip: readonly string[] = []): string[] {
  return DIRS.flatMap(files)
    .filter((f) => !skip.includes(f))
    .flatMap((f) =>
      literalPieces(f)
        .filter((p) => pattern.test(p.text))
        .map((p) => `${f}:${p.line}`),
    );
}

describe("node emitters name shadowable platform symbols through the finalizer", () => {
  it("reads the emitters", () => {
    expectReach("node emitter files", DIRS.flatMap(files).length, 80);
  });

  it("writes no bare container construction without type arguments", () => {
    expect(offenders(BARE_CONTAINER)).toEqual([]);
  });

  it("names a runtime error class through its symbol", () => {
    expect(offenders(BARE_RUNTIME_ERROR, [ERRORS_MODULE_EMITTER])).toEqual([]);
  });
});
