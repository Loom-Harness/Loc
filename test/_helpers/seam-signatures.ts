// The signatures hand-written code is compiled against on node: what a hatch
// file (an `extern` body, an adapter) declares, and the generated types it
// names.  A fake of a port implements the interface its adapter does, so it is
// held by the same lines.  Within a major none of them changes, so the corpus
// gate (`test/system/language-version.test.ts`) freezes them with the model.

import * as path from "node:path/posix";
import ts from "typescript";
import type { EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import { generateSystemsFromLoom } from "../../src/system/index.js";

/** Per hatch file: `<declaration>.<member>` → its signature, without body. */
export type SeamSignatures = Record<string, Record<string, string>>;

const printer = ts.createPrinter({ removeComments: true });

/** One declaration's lines: a class or interface member by member, anything
 *  else whole.  Private members are the generated code's own. */
function declarationLines(node: ts.Statement, file: ts.SourceFile): [string, string][] {
  const text = (n: ts.Node) =>
    printer.printNode(ts.EmitHint.Unspecified, n, file).replace(/\s+/g, " ").trim();
  if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
    const name = node.name?.text ?? "default";
    const head = `${ts.isClassDeclaration(node) ? "class" : "interface"} ${name}${(
      node.heritageClauses ?? []
    )
      .map((h) => ` ${text(h)}`)
      .join("")}`;
    const lines: [string, string][] = [[name, head]];
    for (const m of node.members) {
      if (ts.canHaveModifiers(m) && hasModifier(m, ts.SyntaxKind.PrivateKeyword)) continue;
      const key = m.name ? text(m.name) : ts.SyntaxKind[m.kind];
      if (key.startsWith("#")) continue;
      const accessor = ts.isGetAccessor(m) ? "get " : ts.isSetAccessor(m) ? "set " : "";
      lines.push([`${name}.${accessor}${key}`, text(withoutBody(m))]);
    }
    return lines;
  }
  if (ts.isFunctionDeclaration(node)) {
    const f = ts.factory;
    return [
      [
        node.name?.text ?? "default",
        text(
          f.createFunctionDeclaration(
            node.modifiers,
            node.asteriskToken,
            node.name,
            node.typeParameters,
            node.parameters,
            node.type,
            undefined,
          ),
        ),
      ],
    ];
  }
  if (ts.isTypeAliasDeclaration(node)) return [[node.name.text, text(node)]];
  return [];
}

function hasModifier(node: ts.HasModifiers, kind: ts.SyntaxKind): boolean {
  return ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false;
}

function withoutBody(m: ts.ClassElement | ts.TypeElement): ts.Node {
  const f = ts.factory;
  if (ts.isMethodDeclaration(m)) {
    return f.createMethodDeclaration(
      m.modifiers,
      m.asteriskToken,
      m.name,
      m.questionToken,
      m.typeParameters,
      m.parameters,
      m.type,
      undefined,
    );
  }
  if (ts.isConstructorDeclaration(m)) {
    return f.createConstructorDeclaration(m.modifiers, m.parameters, undefined);
  }
  if (ts.isGetAccessor(m)) {
    return f.createGetAccessorDeclaration(m.modifiers, m.name, m.parameters, m.type, undefined);
  }
  if (ts.isSetAccessor(m)) {
    return f.createSetAccessorDeclaration(m.modifiers, m.name, m.parameters, undefined);
  }
  if (ts.isPropertyDeclaration(m)) {
    // An initializer is the generated code's; the type is the reader's.
    return m.type
      ? f.createPropertyDeclaration(m.modifiers, m.name, m.questionToken, m.type, undefined)
      : m;
  }
  return m;
}

/** The seams of every hatch file `loom` asks for on node. */
export function seamSignatures(loom: EnrichedLoomModel): SeamSignatures {
  const { files, hatches } = generateSystemsFromLoom(loom, { unrecordedChanges: "render-chain" });
  const out: SeamSignatures = {};
  for (const [file, hatch] of [...hatches].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!file.endsWith(".ts")) continue;
    const stub = parse(file, hatch.stub);
    const lines = new Map(stub.statements.flatMap((s) => declarationLines(s, stub)));
    for (const s of stub.statements) {
      if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
      const from = s.moduleSpecifier.text;
      const target = path.join(path.dirname(file), from);
      const bindings = s.importClause?.namedBindings;
      if (!from.startsWith(".") || !bindings || !ts.isNamedImports(bindings)) continue;
      const at = [`${target}.ts`, `${target}/index.ts`].find((p) => files.has(p));
      const named = new Set(bindings.elements.map((e) => (e.propertyName ?? e.name).text));
      if (!at) throw new Error(`${file}: the stub imports ${from}, which is not generated`);
      const source = parse(at, files.get(at) ?? "");
      for (const d of source.statements) {
        for (const [key, line] of declarationLines(d, source)) {
          if (named.has(key.split(".")[0] ?? key)) lines.set(key, line);
        }
      }
    }
    out[file] = Object.fromEntries([...lines].sort(([a], [b]) => (a < b ? -1 : 1)));
  }
  return out;
}

function parse(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
}

/** What moved, against frozen seams, that breaks a file written for them: a
 *  seam that is gone or reads differently, and a new one the file has to
 *  implement.  A new member of generated code it only calls is no break. */
export function brokenSeams(current: SeamSignatures, frozen: SeamSignatures): string[] {
  const out: string[] = [];
  for (const file of Object.keys(current)) {
    if (!frozen[file]) out.push(`breaking-for-hand-written ${file}: a new file to implement`);
  }
  for (const [file, was] of Object.entries(frozen)) {
    const now = current[file];
    if (!now) {
      out.push(`breaking-for-hand-written ${file}: no longer called`);
      continue;
    }
    for (const [key, line] of Object.entries(was)) {
      if (now[key] === line) continue;
      out.push(`breaking-for-hand-written ${file}: \`${line}\` is now \`${now[key] ?? "gone"}\``);
    }
    for (const [key, line] of Object.entries(now)) {
      if (key in was) continue;
      const owner = now[key.split(".")[0] ?? key] ?? "";
      if (/\babstract\b/.test(line) || (owner.startsWith("interface") && !/^[\w$"]+\?/.test(line)))
        out.push(`breaking-for-hand-written ${file}: \`${line}\` is new`);
    }
  }
  return out;
}
