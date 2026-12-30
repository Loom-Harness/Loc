#!/usr/bin/env node
// `&&`, `||` and `!` in Loom expressions become `and`, `or` and `not` (#8923):
//
//   requires !o.closed && (a || b)     requires not o.closed and (a or b)
//   when !a == b                       when (not a) == b
//
// `not` binds weaker than a comparison, so a `!` beside one gets parentheses.  The
// three symbols mean nothing else in a `.ddd` source, so the rewrite reads tokens and
// needs no parser: it works before and after the grammar change, on a whole model and
// on a fragment.  `!=`, strings, comments and the text of a template string stay; the
// `{holes}` of one are expressions, and so is code quoted in a comment.
//
//   .ddd, .ddd.txt    the whole text
//   .md               `ddd` fences, and inline code that reads as Loom
//   .ts, .tsx, .mjs   string and template literals that read as Loom; hand-written code
//                     is never touched, and a literal that may be either is listed
//   .corpus.json      code quoted in a title or a note
//
// Usage:  node scripts/codemod-word-operators.mjs [--dry-run] [<file>…]
//         without files: every tracked file, formatted afterwards, so a branch needs
//         one command before or after it merges `main`; a second run writes nothing
// Exit code 2 when something is listed.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const WORD = { "&&": "and", "||": "or", "!": "not" };
/** Operators that bind tighter than `not`. */
const TIGHT = /^(?:[=!<>]=|[<>+*/%]|-(?!>))/;
const OPEN = { "(": ")", "[": "]", "{": "}" };

/** Past white space and comments. */
const skipSpace = (s, i) => i + /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/.exec(s.slice(i))[0].length;

/** The end of the string that opens at `i` with `"`. */
function stringEnd(s, i) {
  let j = i + 1;
  while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
  return Math.min(j + 1, s.length);
}

/** The end of the bracket group that opens at `i`. */
function groupEnd(s, i) {
  const close = OPEN[s[i]];
  let j = i + 1;
  while (j < s.length && s[j] !== close)
    j = s[j] === '"' ? stringEnd(s, j) : s[j] in OPEN ? groupEnd(s, j) : j + 1;
  return Math.min(j + 1, s.length);
}

/** The end of the operand a `!` at `i - 1` negates: a name, a call, a group. */
function operandEnd(s, i) {
  let j = skipSpace(s, i);
  while (s[j] === "!") j = skipSpace(s, j + 1);
  if (s[j] === '"') j = stringEnd(s, j);
  else if (s[j] in OPEN) j = groupEnd(s, j);
  else while (j < s.length && /[\w$]/.test(s[j])) j++;
  for (;;) {
    if (s[j] === "(" || s[j] === "[") j = groupEnd(s, j);
    else {
      const next = /^\s*\??\.\s*\w+/.exec(s.slice(j, j + 200));
      if (!next) return j;
      j += next[0].length;
    }
  }
}

/** The edits (`[start, end, text]`) that spell the operators of `s` as words. */
function operatorEdits(s) {
  const edits = [];
  /** The last token before `i`, for the `a == !b` case. */
  let previous = "";
  const expression = (from, stop) => {
    let i = from;
    while (i < s.length) {
      const c = s[i];
      if (c === stop) return i;
      if (c === '"') {
        i = stringEnd(s, i);
        previous = '"';
      } else if (s.startsWith("//", i)) {
        const end = s.indexOf("\n", i);
        const stopAt = end < 0 ? s.length : end;
        quoted(i, stopAt);
        i = stopAt;
      } else if (s.startsWith("/*", i)) {
        const end = s.indexOf("*/", i + 2);
        const stopAt = end < 0 ? s.length : end + 2;
        quoted(i, stopAt);
        i = stopAt;
      } else if (c === "`") i = template(i + 1);
      else if (c === "{" && stop === "}") i = expression(i + 1, "}") + 1;
      else if (s.startsWith("&&", i) || s.startsWith("||", i)) {
        word(i, i + 2, WORD[s.slice(i, i + 2)]);
        i += 2;
        previous = "&&";
      } else if (c === "!" && s[i + 1] !== "=") {
        const end = operandEnd(s, i + 1);
        const beside = TIGHT.test(previous) || TIGHT.test(s.slice(skipSpace(s, end)));
        if (beside) {
          edits.push([i, i + 1, "(not "], [end, end, ")"]);
        } else word(i, i + 1, "not");
        i++;
        previous = "!";
      } else {
        const op = /^(?:[=!<>]=|:=|\+=|-=|=>|->|[<>+*/%-])/.exec(s.slice(i, i + 2))?.[0];
        if (op) previous = /^(?::=|\+=|-=|=>|->)$/.test(op) ? "" : op;
        else if (/\S/.test(c)) previous = c;
        i += op?.length ?? 1;
      }
    }
    return i;
  };
  const word = (start, end, w) => {
    const before = start > 0 && !/[\s([{]/.test(s[start - 1]) ? " " : "";
    const after = end < s.length && !/\s/.test(s[end]) ? " " : "";
    edits.push([start, end, before + w + after]);
  };
  /** A template string: its text stays, its holes are expressions. */
  const template = (from) => {
    let i = from;
    while (i < s.length && s[i] !== "`") {
      if (s[i] === "\\") i += 2;
      else if (s[i] === "{") i = expression(i + 1, "}") + 1;
      else i++;
    }
    return i + 1;
  };
  /** Code quoted in a comment. */
  const quoted = (from, to) => {
    for (const m of s.slice(from, to).matchAll(/`([^`\n]+)`/g))
      if (hasOperator(m[1]) && !CODE.test(m[1]))
        for (const [a, b, t] of operatorEdits(m[1]))
          edits.push([from + m.index + 1 + a, from + m.index + 1 + b, t]);
  };
  expression(0, undefined);
  return edits.sort((a, b) => a[0] - b[0]);
}

const apply = (s, edits) => {
  let out = "";
  let last = 0;
  for (const [a, b, t] of edits) {
    out += s.slice(last, a) + t;
    last = b;
  }
  return out + s.slice(last);
};

export const rewrite = (source) => apply(source, operatorEdits(source));

// ---------------------------------------------------------------------------
// Is a piece of text Loom?
// ---------------------------------------------------------------------------

const hasOperator = (s) => /&&|\|\||(?:^|[\s([{!])!(?=[\w$(!])/.test(s);
/** Marks of a language that is not Loom. */
const CODE =
  /===|!==|\bconst\b|\bawait [a-z]\w*\.|\bfunction\b[^:]*\)\s*\{|\bif \(|=> \{|;\s*$|;\n|\bdef(?:p|module)?\b|\bpublic\b|\bvar\b|\breturn \(|<\/|\{!|\bnpm\b|\bcd |\bgit\b|\bgenerate system\b|(?:^|(?:&&|\|\|) )(?:node|npx|curl|docker|mix|dotnet|rm|mkdir|test) |\?\.|\bsql`|\$\d|::|\b(?:select|SELECT)\b[^{]*\b(?:from|FROM)\b|information_schema|\bList\.|\buv run\b|\bisSystem\(\)|\bdbError\b|\brow\.tenant\b|\bUPDATE \w+/m;
/** A Loom declaration, or a clause whose expression follows. */
const LOOM =
  /\b(?:system|subdomain|context|aggregate|valueObject|entity|workflow|projection|domainService|criterion|retrieval|policy|capability|page|component|ui|deployable)\s+(?:[\w$]|\{)|\b(?:requires|precondition|invariant|when|where|filter|check|unless|if|emit|operation|derived|allow|deny|stamp|commandHandler|queryHandler)\s+\S|\bexists \w+ as\b|\bcurrentUser\./;

function rewriteScript(file, text, note) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const edits = [];
  const literal = (n) => {
    const from = n.getStart() + 1;
    let s = text.slice(from, n.end - 1);
    // A `${…}` is code: a name of the same length stands in for it.
    if (ts.isTemplateExpression(n))
      for (const span of n.templateSpans) {
        const a = span.getFullStart() - 2 - from;
        const b = span.literal.getStart() + 1 - from;
        s = s.slice(0, a) + "X".repeat(b - a) + s.slice(b);
      }
    // The host's escapes of the two quotes a Loom source uses.
    s = s.replace(/\\(["`])/g, " $1");
    if (!hasOperator(s)) return;
    const line = source.getLineAndCharacterOfPosition(n.getStart()).line + 1;
    // Only Loom assigns with `:=`, so `if (a && b) { c := d }` is no host code.
    if (CODE.test(s.replace(/\/\/.*/g, "").replace(/\bif \((?=.*:=)/g, "if"))) {
      if (/\b(?:system|context|aggregate)\s+[A-Z]\w*\s*(?:has|is|\{)/.test(s))
        note(line, "a model that also holds another language");
      return;
    }
    if (!LOOM.test(s)) return void note(line, `Loom or not? ${s.trim().slice(0, 80)}`);
    for (const [a, b, t] of operatorEdits(s)) edits.push([from + a, from + b, t]);
  };
  /** The title of a test, or the reason a census row gives: prose, not a model. */
  const prose = (n) =>
    (ts.isCallExpression(n.parent) &&
      n.parent.arguments[0] === n &&
      /^(?:it|test|describe)\b/.test(n.parent.expression.getText())) ||
    (ts.isPropertyAssignment(n.parent) &&
      /^(?:note|standing|deferred|reason|why)$/.test(n.parent.name.getText()));
  /** The fixture of the diagnostic that refuses the symbols. */
  const refused = (n) =>
    ts.isPropertyAssignment(n) && /loom\.removed-operator-symbol/.test(n.name.getText());
  const visit = (n) => {
    if (refused(n)) return;
    if ((ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) && !prose(n)) literal(n);
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(source, visit);
  return apply(
    text,
    edits.sort((a, b) => a[0] - b[0]),
  );
}

/** Every piece of code quoted in backticks that holds an operator. */
function inlineCode(text, take) {
  for (const m of text.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g))
    if (hasOperator(m[1])) take(m.index + 1, m[1]);
}

function rewriteQuotes(text) {
  const edits = [];
  inlineCode(text, (at, code) => {
    if (CODE.test(code) || !LOOM.test(code)) return;
    for (const [a, b, t] of operatorEdits(code)) edits.push([at + a, at + b, t]);
  });
  return apply(text, edits);
}

function rewriteMarkdown(text, note) {
  const line = (at) => text.slice(0, at).split("\n").length;
  const edits = [];
  const add = (from, s) => {
    for (const [a, b, t] of operatorEdits(s)) edits.push([from + a, from + b, t]);
  };
  const fences = [];
  for (const m of text.matchAll(/^([ \t]*)```([^\n]*)\n([\s\S]*?)^[ \t]*```/gm)) {
    fences.push([m.index, m.index + m[0].length]);
    const from = m.index + m[1].length + 3 + m[2].length + 1;
    if (/^ddd\b/.test(m[2])) add(from, m[3]);
    else if (hasOperator(m[3]) && /^(?:text)?$/.test(m[2].trim())) {
      if (LOOM.test(m[3]) && !CODE.test(m[3])) add(from, m[3]);
      else note(line(m.index), "a fence that may or may not be Loom");
    }
  }
  inlineCode(text, (at, code) => {
    if (fences.some(([a, b]) => at >= a && at < b)) return;
    if (LOOM.test(code) && !CODE.test(code)) add(at, code);
    else note(line(at), `Loom or not? ${code.slice(0, 80)}`);
  });
  return apply(
    text,
    edits.sort((a, b) => a[0] - b[0]),
  );
}

export function rewriteFile(file, text) {
  const notes = [];
  const note = (line, what) => notes.push(`${line}: ${what}`);
  const out = /\.ddd(?:\.txt)?$/.test(file)
    ? rewrite(text)
    : file.endsWith(".md")
      ? rewriteMarkdown(text, note)
      : file.endsWith(".corpus.json")
        ? rewriteQuotes(text)
        : rewriteScript(file, text, note);
  return { out, notes };
}

/** The compiler's own sources, generated baselines, printed IR and the rewrites themselves. */
const NEVER =
  /^src\/|^web\/src\/(?!examples)|^scripts\/|baseline-output|^packages\/|^kit\/|^experience_gathered|word-operators\.test|row-scope\.test/;
const tracked = () =>
  execFileSync("git", ["ls-files"], { encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\n")
    .filter((f) => /\.(?:ddd|ddd\.txt|md|tsx?|mjs|corpus\.json)$/.test(f) && !NEVER.test(f));

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const named = args.filter((a) => !a.startsWith("--"));
  const written = [];
  for (const file of named.length > 0 ? named : tracked()) {
    const text = fs.readFileSync(file, "utf8");
    if (!/&&|\|\||!/.test(text)) continue;
    const { out, notes } = rewriteFile(file, text);
    if (out !== text || notes.length > 0 || named.length > 0)
      console.log(`${out !== text ? "write" : "same "} ${file}`);
    for (const n of notes) console.log(`    ${n}`);
    if (notes.length > 0) process.exitCode = 2;
    if (out !== text && !dryRun) {
      fs.writeFileSync(file, out);
      written.push(file);
    }
  }
  const code = written.filter((f) => /\.(?:tsx?|mjs|json)$/.test(f));
  if (code.length > 0)
    execFileSync("npx", ["biome", "format", "--write", "--no-errors-on-unmatched", ...code], {
      stdio: ["ignore", "ignore", "inherit"],
    });
}
