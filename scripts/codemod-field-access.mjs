#!/usr/bin/env node
// Moves the access word of a field in front of its name (#8913).
//
//   note: string sensitive(pii) internal = ""
// becomes
//   internal note: string sensitive(pii) = ""
//
// It reads text, not a tree, so it runs before or after any other step of the
// pass, and it needs no grammar.  The shape it looks for, `name: <type> … word`
// with nothing but field flags between, is no TypeScript, JSON or prose, so a
// whole file is one text whatever its kind.  A place where the type or the word
// comes from outside the text is listed and left to a person.
//
// Usage:  node scripts/codemod-field-access.mjs [--dry-run] <file>…
// Prints `write <file>` or `same <file>` for each; exits 2 when it listed one.

import * as fs from "node:fs";
import { fileURLToPath } from "node:url";

const ACCESS = "immutable|managed|token|internal|secret";
const GAP = String.raw`(?:\s|//[^\n]*\n)*`;
/** `${…}` stands for a word of the model: one level of braces inside. */
const HOLE = String.raw`\$\{(?:[^{}]|\{[^{}]*\})*\}`;
const ARGS = String.raw`\((?:[^()]|\([^()]*\))*\)`;
const PRIMITIVE =
  "int|long|decimal|money|string|bool|date|datetime|guid|json|bytes|slot|action|none";
/** A declared type starts with a capital, which tells a field from prose. */
const ATOM = `(?:${HOLE}|(?:${PRIMITIVE})\\b|[A-Z]\\w*(?:\\.[A-Z]\\w*)?)(?:${ARGS})?`;
const SUFFIX = `(?:[ \\t]+(?:id|paged)\\b)?(?:\\[\\])?\\??`;
const TYPE = `${ATOM}${SUFFIX}(?:[ \\t]+or[ \\t]+${ATOM}${SUFFIX})*`;
const FLAG = `provenanced\\b|unchecked\\b|sensitive${GAP}${ARGS}(?:\\s+of\\s+\\w+)?`;
// The word is no field's access when it names the next field (`secret: string`).
// (`internal operation x()` is told from a field's word by layout, below.)
const WORD = `\\b(?:${ACCESS})\\b(?!\\s*:)(?!\\s+(?:of|spread)\\b)`;
const NEXT_MEMBER = /^(\s+)(?:operation\b|(?:[A-Za-z_$][\w$]*|\$\{[^}]*\})\s*:)/;
const FIELD = new RegExp(
  `(?<![\\w.$-]|\\b(?:${ACCESS})\\s)((?:${HOLE}|[A-Za-z_])(?:${HOLE}|\\w)*)(${GAP}:${GAP}${TYPE})((?:${GAP}(?:${FLAG}))*)(${GAP})(${WORD})((?:${GAP}(?:${FLAG}))*)`,
  "g",
);

/** Where a field of the old form starts, and where its word stands.  `report`
 *  hears of each place whose layout does not say which of two fields the word
 *  belongs to. */
function* oldFields(text, report = () => {}) {
  for (const m of text.matchAll(FIELD)) {
    const [all, name, type, before, gap, word, after] = m;
    // `a: T secret b: U` is one field's word in the old form and the other's in
    // the new.  The line break, or the wider gap, tells which.
    const next = after === "" ? NEXT_MEMBER.exec(text.slice(m.index + all.length))?.[1] : undefined;
    if (next !== undefined) {
      if (gap.includes("\n") || (!next.includes("\n") && gap.length > next.length)) continue;
      if (!next.includes("\n") && gap.length === next.length) report(m.index);
    }
    const at = m.index + name.length + type.length + before.length;
    yield { start: m.index, word, at, cut: gap + word };
  }
}

/** `text` with every access word in front of its field. */
export function moveFieldAccess(text, report) {
  let out = "";
  let last = 0;
  for (const f of oldFields(text, report)) {
    out += `${text.slice(last, f.start)}${f.word} ${text.slice(f.start, f.at)}`;
    last = f.at + f.cut.length;
  }
  return out + text.slice(last);
}

/** A field of the new form: its word, the field up to where the word stood. */
const NEW_FIELD = new RegExp(
  `(?<![\\w.$-])((?:${ACCESS})[ \\t]+)((?:${HOLE}|[A-Za-z_])(?:${HOLE}|\\w)*${GAP}:${GAP}${TYPE}(?:${GAP}(?:${FLAG}))*)`,
  "g",
);

/** One edit of a spelling, in the shape `scripts/rewrite/spellings.mjs` reads
 *  from `matchAll`: `cut` at `index` becomes `put`. */
const edit = (index, cut, put) => Object.assign([cut, ""], { index, put });
const spelling = (edits) => ({ re: { [Symbol.matchAll]: edits }, to: (m) => m.put });

/** The two spellings of a field, each read as the other, for a step that has to
 *  parse a file the pass has already rewritten or not yet.  The word is cut in
 *  one place and put in the other, so every other offset maps back exactly. */
export const FIELD_ACCESS_FORMS = {
  forth: spelling(function* (text) {
    for (const f of oldFields(text)) {
      yield edit(f.start, "", `${f.word} `);
      yield edit(f.at, f.cut, "");
    }
  }),
  back: spelling(function* (text) {
    for (const m of text.matchAll(NEW_FIELD)) {
      yield edit(m.index, m[1], "");
      yield edit(m.index + m[0].length, "", ` ${m[1].trim()}`);
    }
  }),
};

/** Whether the loaded grammar (its serialized text) reads the word in front. */
export function readsAccessInFront(grammar) {
  const tail = grammar.indexOf('"name": "PropertyTail"');
  const next = grammar.indexOf('"$type": "ParserRule"', tail);
  return tail >= 0 && !grammar.slice(tail, next).includes('"feature": "access"');
}

const WIDTH = 90;
const LONG = new RegExp(`^([ \\t]*)((?:${ACCESS}) \\w+: .*?)[ \\t]+((?:check|mask unless) .*)$`);

/** A line `moveFieldAccess` changed that is one long field: its `check` and its
 *  `mask unless` go on lines of their own, as the printer writes them. */
function breakLongFields(before, after) {
  const old = before.split("\n");
  const now = after.split("\n");
  if (old.length !== now.length) return after;
  return now
    .map((line, i) => {
      const m = line !== old[i] && line.trim().length > WIDTH && LONG.exec(line);
      if (!m || line.includes("//")) return line;
      const [, pad, field, rest] = m;
      const tails = rest.split(/[ \t]+(?=mask unless )/);
      return [`${pad}${field}`, ...tails.map((t) => `${pad}  ${t}`)].join("\n");
    })
    .join("\n");
}

/** What the step writes for `file`. */
export function rewrite(file, text, report) {
  const moved = moveFieldAccess(text, report);
  // Source in a TypeScript string keeps its lines.
  return /\.(ddd|txt|md)$/.test(file) ? breakLongFields(text, moved) : moved;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dry = args.includes("--dry-run");
  for (const file of args.filter((a) => !a.startsWith("--"))) {
    const text = fs.readFileSync(file, "utf8");
    const listed = [];
    const next = rewrite(file, text, (at) => listed.push(text.slice(0, at).split("\n").length));
    if (next !== text && !dry) fs.writeFileSync(file, next);
    console.log(`${next === text ? "same" : "write"} ${file}`);
    for (const line of listed) console.log(`    ${line}: read as the old form`);
    if (listed.length > 0) process.exitCode = 2;
  }
}
