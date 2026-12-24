#!/usr/bin/env node
// Writes whose data a `sensitive(…)` field is (#7283): `sensitive(pii)` →
// `sensitive(pii) of this`, where the row can be about nobody else.
//
//   node scripts/codemod-sensitive-subject.mjs [--write | --check] [file.ddd …]
//
// `of this` is written only where there is one reading: the declaration the
// field stands in, and the aggregate around it for a contained part, hold no
// `X id` field.  Every other clause is LISTED, with the references it could
// name, for a person to decide: a wrong subject puts the wrong person in the
// audit trail.  A clause that already says `of …` is left alone, so a second run
// changes nothing.  Dry run by default; `--check` exits 1 when a clause is missing; with files named, only those are read.
//
// Swept by default: tracked `.ddd` sources and their `.txt` copies, `.ddd` text
// in string and template literals of `test/**/*.ts` and `web/**/*.ts`, and
// ```ddd fences of `*.md`.  The text is read by its braces, not parsed: a test's
// template with a `${…}` in it, or a fence that shows half a model, does not
// parse.  Text with no enclosing declaration is listed.

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const write = args.includes("--write");
const named = args.filter((a) => !a.startsWith("--"));

const CLAUSE = /\bsensitive\s*\(\s*[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*,?\s*\)(?!\s*of\b)/g;
const HOLDER =
  /\b(aggregate|entity|event|valueObject|projection|workflow|command|query|response|payload|error|capability)\s+(\w+|\$\{[^}]*\})[^{};]*$/;
const REFERENCE =
  /(?:^|[\n,{;]|\s{2})\s*([A-Za-z_]\w*)\s*:\s*(?:[A-Za-z_]\w*\.)?[A-Za-z_]\w*\s+id\b(?!\s*\[)/g;

/** `text` with comments, strings and interpolations blanked, offsets kept. */
const blank = (text) =>
  text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|\$\{[^}]*\}/g, (m) =>
    m.replace(/[^\n]/g, " "),
  );

/** The braces around `at`, innermost first: where each opens and closes. */
function blocks(code, at) {
  const out = [];
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (code[i] === "}") depth++;
    else if (code[i] === "{" && depth-- === 0) {
      let end = i + 1;
      for (let d = 1; end < code.length && d > 0; end++)
        d += code[end] === "{" ? 1 : code[end] === "}" ? -1 : 0;
      out.push({ open: i, end });
      depth = 0;
    }
  }
  return out;
}

/** The members of the block, without what its nested braces and its parameter
 *  lists hold. */
function own(code, { open, end }) {
  let depth = 0;
  return [...code.slice(open + 1, end - 1)]
    .map((c) => {
      if (c === "}" || c === ")") depth--;
      const kept = depth === 0 ? c : c === "\n" ? c : " ";
      if (c === "{" || c === "(") depth++;
      return kept;
    })
    .join("");
}

const references = (body) => [...`\n${body}`.matchAll(REFERENCE)].map((m) => m[1]);

/** What the clause at `at` could name, or undefined outside any declaration. */
function choices(code, at) {
  const found = blocks(code, at).map((b) => ({ b, m: HOLDER.exec(code.slice(0, b.open)) }));
  const i = found.findIndex((f) => f.m);
  if (i < 0) return undefined;
  const holder = found[i];
  const refs = references(own(code, holder.b));
  if (holder.m[1] !== "entity") return refs;
  const root = found.slice(i + 1).find((f) => f.m?.[1] === "aggregate");
  return root ? [...refs, ...references(own(code, root.b))] : undefined;
}

/** Tests whose subject is a clause that says nothing. */
const KEEP = new Set([
  "test/cli/codemod-sensitive-subject.test.ts",
  "test/language/parsing/reserved-field-name-widening.test.ts",
  "test/language/validation/sensitivity-subject.test.ts",
  "test/playground/system-builder/field-modifiers.test.ts",
  "test/system/diagnostic-firing-fixtures/loom.sensitive-subject-missing.ddd.txt",
]);
const files = (globs) =>
  execSync(`git ls-files ${globs.map((g) => `'${g}'`).join(" ")}`, { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !KEEP.has(f) && fs.existsSync(path.join(ROOT, f)));

/** The stretches of a file that hold `.ddd` text. */
function* units() {
  for (const f of named.length > 0 ? named : files(["*.ddd", "*.ddd.txt"])) {
    const text = fs.readFileSync(path.resolve(ROOT, f), "utf8");
    yield { file: f, text, from: 0, to: text.length };
  }
  if (named.length > 0) return;
  for (const f of files(["*.md"])) {
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const m of text.matchAll(/```ddd[^\n]*\n([\s\S]*?)```/g)) {
      const from = m.index + m[0].indexOf("\n") + 1;
      yield { file: f, text, from, to: from + m[1].length };
    }
  }
  for (const f of files(["test/**/*.ts", "web/src/**/*.ts", "web/test/**/*.ts"])) {
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    if (!text.includes("sensitive")) continue;
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
    const found = [];
    const visit = (n) => {
      if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n))
        found.push({ file: f, text, from: n.getStart(sf) + 1, to: n.end - 1 });
      else ts.forEachChild(n, visit);
    };
    visit(sf);
    yield* found;
  }
}

const edits = new Map();
const listed = [];
let total = 0;
for (const { file, text, from, to } of units()) {
  const code = blank(text.slice(from, to));
  for (const m of code.matchAll(CLAUSE)) {
    total++;
    const refs = choices(code, m.index);
    const line = text.slice(0, from + m.index).split("\n").length;
    if (refs?.length === 0) {
      const at = from + m.index + m[0].length;
      edits.set(file, [...(edits.get(file) ?? []), at]);
    } else {
      const why = refs ? `names ${[...new Set(refs)].join(", ")}` : "no declaration around it";
      listed.push(`${file}:${line}: ${why}`);
    }
  }
}
for (const [file, at] of write ? edits : []) {
  const p = path.resolve(ROOT, file);
  let text = fs.readFileSync(p, "utf8");
  for (const i of at.sort((a, b) => b - a)) text = `${text.slice(0, i)} of this${text.slice(i)}`;
  fs.writeFileSync(p, text);
}
const written = [...edits.values()].flat().length;
console.log(
  `${total} clause(s) without \`of\`: ${written} in ${edits.size} file(s) ${write ? "now say" : "would say"} \`of this\`, ${listed.length} need a person:`,
);
for (const l of listed) console.log(`  ${l}`);
if (args.includes("--check") && total > 0) process.exitCode = 1;
