// A template of the live built-in pack may write a name only when `pack.json`
// declares its import, the template binds it itself, or the file the template is
// rendered into binds it (`HOST`).  Any other name reaches the app without a
// declaration: a component by its capital is refused when the pack loads, and this
// test finds the lower-case ones (`cn`, `toast`).

import * as fs from "node:fs";
import * as path from "node:path";
import Handlebars from "handlebars";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { loadPack, resolvePackDir } from "../../../src/generator/_packs/loader-fs.js";
import { clauseLocal, holdsReferences } from "../../../src/generator/_packs/template-references.js";

/** What the emitted file binds around a fragment. */
const HOST: Record<string, readonly string[]> = {
  // The browser's own.
  main: ["document", "window"],
  "app-shell": ["window"],
  // `useForm`'s, which `form-of-decls` and its siblings bind in the page.
  ...Object.fromEntries(
    [
      ...[
        "array",
        "bool",
        "bool-select",
        "date",
        "datetime",
        "decimal",
        "enum-select",
        "file",
        "id-select",
      ],
      ...["id-text", "int", "json", "money", "string", "variant"],
    ].map((kind) => [`field-input-${kind}`, ["form"]]),
  ),
  "primitive-form-of": ["form"],
  "form-default-onsubmit": ["form"],
  // TanStack Table's, bound by the grid's hoisted component (`data-grid-child.ts`).
  "primitive-data-grid": ["table"],
};

const packDir = resolvePackDir("shadcn");
const { manifest } = loadPack(packDir);

/** Mustache values stand as this name. */
const HOLE = "__hole";

/** The template's static text, once with the first and once with the second arm of
 *  every condition. */
function arms(source: string): string[] {
  const text = (body: readonly hbs.AST.Statement[], second: boolean): string =>
    body
      .map((n) => {
        if (n.type === "ContentStatement") return (n as hbs.AST.ContentStatement).original;
        if (n.type === "CommentStatement") return "";
        if (n.type === "MustacheStatement") {
          const { path: value } = n as hbs.AST.MustacheStatement;
          return /indent$/i.test((value as hbs.AST.PathExpression).original) ? "" : HOLE;
        }
        if (n.type !== "BlockStatement") return HOLE;
        const b = n as hbs.AST.BlockStatement;
        return text((second ? b.inverse : b.program)?.body ?? [], second);
      })
      .join("");
  const { body } = Handlebars.parse(source);
  // Directly behind a tag's name stands an attribute, or nothing.
  return [false, true].map((second) =>
    text(body, second).replace(new RegExp(`(?<=<\\w+)(?:${HOLE})+`, "g"), " "),
  );
}

/** The names `source` reads and does not bind. */
function freeNames(source: string): Set<string> {
  const read = new Set<string>();
  const bound = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const p = node.parent;
      const binds =
        (ts.isVariableDeclaration(p) ||
          ts.isParameter(p) ||
          ts.isBindingElement(p) ||
          ts.isFunctionDeclaration(p) ||
          ts.isClassDeclaration(p)) &&
        p.name === node;
      const label =
        (ts.isPropertyAccessExpression(p) && p.name === node) ||
        (ts.isPropertyAssignment(p) && p.name === node) ||
        (ts.isBindingElement(p) && p.propertyName === node) ||
        ts.isJsxAttribute(p) ||
        ts.isPropertySignature(p) ||
        ts.isPropertyDeclaration(p) ||
        ts.isMethodDeclaration(p) ||
        ts.isLabeledStatement(p) ||
        ((ts.isJsxOpeningLikeElement(p) || ts.isJsxClosingElement(p)) &&
          /^[a-z]/.test(node.text)) ||
        ts.isQualifiedName(p) ||
        ts.isTypeReferenceNode(p);
      if (binds) bound.add(node.text);
      else if (!label) read.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("t.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return new Set([...read].filter((n) => !bound.has(n)));
}

const undeclared = (name: string, source: string): string[] => {
  const declared = new Set(
    (manifest.imports?.[name] ?? []).flatMap((s) => s.named.map(clauseLocal)),
  );
  const whole = /^(app-shell|main)$/.test(name);
  const names = arms(source).flatMap((text) => {
    const markup = text.trimStart().startsWith("<");
    return [...freeNames(whole || !markup ? text : `(<>${text}</>)`)];
  });
  return [...new Set(names)]
    .filter((n) => /^[a-z]/.test(n) && !n.includes(HOLE) && !declared.has(n) && !(n in globalThis))
    .sort();
};

const read = (name: string): string =>
  fs.readFileSync(path.join(packDir, manifest.emits[name]!), "utf8");

describe("the live pack's templates write no undeclared name", () => {
  it("each lower-case name is imported, bound by the template, or bound by its host", () => {
    const found = Object.fromEntries(
      Object.keys(manifest.emits)
        .filter(holdsReferences)
        .map((name) => [name, undeclared(name, read(name))] as const)
        .filter(([, names]) => names.length > 0),
    );
    expect(found).toEqual(HOST);
  });

  it("finds one a template writes with no declaration", () => {
    expect(undeclared("primitive-card", '<Card className={tidy("a", b.c)} />')).toEqual([
      "b",
      "tidy",
    ]);
  });
});
