#!/usr/bin/env node
// `deployable { dataSources: … }` → `resources:` (#5811).  A change of spelling
// only: no parse, so it reads a file whichever other rewrite ran first.
//
// In `.ddd` and `.md` the whole text is the language.  In a script only string
// and template literals that look like a model are touched: `dataSources:` is
// also a property of the IR.
//
// Usage:  node scripts/codemod-resources-clause.mjs [--dry-run] <file>…

import * as fs from "node:fs";
import ts from "typescript";

const CLAUSE = /\bdataSources(?=\s*:)/g;
const rename = (s) => s.replace(CLAUSE, "resources");
/** A literal is model source when it names a deployable, or writes the clause
 *  with its list: a fragment, or the needle a test replaces in a model. */
const MODEL = /\bdeployable\s+[\w$]|\bplatform:\s|\bdataSources\s*:\s*\[/;

function rewriteScript(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const parts = [];
  const notes = [];
  const visit = (n) => {
    const template = ts.isTemplateExpression(n);
    if (template || ts.isStringLiteralLike(n)) {
      const whole = text.slice(n.getStart(), n.end);
      if (!whole.match(CLAUSE)) return;
      if (!MODEL.test(whole.slice(1))) {
        const line = source.getLineAndCharacterOfPosition(n.getStart()).line + 1;
        notes.push(`${line}: hand literal that may or may not be a model`);
        return;
      }
      // A template's `${…}` is code: rewrite only the text between.
      parts.push(...(template ? [n.head, ...n.templateSpans.map((s) => s.literal)] : [n]));
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  const out = parts
    .sort((a, b) => b.getStart() - a.getStart())
    .reduce(
      (s, p) => s.slice(0, p.getStart()) + rename(s.slice(p.getStart(), p.end)) + s.slice(p.end),
      text,
    );
  return { out, notes };
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
for (const file of args.filter((a) => !a.startsWith("--"))) {
  const text = fs.readFileSync(file, "utf8");
  const r = /\.(ts|tsx|mjs)$/.test(file)
    ? rewriteScript(file, text)
    : { out: rename(text), notes: [] };
  console.log(`${r.out !== text ? "write" : "same "} ${file}`);
  for (const n of r.notes) console.log(`    ${n}`);
  if (r.out !== text && !dryRun) fs.writeFileSync(file, r.out);
}
