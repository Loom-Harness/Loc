// Which declaration an `exists` reads a row of.
//
// The node names its aggregate, and its context where that is another one.  A reader
// that looks the aggregate up by the name alone finds a namesake of a third context:
// it then renders, masks, gates or proves by the wrong declaration, and the row is
// served by the right one.  So whoever reads the name reads the context too, itself or
// through `quantifiedKey` / `homeOf` (`src/ir/util/home-of.ts`).

import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** The files that read the name with no context beside it, and why that is right. */
const ALLOWED: Readonly<Record<string, { readonly n: number; readonly why: string }>> = {
  "src/conformance/eval.ts": {
    n: 2,
    why: "rows of the one deployable under test, which hosts one of a name",
  },
  "src/conformance/sweep.ts": {
    n: 2,
    why: "tables of the one deployable under test, which hosts one of a name",
  },
  "src/generator/_walker/walker-core.ts": { n: 1, why: "the name, for a message" },
  "src/generator/typescript/emit/mikroorm-filter.ts": { n: 1, why: "the name, for a message" },
  "src/generator/typescript/render-expr.ts": {
    n: 2,
    why: "a deployable hosts one aggregate of a name (`loom.hosted-type-name-collision`)",
  },
  "src/ir/enrich/read-scope.ts": {
    n: 6,
    why: "the pool is the aggregates of the context the node names",
  },
  "src/ir/util/in-app-exists.ts": {
    n: 1,
    why: "a deployable hosts one aggregate of a name (`loom.hosted-type-name-collision`)",
  },
  "src/ir/validate/checks/exists-checks.ts": { n: 3, why: "the name, for a message" },
  "src/ir/validate/checks/frozen-target-checks.ts": { n: 1, why: "the name, for a message" },
  "src/ir/validate/checks/observe-checks.ts": { n: 1, why: "the name, for a message" },
  "src/system/e2e-render.ts": { n: 1, why: "the name, for a message" },
  "src/system/ui-e2e-render.ts": { n: 1, why: "the name, for a message" },
};

/** The reads of an `exists` node's `aggregate` in `files` whose function never reads the
 *  `context` of the same node, by file. */
function nameOnlyReads(files: readonly string[], text?: (f: string) => string | undefined) {
  const config = ts.readConfigFile(path.join(ROOT, "tsconfig.json"), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
  const host = ts.createCompilerHost(options);
  const { readFile } = host;
  host.readFile = (f) => text?.(f) ?? readFile.call(host, f);
  const { fileExists } = host;
  host.fileExists = (f) => text?.(f) !== undefined || fileExists.call(host, f);
  const program = ts.createProgram({ rootNames: [...files], options, host });
  const checker = program.getTypeChecker();
  const out: Record<string, string[]> = {};
  for (const file of files) {
    const sf = program.getSourceFile(file)!;
    const rel = path.relative(ROOT, file).replaceAll(path.sep, "/");
    const visit = (node: ts.Node): void => {
      const read = nameRead(node, checker);
      if (read !== undefined && !readsContext(node, read)) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        out[rel] = [...(out[rel] ?? []), `${line}: ${node.getText()}`];
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}

/** The node an `aggregate` is read of, as it is written, when it is an `exists`. */
function nameRead(node: ts.Node, checker: ts.TypeChecker): string | undefined {
  if (ts.isPropertyAccessExpression(node) && node.name.text === "aggregate")
    return isExists(checker.getSymbolAtLocation(node.name)) ? node.expression.getText() : undefined;
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const name = (node.propertyName ?? node.name).getText();
    const of = checker.getTypeAtLocation(node.parent);
    if (name === "aggregate" && isExists(of.getProperty(name))) return node.parent.getText();
  }
  return undefined;
}

/** Whether `symbol` is declared in the `exists` member of `ExprIR`. */
const isExists = (symbol: ts.Symbol | undefined): boolean =>
  (symbol?.declarations ?? []).some((d) => {
    const literal = d.parent;
    return (
      ts.isTypeLiteralNode(literal) &&
      literal.members.some(
        (m) => ts.isPropertySignature(m) && m.getText().startsWith('kind: "exists"'),
      )
    );
  });

/** Whether the function that has `of`, or one inside it around `node`, reads the context
 *  of `of`, or hands `of` whole to a function that does. */
function readsContext(node: ts.Node, of: string): boolean {
  if (of.startsWith("{")) return /\bcontext\b/.test(of);
  const escaped = of.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const reads = new RegExp(
    `(?<![\\w.])${escaped}\\.context\\b|\\b(?:quantifiedKey|homeOf)\\(${escaped}[,)]`,
  );
  const [root] = of.split(/[^\w$]/);
  for (let fn = node.parent; fn; fn = fn.parent) {
    if (!ts.isFunctionLike(fn)) continue;
    if (reads.test(fn.getText())) return true;
    if (fn.parameters.some((p) => new RegExp(`\\b${root}\\b`).test(p.name.getText()))) return false;
  }
  return false;
}

const files = liveSourceFiles("src").map((f) => path.join(ROOT, f));

describe("the aggregate an `exists` quantifies", () => {
  it("is looked up by its context and its name", () => {
    const found = nameOnlyReads(files);
    expect(
      Object.fromEntries(Object.entries(found).map(([f, at]) => [f, at.length])),
      JSON.stringify(found, null, 2),
    ).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, a]) => [f, a.n])));
    expectReach("source files", files.length, 900);
  }, 120_000);

  it("reads each spelling of a lookup by name", () => {
    const seeded = path.join(ROOT, "src/ir/util/seeded-exists-reader.ts");
    const source = `
      import type { ExprIR } from "../types/loom-ir.js";
      type Exists = Extract<ExprIR, { kind: "exists" }>;
      const pool: { name: string }[] = [];
      export const a = (e: ExprIR) =>
        e.kind === "exists" ? pool.find((x) => x.name === e.aggregate) : undefined;
      export function b(x: Exists) { const { aggregate } = x; return aggregate; }
      export const right = (x: Exists) => [x.context, x.aggregate];
    `;
    const found = nameOnlyReads([seeded], (f) => (f === seeded ? source : undefined));
    expect(Object.values(found).flat()).toHaveLength(2);
  }, 120_000);
});
