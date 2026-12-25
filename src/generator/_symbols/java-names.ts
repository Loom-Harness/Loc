// ---------------------------------------------------------------------------
// Spelling the names an emitter invents — Java.
//
// A generated class mixes the names the model wrote with the ones an emitter
// needs beside them.  An emitter cannot see every model name in scope, so it
// writes its own under a reserved prefix, and this pass gives each the word a
// person would have written:
//
//   `__events`      a local, parameter or private field of one unit;
//   `_isManaged`    a member other units may call.
//
// The word is the stem after the prefix.  Two locals of one method that want
// the same word are told apart by a counter after an underscore
// (`__thrown__3`), which is dropped with the prefix.  A word is
// numbered (`events2`) only where it is taken: for a local, by a name its
// method reads; for a member, by any name of the model — one answer for the
// whole project, so a call always names the method that exists.
//
// Lexical, not a parse.  A string literal keeps its text, so a name a string
// also spells (a filter parameter) is not written under these prefixes.
// ---------------------------------------------------------------------------

import { escapeJavaIdent } from "../../util/naming.js";
import type { Spelling } from "./ts-locals.js";

interface Token {
  readonly name: string;
  readonly start: number;
  /** Index of the innermost open bracket holding the token, -1 at top level. */
  readonly group: number;
}

interface Group {
  readonly open: string;
  readonly start: number;
  readonly parent: number;
  end: number;
}

interface Scan {
  readonly tokens: readonly Token[];
  readonly groups: readonly Group[];
  /** The source with comments and literals blanked, offsets kept. */
  readonly code: string;
  readonly comments: readonly (readonly [number, number])[];
}

function scan(src: string): Scan {
  const tokens: Token[] = [];
  const groups: Group[] = [];
  const comments: [number, number][] = [];
  const stack: number[] = [];
  const code: string[] = [];
  let kept = 0;
  const blank = (from: number, to: number): void => {
    code.push(src.slice(kept, from), src.slice(from, to).replace(/[^\n]/g, " "));
    kept = to;
  };
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i]!;
    if (c === "/" && (src[i + 1] === "/" || src[i + 1] === "*")) {
      const close = src[i + 1] === "/" ? src.indexOf("\n", i) : src.indexOf("*/", i + 2) + 2;
      const end = close < i + 2 ? n : close;
      comments.push([i, end]);
      blank(i, end);
      i = end;
    } else if (c === '"' && src.startsWith('"""', i)) {
      let end = i + 3;
      while (end < n && !src.startsWith('"""', end)) end += src[end] === "\\" ? 2 : 1;
      blank(i, Math.min(end + 3, n));
      i = end + 3;
    } else if (c === '"' || c === "'") {
      let end = i + 1;
      while (end < n && src[end] !== c && src[end] !== "\n") end += src[end] === "\\" ? 2 : 1;
      blank(i, Math.min(end + 1, n));
      i = end + 1;
    } else if (c === "(" || c === "[" || c === "{") {
      groups.push({ open: c, start: i, end: n, parent: stack.at(-1) ?? -1 });
      stack.push(groups.length - 1);
      i++;
    } else if (c === ")" || c === "]" || c === "}") {
      const g = stack.pop();
      if (g !== undefined) groups[g]!.end = i;
      i++;
    } else if (/[A-Za-z_$]/.test(c)) {
      let end = i + 1;
      while (end < n && /[\w$]/.test(src[end]!)) end++;
      tokens.push({ name: src.slice(i, end), start: i, group: stack.at(-1) ?? -1 });
      i = end;
    } else if (/[0-9]/.test(c)) {
      i++;
      while (i < n && /[\w.]/.test(src[i]!)) i++;
    } else i++;
  }
  code.push(src.slice(kept));
  return { tokens, groups, code: code.join(""), comments };
}

const TYPE_HEADER = /\b(?:class|interface|enum|record)\s+[A-Za-z_$][\w$]*[^;=]*$/;

/** The members of every type the unit declares outside a method, as
 *  `[from, to)`: a method with its header and body, a field, or the header of
 *  a type.  A type nested in a type is walked in turn; a class a method body
 *  declares belongs to that method. */
function members(s: Scan): readonly (readonly [number, number])[] {
  const out: [number, number][] = [];
  const children = new Map<number, number[]>();
  for (const [i, g] of s.groups.entries()) {
    if (g.open === "{") children.set(g.parent, [...(children.get(g.parent) ?? []), i]);
  }
  const walk = (body: number, from: number, to: number): void => {
    let start = from;
    const cutAtSemicolons = (until: number): void => {
      let depth = 0;
      for (let i = start; i < until; i++) {
        const c = s.code[i]!;
        if (c === "(" || c === "[") depth++;
        else if (c === ")" || c === "]") depth--;
        else if (c === ";" && depth === 0) {
          out.push([start, i + 1]);
          start = i + 1;
        }
      }
    };
    for (const child of children.get(body) ?? []) {
      const g = s.groups[child]!;
      cutAtSemicolons(g.start);
      if (TYPE_HEADER.test(s.code.slice(start, g.start))) {
        out.push([start, g.start]);
        walk(child, g.start + 1, g.end);
      } else out.push([start, g.end + 1]);
      start = g.end + 1;
    }
    cutAtSemicolons(to);
    if (start < to) out.push([start, to]);
  };
  walk(-1, 0, s.code.length);
  return out;
}

/** The last character of code before `at` that is not white space. */
function before(s: Scan, at: number): string {
  let i = at - 1;
  while (i >= 0 && /\s/.test(s.code[i]!)) i--;
  return i < 0 ? "" : s.code[i]!;
}

/** True where `t` reads or declares a variable: not a member of something, a
 *  method, an annotation or an annotation's element. */
function isVariable(t: Token, s: Scan): boolean {
  const prev = before(s, t.start);
  if (prev === "." || prev === "@") return false;
  if (prev === ":" && s.code.slice(0, t.start).trimEnd().endsWith("::")) return false;
  const after = /^\s*(\(|=(?!=))?/.exec(s.code.slice(t.start + t.name.length))![1];
  if (after === "(") return false;
  if (after !== "=" || t.group < 0) return true;
  const g = s.groups[t.group]!;
  return !(
    g.open === "(" && /@[\w.$]+\s*$/.test(s.code.slice(Math.max(0, g.start - 120), g.start))
  );
}

const LOCAL = /^__[A-Za-z]\w*$/;
const MEMBER = /^_[a-z]\w*$/;

/** `word`, or the first numbered form of it that is free and no keyword. */
function free(word: string, taken: (name: string) => boolean): string {
  let name = word;
  for (let k = 2; taken(name) || escapeJavaIdent(name) !== name; k++) name = `${word}${k}`;
  return name;
}

/** The word for a stem the backends share and abbreviate. */
const WORDS: Readonly<Record<string, string>> = { lin: "lineage", prov: "ruleInputs" };

/** The word of a local's reserved spelling. */
function localWord(name: string): string {
  const stem = name.slice(2).replace(/_+\d+$/, "");
  return Object.hasOwn(WORDS, stem) ? WORDS[stem]! : stem;
}

/** Every member the emitters invented in `units`, to the word it is spelled
 *  with.  `authored` holds each name the model declares. */
export function javaMemberNames(
  units: Iterable<string>,
  authored: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const found = new Set<string>();
  for (const text of units) {
    if (!/\b_[a-z]/.test(text)) continue;
    for (const t of scan(text).tokens) {
      if (MEMBER.test(t.name) && !authored.has(t.name)) found.add(t.name);
    }
  }
  const words = new Map<string, string>();
  const given = new Set<string>();
  for (const name of [...found].sort()) {
    const word = free(name.slice(1), (n) => authored.has(n) || given.has(n));
    given.add(word);
    words.set(name, word);
  }
  return words;
}

export interface JavaNameOptions {
  /** The project's members, from {@link javaMemberNames}. */
  readonly members?: ReadonlyMap<string, string>;
  /** Names the model declares: a name of its own under a reserved prefix
   *  stays as written. */
  readonly authored?: ReadonlySet<string>;
  /** Words this unit has for a variable the emitters spell alike in every
   *  unit: the repository of `Order` calls its `aggregate` an `order`. */
  readonly variables?: Readonly<Record<string, string>>;
}

/** `src` with every name its emitter invented spelled as a word. */
export function spellJavaNames(src: string, opts: JavaNameOptions = {}): Spelling {
  const variables = opts.variables ?? {};
  const isLocal = (name: string): boolean =>
    (LOCAL.test(name) && !opts.authored?.has(name)) || Object.hasOwn(variables, name);
  const memberOf = (name: string): string | undefined => opts.members?.get(name);
  const s = scan(src);
  const edits: { start: number; end: number; text: string }[] = [];
  const edit = (start: number, name: string, text: string): void => {
    if (text !== name) edits.push({ start, end: start + name.length, text });
  };

  const isUse = (t: Token): boolean => isLocal(t.name) && isVariable(t, s);
  // What a token reads once the members are spelled.
  const reads = (t: Token): string => memberOf(t.name) ?? t.name;
  const wordOf = (name: string): string =>
    Object.hasOwn(variables, name) ? variables[name]! : localWord(name);

  const spans = members(s);
  const spanOf = new Map<Token, number>();
  let at = 0;
  for (const t of s.tokens) {
    while (at < spans.length - 1 && t.start >= spans[at]![1]) at++;
    if (spans[at] && t.start >= spans[at]![0]) spanOf.set(t, at);
  }

  // A reserved name a field declares is one name in the whole unit.
  const fields = new Map<string, string>();
  const unitWords = new Set<string>();
  for (const t of s.tokens) if (!isUse(t) && isVariable(t, s)) unitWords.add(reads(t));
  for (const t of s.tokens) {
    if (!isUse(t) || fields.has(t.name)) continue;
    const span = spanOf.get(t);
    if (span === undefined || s.code[spans[span]![1] - 1] !== ";") continue;
    if (t.group >= 0 && s.groups[t.group]!.open !== "{") continue;
    const word = free(wordOf(t.name), (n) => unitWords.has(n));
    unitWords.add(word);
    fields.set(t.name, word);
  }

  // Every other one is a local of the member that holds it.
  const bySpan = new Map<number, Token[]>();
  for (const t of s.tokens) {
    const span = spanOf.get(t);
    if (span === undefined || !isVariable(t, s)) continue;
    bySpan.set(span, [...(bySpan.get(span) ?? []), t]);
  }
  const locals = new Map<number, Map<string, string>>();
  for (const [span, tokens] of bySpan) {
    const taken = new Set(tokens.filter((t) => !isUse(t)).map(reads));
    for (const t of tokens) if (fields.has(t.name)) taken.add(fields.get(t.name)!);
    const words = new Map<string, string>();
    for (const t of tokens) {
      if (!isUse(t)) continue;
      let word = fields.get(t.name) ?? words.get(t.name);
      if (word === undefined) {
        word = free(wordOf(t.name), (n) => taken.has(n));
        taken.add(word);
        words.set(t.name, word);
      }
      edit(t.start, t.name, word);
    }
    locals.set(span, words);
  }
  for (const t of s.tokens) if (!isUse(t)) edit(t.start, t.name, reads(t));

  // A comment that names one of them follows it.
  for (const [from, to] of s.comments) {
    const span = spans.findIndex(([a, b]) => from >= a && from < b);
    for (const m of src.slice(from, to).matchAll(/(?<![\w$/])_{1,2}[A-Za-z]\w*/g)) {
      const word = fields.get(m[0]) ?? locals.get(span)?.get(m[0]) ?? memberOf(m[0]);
      if (word !== undefined) edit(from + m.index, m[0], word);
    }
  }

  // JPA names a mapped field in a string.
  for (const m of src.matchAll(/\bmappedBy = "(\w+)"/g)) {
    const word = memberOf(m[1]!);
    if (word !== undefined) edit(m.index + m[0].length - 1 - m[1]!.length, m[1]!, word);
  }

  edits.sort((a, b) => a.start - b.start);
  let text = "";
  let done = 0;
  for (const e of edits) {
    text += src.slice(done, e.start) + e.text;
    done = e.end;
  }
  return { reserved: src, text: text + src.slice(done), edits };
}

/** Every name declared anywhere in `model` (a plain IR value): the names a
 *  generated member must not take. */
export function authoredNames(model: unknown): ReadonlySet<string> {
  const names = new Set<string>();
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    if (value instanceof Map || value instanceof Set) {
      for (const v of value.values()) visit(v);
      return;
    }
    const name = (value as { name?: unknown }).name;
    if (typeof name === "string") names.add(name);
    for (const v of Object.values(value)) {
      if (typeof v === "object") visit(v);
    }
  };
  visit(model);
  return names;
}
