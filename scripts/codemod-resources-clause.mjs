#!/usr/bin/env node
// Renames the deployable clause `dataSources:` to `resources:`, and the
// `loom.datasource-*` diagnostic codes to `loom.resource-*`.
//
//   deployable api { platform: node  dataSources: [st]  serves: none }
// becomes
//   deployable api { platform: node  resources: [st]  serves: none }
//
// The clause is renamed only where the nearest enclosing block is a
// `deployable` (or starts with `platform:`), or where the text is a fragment with no enclosing block (a test
// that patches one line of a model).  In TypeScript it reads string, template
// and regular-expression literals only, so a `dataSources` property of the
// compiler's own objects stays.  In a comment and in Markdown prose the word
// with its colon is the clause.  Whatever it leaves is listed, and the exit
// code is 2.
//
// Usage:  node scripts/codemod-resources-clause.mjs [--dry-run] <file>…

import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const CLAUSE = /\bdataSources(?=\\?\s*:)/g;
// Prose also names it bare, in code marks.
const IN_PROSE = /\bdataSources(?=\s*:|`)/g;
const CODE = /\bloom\.datasource-/g;

/** The offsets of the clause keyword in Loom text, and those it leaves. */
function clauses(text) {
  const hits = [];
  const left = [];
  const blocks = []; // what opened each enclosing `{`: "deployable" or "other"
  let head = ""; // the text since the last brace or clause, to name the next `{`
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (text.startsWith("//", i)) {
      const nl = text.indexOf("\n", i);
      const end = nl < 0 ? text.length : nl;
      for (const m of text.slice(i, end).matchAll(CLAUSE)) hits.push(i + m.index);
      i = end;
      continue;
    }
    if (c === '"') {
      // A Loom string never spans a line; an unpaired quote is one of the host's.
      const end = /^"(?:[^"\\\n]|\\.)*"/.exec(text.slice(i, i + 4000))?.[0].length ?? 1;
      head += " ";
      i += end;
      continue;
    }
    if (c === "{") {
      const deployable =
        /\bdeployable\s+\S+(?:\s+\w+)*\s*$/.test(head) ||
        /^\{\s*platform\s*:/.test(text.slice(i, i + 200));
      blocks.push(deployable ? "deployable" : "other");
      head = "";
    } else if (c === "}") {
      blocks.pop();
      head = "";
    } else {
      const word = /^[A-Za-z_]\w*/.exec(text.slice(i, i + 80))?.[0];
      if (word) {
        if (word === "dataSources" && /^\\?\s*:/.test(text.slice(i + word.length)))
          (blocks.length === 0 || blocks.at(-1) === "deployable" ? hits : left).push(i);
        head += word;
        i += word.length;
        continue;
      }
      head += c;
    }
    i++;
  }
  return { hits, left };
}

/** The Loom text of a TypeScript file: every literal, and every comment.  An
 *  interpolation is blanked, so a template is read as one piece. */
function pieces(file, text) {
  const out = [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const add = (from, to, holes = []) => {
    let t = text.slice(from, to);
    for (const [a, b] of holes) t = t.slice(0, a - from) + "_".repeat(b - a) + t.slice(b - from);
    out.push({ from, text: t });
  };
  const visit = (n) => {
    if (ts.isTemplateExpression(n)) {
      add(
        n.getStart() + 1,
        n.end - 1,
        n.templateSpans.map((s) => [s.expression.getFullStart() - 2, s.literal.getStart() + 1]),
      );
    } else if (ts.isStringLiteralLike(n) || ts.isRegularExpressionLiteral(n)) {
      add(n.getStart() + 1, n.end - 1);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const COMMENTS = /^\s*(?:\/\/|\*|\/\*).*$|\s\/\/ .*$/gm;

/** `text` of `file` with the clause and the codes renamed. */
export function renameResourcesClause(file, text, report = () => {}) {
  const at = new Set();
  const line = (i) => text.slice(0, i).split("\n").length;
  const take = (from, piece) => {
    const { hits, left } = clauses(piece);
    for (const h of hits) at.add(from + h);
    for (const l of left) report(`${line(from + l)}: 'dataSources:' outside a deployable`);
  };
  if (/\.(ts|tsx|mts|mjs|js)$/.test(file)) {
    for (const p of pieces(file, text)) take(p.from, p.text);
    for (const c of text.matchAll(COMMENTS))
      for (const m of c[0].matchAll(CLAUSE)) at.add(c.index + m.index);
  } else if (/\.ddd(\.txt)?$/.test(file)) {
    take(0, text);
  } else {
    for (const m of text.matchAll(IN_PROSE)) at.add(m.index);
  }
  let out = text;
  for (const i of [...at].sort((a, b) => b - a))
    out = `${out.slice(0, i)}resources${out.slice(i + "dataSources".length)}`;
  return out.replace(CODE, "loom.resource-");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dry = args.includes("--dry-run");
  let changed = 0;
  let listed = 0;
  for (const file of args.filter((a) => !a.startsWith("--"))) {
    const text = fs.readFileSync(file, "utf8");
    if (!/dataSources|loom\.datasource-/.test(text)) continue;
    const next = renameResourcesClause(file, text, (what) => {
      listed++;
      console.log(`${file}:${what}`);
    });
    if (next === text) continue;
    changed++;
    if (!dry) fs.writeFileSync(file, next);
  }
  console.log(`${changed} file(s) changed, ${listed} place(s) left`);
  if (listed > 0) process.exitCode = 2;
}
