// ---------------------------------------------------------------------------
// Spelling the locals an emitter invents — Python.
//
// The Python half of `ts-locals.ts`: an emitter writes a local it needs beside
// the model's names under a reserved prefix (`__saved_version`), which no model
// name can take, and `respellPy` gives each such binding the word a person
// would have written, numbered (`saved_version2`) only where the scope already
// uses that word.
//
// Lexical, not a parse.  Python binds a statement's names for the whole
// function, a comprehension's for its brackets and a lambda's for its body, so
// a binding's scope is one of those three.  Only a binding the text declares is
// renamed: an attribute, a keyword argument, a string and a dunder keep their
// spelling.  The parts of an f-string between braces are code.
// ---------------------------------------------------------------------------

import { escapePythonIdent } from "../../util/naming.js";
import { CLOSE, OPEN } from "../_imports/symbol.js";
import type { Spelling } from "./ts-locals.js";

/** The word for a reserved local whose own stem is not one a person would
 *  choose.  A stem not listed is used as it stands. */
const WORDS: Readonly<Record<string, string>> = {
  agg: "aggregate",
  c: "column",
  cur: "current",
  d: "days",
  e: "item",
  ev: "event",
  f: "factor",
  i: "index",
  k: "key",
  lin: "lineage",
  m: "match",
  prov: "rule_inputs",
  q: "quotient",
  r: "row",
  rm: "removed",
  s: "text",
  t: "moment",
  u: "unit",
  v: "value",
  w: "writable",
  x: "item",
};

interface Token {
  readonly name: string;
  readonly start: number;
  /** Index of the innermost open bracket holding the token, -1 outside any. */
  readonly group: number;
}

interface Group {
  readonly open: string;
  readonly start: number;
  end: number;
  readonly parent: number;
}

interface Span {
  readonly from: number;
  readonly to: number;
}

interface Scan {
  readonly tokens: readonly Token[];
  readonly groups: readonly Group[];
  /** `src` with literals, comments and import markers blanked, offsets kept. */
  readonly code: string;
  readonly comments: readonly Span[];
  /** Offsets where a logical line starts, in order. */
  readonly lines: readonly number[];
  /** Every `def`, from its keyword to the end of its body. */
  readonly functions: readonly Span[];
}

const STRING_START = /^([rRbBuUfFtT]{0,2})("""|'''|"|')/;

/** Brackets, identifiers and logical lines of `src`. */
function scan(src: string): Scan {
  const tokens: Token[] = [];
  const groups: Group[] = [];
  const comments: Span[] = [];
  const lines: number[] = [0];
  const code = src.split("");
  const stack: number[] = [];
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k++) if (code[k] !== "\n") code[k] = " ";
  };
  let i = 0;
  const open = (char: string): void => {
    groups.push({ open: char, start: i, end: src.length, parent: stack.at(-1) ?? -1 });
    stack.push(groups.length - 1);
    i++;
  };
  const close = (): void => {
    const g = stack.pop();
    if (g !== undefined) groups[g]!.end = i;
    i++;
  };
  /** The rest of a string literal, from after its opening quote. */
  const string = (quote: string, formatted: boolean): void => {
    let from = i;
    while (i < src.length && !src.startsWith(quote, i)) {
      if (src[i] === "\\") i += 2;
      else if (formatted && (src.startsWith("{{", i) || src.startsWith("}}", i))) i += 2;
      else if (formatted && src[i] === "{") {
        blank(from, i);
        const depth = stack.length;
        open("{");
        while (i < src.length && !(src[i] === "}" && stack.length === depth + 1)) {
          // `!r` and a format spec end the expression.
          if (stack.length === depth + 1 && /^(?:![rsa]|:)/.test(src.slice(i, i + 2))) {
            const spec = i;
            while (i < src.length && src[i] !== "}") i++;
            blank(spec, i);
          } else step();
        }
        close();
        from = i;
      } else i++;
    }
    blank(from, Math.min(i, src.length));
    i += quote.length;
  };
  const step = (): void => {
    const c = src[i]!;
    const literal = /["'rRbBuUfFtT]/.test(c) ? STRING_START.exec(src.slice(i, i + 5)) : null;
    if (literal) {
      blank(i, i + literal[1]!.length);
      i += literal[0].length;
      string(literal[2]!, /[fFtT]/.test(literal[1]!));
    } else if (c === "#") {
      const end = src.indexOf("\n", i);
      const to = end < 0 ? src.length : end;
      comments.push({ from: i, to });
      blank(i, to);
      i = to;
    } else if (c === OPEN) {
      const to = src.indexOf(CLOSE, i) + 1;
      blank(i, to);
      i = to;
    } else if (c === "(" || c === "[" || c === "{") open(c);
    else if (c === ")" || c === "]" || c === "}") close();
    else if (/[A-Za-z_]/.test(c)) {
      const name = /^\w+/.exec(src.slice(i, i + 200))![0];
      tokens.push({ name, start: i, group: stack.at(-1) ?? -1 });
      i += name.length;
    } else if (/[0-9]/.test(c)) i += /^[\w.]+/.exec(src.slice(i, i + 200))![0].length;
    else {
      if (c === "\n" && stack.length === 0 && src[i - 1] !== "\\") lines.push(i + 1);
      i++;
    }
  };
  while (i < src.length) step();
  const text = code.join("");
  return { tokens, groups, code: text, comments, lines, functions: functionsOf(text, lines) };
}

function functionsOf(code: string, lines: readonly number[]): Span[] {
  const indents = lines.map((at) => /^[ \t]*(?=\S)/.exec(code.slice(at, at + 200))?.[0].length);
  return lines.flatMap((at, n) => {
    const def = /^[ \t]*(?:async[ \t]+)?def[ \t]/.exec(code.slice(at, at + 200));
    if (!def) return [];
    const next = indents.findIndex((d, k) => k > n && d !== undefined && d <= indents[n]!);
    return [{ from: at + def[0].length, to: next < 0 ? code.length : lines[next]! }];
  });
}

/** The nearest item of the ascending `starts` at or before `at`. */
function lastBefore(starts: readonly number[], at: number): number {
  let [low, high] = [0, starts.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (starts[mid]! <= at) low = mid + 1;
    else high = mid;
  }
  return starts[low - 1] ?? 0;
}

/** The parameter list `group` of a `def`. */
function isParameterList(s: Scan, group: number): boolean {
  const at = s.groups[group]!.start;
  return (
    s.groups[group]!.open === "(" &&
    /\bdef[ \t]+\w+[ \t]*(?:\[[^\]]*\])?$/.test(s.code.slice(Math.max(0, at - 200), at))
  );
}

/** Where a lambda whose keyword stands at `from` ends, in the bracket `group`. */
function lambdaEnd(s: Scan, from: number, group: number): { body: number; end: number } {
  const limit = group < 0 ? s.code.length : s.groups[group]!.end;
  let body = -1;
  let depth = 0;
  for (let i = from; i < limit; i++) {
    const c = s.code[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (depth > 0) continue;
    else if (c === ":" && body < 0) body = i;
    else if ((c === "," && body >= 0) || (c === "\n" && group < 0)) return { body, end: i };
  }
  return { body, end: limit };
}

const TARGETS = String.raw`(?:\*?[\w.]+[ \t]*,[ \t]*)*\*?`;
/** What stands on the logical line before an assignment's target. */
const BEFORE_TARGET = new RegExp(String.raw`^[ \t]*(?:[\w.]+[ \t]*=[ \t]*)*${TARGETS}$`);
const AFTER_TARGET =
  /^[ \t]*(?:,[ \t]*\*?[\w.]+[ \t]*)*,?[ \t]*(?:=(?!=)|:(?!=)|(?:[-+*/%&|^@]|\/\/|\*\*|<<|>>)=)/;
/** The targets of a `for`, before one of its names. */
const FOR_TARGET = new RegExp(
  String.raw`\bfor[ \t]+(?:\([ \t]*)*${TARGETS}(?:\([ \t]*${TARGETS})?$`,
);

/** The scope `t` declares its name in, or undefined when it only reads it. */
function declaredIn(t: Token, s: Scan): Span | undefined {
  const { code } = s;
  const before = code.slice(Math.max(0, t.start - 200), t.start);
  if (before.endsWith(".")) return undefined;
  const fn = s.functions
    .filter((f) => t.start >= f.from && t.start < f.to)
    .reduce<Span | undefined>((inner, f) => (inner && inner.from > f.from ? inner : f), undefined);
  const lambda = before.lastIndexOf("lambda");
  if (lambda >= 0 && /^lambda\b/.test(before.slice(lambda))) {
    const from = t.start - before.length + lambda;
    const { body, end } = lambdaEnd(s, from, t.group);
    if (body > t.start && /(?:\blambda[ \t]+|,[ \t]*)\*{0,2}$/.test(before))
      return { from, to: end };
  }
  const loop = FOR_TARGET.exec(before);
  if (loop) {
    // A comprehension keeps its names; a statement binds them in the function.
    let group = t.group;
    while (group >= 0 && s.groups[group]!.start > t.start - before.length + loop.index)
      group = s.groups[group]!.parent;
    return group < 0 ? fn : { from: s.groups[group]!.start, to: s.groups[group]!.end };
  }
  if (t.group >= 0 && isParameterList(s, t.group) && /[(,]\s*\*{0,2}$/.test(before)) return fn;
  const after = code.slice(t.start + t.name.length, t.start + t.name.length + 400);
  if (/^[ \t]*:=/.test(after) || /\bas[ \t]+$/.test(before)) return fn;
  if (/\bdef[ \t]+$/.test(before))
    // A nested function's name belongs to the function around it.
    return s.functions
      .filter((f) => t.start > f.from && t.start < f.to)
      .sort((a, b) => b.from - a.from)[0];
  if (t.group >= 0) return undefined;
  const line = code.slice(lastBefore(s.lines, t.start), t.start);
  return BEFORE_TARGET.test(line) && AFTER_TARGET.test(after) ? fn : undefined;
}

type Reading = "member" | "key" | "name";

/** How an occurrence that declares nothing stands in the text. */
function readingOf(t: Token, s: Scan): Reading {
  const before = s.code.slice(Math.max(0, t.start - 40), t.start);
  if (/(?:^|[^.])\.\s*$/.test(before)) return "member";
  const keyword =
    t.group >= 0 &&
    s.groups[t.group]!.open === "(" &&
    /[(,]\s*$/.test(before) &&
    /^\s*=(?!=)/.test(s.code.slice(t.start + t.name.length, t.start + t.name.length + 40));
  // A parameter with a default reads like a keyword argument.
  return keyword && declaredIn(t, s) === undefined ? "key" : "name";
}

interface Binding {
  readonly name: string;
  from: number;
  to: number;
  word: string;
}

/** The bindings of the names `wanted` picks.  Bindings of one name whose scopes
 *  meet are one binding: they shadow each other today and go on doing so. */
function bindingsOf(s: Scan, wanted: (name: string) => boolean): Binding[] {
  const out: Binding[] = [];
  for (const t of s.tokens) {
    if (!wanted(t.name)) continue;
    const scope = declaredIn(t, s);
    if (!scope) continue;
    const merged: Binding = { name: t.name, from: scope.from, to: scope.to, word: "" };
    for (let k = out.length - 1; k >= 0; k--) {
      const b = out[k]!;
      if (b.name !== t.name || b.from > merged.to || merged.from > b.to) continue;
      merged.from = Math.min(merged.from, b.from);
      merged.to = Math.max(merged.to, b.to);
      out.splice(k, 1);
    }
    out.push(merged);
  }
  return out.sort((a, b) => a.from - b.from);
}

/** A reserved local: two underscores before, none after. */
const RESERVED_LOCAL = /^__[A-Za-z]\w*(?<!_)$/;

function wordFor(name: string): string {
  // `__order__0`: named after something the model declares, so it is the word
  // already; the counter only keeps two of them apart until here.
  const declared = /^__([A-Za-z]\w*?)__\d+$/.exec(name);
  if (declared) return declared[1]!;
  const stem = name.slice(2).replace(/_?\d+(?=_|$)/g, "");
  return Object.hasOwn(WORDS, stem) ? WORDS[stem]! : stem;
}

/** Names bound at column 0 by an import, a `def` or a `class`: ruff refuses a
 *  loop variable that shadows an import. */
function moduleNames(s: Scan): Set<string> {
  const out = new Set<string>();
  for (const t of s.tokens) {
    const line = s.code.slice(lastBefore(s.lines, t.start), t.start);
    if (
      /^(?:from[ \t]+[\w.]+[ \t]+)?import\b/.test(line) ||
      /^(?:class|(?:async )?def)[ \t]+$/.test(line)
    )
      out.add(t.name);
  }
  return out;
}

const within = (at: number, b: Span): boolean => at >= b.from && at < b.to;

/** The binding an occurrence of `t` reads: the innermost one holding it. */
function ownerOf(t: Token, bindings: readonly Binding[]): Binding | undefined {
  return bindings.filter((b) => b.name === t.name && within(t.start, b)).at(-1);
}

/** `src` with every binding under the reserved prefix spelled as a word that is
 *  free where the binding is in scope, and the edits that did it. */
export function respellPy(src: string): Spelling {
  const unchanged: Spelling = { reserved: src, text: src, edits: [] };
  if (!/(?<!\w)__[A-Za-z]\w*(?<!_)(?!\w)/.test(src)) return unchanged;
  const s = scan(src);
  const bindings = bindingsOf(s, (name) => RESERVED_LOCAL.test(name));
  if (bindings.length === 0) return unchanged;
  const uses = new Map(s.tokens.map((t) => [t, readingOf(t, s)]));
  const atModule = moduleNames(s);
  const starts = s.tokens.map((t) => t.start);
  for (const [n, b] of bindings.entries()) {
    const taken = new Set(atModule);
    const first = starts.findIndex((at) => at >= b.from);
    for (let k = first; k >= 0 && k < s.tokens.length && starts[k]! < b.to; k++)
      if (uses.get(s.tokens[k]!) === "name") taken.add(s.tokens[k]!.name);
    for (const other of bindings.slice(0, n)) if (other.to > b.from) taken.add(other.word);
    const word = escapePythonIdent(wordFor(b.name));
    b.word = word;
    for (let k = 2; taken.has(b.word); k++) b.word = `${word}${k}`;
  }
  const edits: { start: number; end: number; text: string }[] = [];
  for (const t of s.tokens) {
    if (!RESERVED_LOCAL.test(t.name) || uses.get(t) !== "name") continue;
    const owner = ownerOf(t, bindings);
    if (!owner) continue;
    edits.push({ start: t.start, end: t.start + t.name.length, text: owner.word });
  }
  // A comment that names a local follows it.
  for (const { from, to } of s.comments)
    for (const m of src.slice(from, to).matchAll(/(?<![\w.])__[A-Za-z]\w*/g)) {
      const start = from + m.index;
      const owner = bindings.filter((b) => b.name === m[0] && within(start, b)).at(-1);
      if (owner) edits.push({ start, end: start + m[0].length, text: owner.word });
    }
  edits.sort((a, b) => a.start - b.start);
  let text = "";
  let at = 0;
  for (const e of edits) {
    text += src.slice(at, e.start) + e.text;
    at = e.end;
  }
  return { reserved: src, text: text + src.slice(at), edits };
}
