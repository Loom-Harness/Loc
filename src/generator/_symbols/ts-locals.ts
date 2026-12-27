// ---------------------------------------------------------------------------
// Spelling the locals an emitter invents — TypeScript.
//
// A generated body mixes two kinds of name: the ones the model wrote
// (`let result = …`, a parameter called `page`) and the ones an emitter needs
// beside them.  An emitter cannot see every model name in scope, so it writes
// its own under a reserved prefix — `__deferred`, `__expected` — which no
// model name can take.  That prefix is a note to this pass, not a name for a
// reader: `spellLocals` gives each such binding the word a person would have
// written, numbered (`result2`) only where the scope already uses that word.
//
// Lexical, not a parse: the generator runs in the browser, where the
// TypeScript compiler is not available.  Only a binding the text declares is
// renamed, so a member (`event.__eventId`), an object key, a string and an
// ambient (`__dirname`) keep their spelling.
// ---------------------------------------------------------------------------

import { escapeTsIdent } from "../../util/naming.js";

/** The word for a reserved local whose own stem is not one a person would
 *  choose.  A stem not listed is used as it stands (`__rollback` → `rollback`);
 *  a trailing counter is dropped first (`__auditBefore0` → `auditBefore`). */
const WORDS: Readonly<Record<string, string>> = {
  acc: "total",
  add: "added",
  arm: "variant",
  auditActor: "actor",
  auditCtx: "auditContext",
  base: "compareBy",
  body: "requestBody",
  cc: "concurrency",
  cmp: "compare",
  cmpKey: "compareKey",
  cmps: "comparators",
  cur: "current",
  currentUser: "caller",
  db: "txDb",
  deferred: "deferredEvents",
  delete: "remove",
  detail: "detailPage",
  e: "item",
  em: "entityManager",
  ev: "event",
  expected: "expectedVersion",
  f: "field",
  given: "connection",
  histUser: "viewer",
  hit: "cached",
  i: "index",
  input: "textInput",
  l: "left",
  lin: "lineage",
  list: "listPage",
  loomRow: "record",
  loaded: "existing",
  maskUser: "viewer",
  new: "newPage",
  num: "toNumber",
  o: "option",
  op: "operation",
  opt: "option",
  out: "answer",
  prov: "ruleInputs",
  q: "needle",
  qs: "withQuery",
  query: "queryParams",
  r: "right",
  response: "result",
  ret: "returned",
  rm: "removed",
  scope: "cacheScope",
  sel: "select",
  sendBase: "sendKeyBase",
  stream: "history",
  union: "outcome",
  v: "value",
  x: "item",
  xs: "items",
};

/** Locals whose inner binding keeps the word of the outer one: a transaction hands its
 *  body the `work` to use, and shadowing puts the outer one out of reach. */
const SHADOWS: ReadonlySet<string> = new Set(["__work"]);

interface Token {
  readonly name: string;
  readonly start: number;
  /** Index of the innermost open bracket holding the token, -1 at top level. */
  readonly group: number;
}

interface Group {
  readonly open: string;
  readonly start: number;
  end: number;
  readonly parent: number;
}

interface Scan {
  readonly tokens: readonly Token[];
  readonly groups: readonly Group[];
  /** `src` with literals and comments blanked by spaces, offsets kept. */
  readonly code: string;
  /** `[from, to)` of each comment. */
  readonly comments: readonly (readonly [number, number])[];
}

/** Characters after which a `/` opens a regex literal, not a division. */
const REGEX_AFTER = /(?:^|[(,=:[!&|?{};+]|\breturn)\s*$/;

/** An import marker or slot (`_imports/`) that is still to be resolved.  The
 *  module path it holds is text, not code. */
const MARKER_OPEN = /[\uE000\uE002\uE004]/;

/** Past the closing mark, the code point after the one at `from`. */
function markerEnd(src: string, from: number): number {
  const close = src.indexOf(String.fromCharCode(src.charCodeAt(from) + 1), from);
  return close < 0 ? src.length : close + 1;
}

/** Bracket structure and identifiers of `src`, literals and comments skipped;
 *  the `${…}` parts of a template are code. */
function scan(src: string): Scan {
  const tokens: Token[] = [];
  const groups: Group[] = [];
  const code = src.split("");
  const comments: [number, number][] = [];
  const stack: number[] = [];
  /** Groups opened by a template's `${`. */
  const templates = new Set<number>();
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k++) if (code[k] !== "\n") code[k] = " ";
  };
  const open = (char: string, start: number): number => {
    groups.push({ open: char, start, end: src.length, parent: stack.at(-1) ?? -1 });
    stack.push(groups.length - 1);
    return groups.length - 1;
  };
  let i = 0;
  /** Template text from `i` to its closing backtick or next `${`. */
  const templateText = (): void => {
    const from = i;
    while (i < src.length) {
      if (src[i] === "\\") i += 2;
      else if (src[i] === "`") {
        blank(from, i);
        i++;
        return;
      } else if (src[i] === "$" && src[i + 1] === "{") {
        blank(from, i + 1);
        templates.add(open("${", i + 1));
        i += 2;
        return;
      } else i++;
    }
    blank(from, src.length);
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === "/" && (src[i + 1] === "/" || src[i + 1] === "*")) {
      const close = src[i + 1] === "/" ? src.indexOf("\n", i) : src.indexOf("*/", i + 2) + 2;
      const end = close < i + 2 ? src.length : close;
      comments.push([i, end]);
      blank(i, end);
      i = end;
    } else if (c === "'" && /\w/.test(src[i - 1] ?? "")) {
      // The apostrophe of a word in JSX text (`don't`).
      i++;
    } else if (c === '"' || c === "'") {
      let end = i + 1;
      while (end < src.length && src[end] !== c && src[end] !== "\n")
        end += src[end] === "\\" ? 2 : 1;
      blank(i + 1, end);
      i = end + 1;
    } else if (c === "`") {
      i++;
      templateText();
    } else if (c === "/" && src[i + 1] === ">" && code[i - 1] !== "(") {
      // The end of a self-closing tag.
      i += 2;
    } else if (c === "/" && REGEX_AFTER.test(code.slice(Math.max(0, i - 40), i).join(""))) {
      let end = i + 1;
      let inClass = false;
      while (end < src.length && src[end] !== "\n" && (inClass || src[end] !== "/")) {
        if (src[end] === "[") inClass = true;
        else if (src[end] === "]") inClass = false;
        end += src[end] === "\\" ? 2 : 1;
      }
      blank(i + 1, end);
      i = end + 1;
    } else if (MARKER_OPEN.test(c)) {
      // It stands for one word, a type's name for example.
      const end = markerEnd(src, i);
      code.fill("_", i, end);
      i = end;
    } else if (c === "(" || c === "[" || c === "{") {
      open(c, i);
      i++;
    } else if (c === ")" || c === "]" || c === "}") {
      const g = stack.pop();
      if (g !== undefined) groups[g]!.end = i;
      i++;
      if (g !== undefined && templates.has(g)) templateText();
    } else if (/[A-Za-z_$]/.test(c)) {
      const name = /^[\w$]+/.exec(src.slice(i, i + 200))![0];
      tokens.push({ name, start: i, group: stack.at(-1) ?? -1 });
      i += name.length;
    } else if (/[0-9]/.test(c)) {
      i += /^[\w.]+/.exec(src.slice(i, i + 200))![0].length;
    } else i++;
  }
  return { tokens, groups, code: code.join(""), comments };
}

/** What stands before the `{` of an object, a destructuring pattern or an
 *  object type.  `={` without a space is a JSX attribute. */
const OBJECT_AFTER =
  /(?:[(,:[?&|<{;!]|=>|=\s|\.\.\.|\b(?:as|const|extends|import|export|let|return|satisfies|type|var)\s)\s*$|^\s*$/;

type Use = "member" | "key" | "shorthand" | "name";

/** How `t` stands in the text: only a `name` or a `shorthand` reads a
 *  binding. */
function readingOf(t: Token, s: Scan): Use {
  const before = s.code.slice(Math.max(0, t.start - 60), t.start).trimEnd();
  if (before.endsWith(".") && !before.endsWith("...")) return "member";
  // The tag in `<option>` names an element.
  if (/(?:^|[^\w$])<\/?$/.test(before) && /^[a-z]/.test(t.name)) return "member";
  // A JSX attribute: `value={…}`, written without spaces.
  if (/^=["{]/.test(s.code.slice(t.start + t.name.length, t.start + t.name.length + 2)))
    return "key";
  if (t.group < 0 || s.groups[t.group]!.open !== "{") return "name";
  // `attribute={x}`, `<Tag>{x}</Tag>` and `text {x}` hold an expression; an
  // object or a pattern opens after an operator or one of a few keywords.
  const opener = s.groups[t.group]!.start;
  if (!OBJECT_AFTER.test(s.code.slice(Math.max(0, opener - 40), opener))) return "name";
  const after = /^\s*(\??:|[,}])?/.exec(
    s.code.slice(t.start + t.name.length, t.start + t.name.length + 60),
  )![1];
  if (after === undefined || !/(?:[{,;]|\breadonly)$/.test(before)) return "name";
  return after.endsWith(":") ? "key" : "shorthand";
}

/** The end of the expression or statement that starts at `from`, inside the
 *  bracket `group`. */
function phraseEnd(s: Scan, from: number, group: number, stop: RegExp): number {
  const limit = group < 0 ? s.code.length : s.groups[group]!.end;
  let depth = 0;
  for (let i = from; i < limit; i++) {
    const c = s.code[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (depth === 0 && stop.test(c)) return i;
  }
  return limit;
}

/** The end of the block that opens at or after `from`, or of the phrase there
 *  when no block opens. */
function bodyEnd(s: Scan, from: number, group: number, stop: RegExp): number {
  const at = from + /^\s*/.exec(s.code.slice(from))![0].length;
  if (s.code[at] !== "{") return phraseEnd(s, at, group, stop);
  return s.groups.find((g) => g.start === at)!.end;
}

/** Where a parameter list closing at `close` starts its function's body, or
 *  -1 when the brackets are not a parameter list. */
function parameterBody(s: Scan, group: number): number {
  const g = s.groups[group]!;
  if (/\b(?:if|while|for|switch|with)\s*$/.test(s.code.slice(Math.max(0, g.start - 12), g.start)))
    return -1;
  const rest = s.code.slice(g.end + 1);
  const direct = /^\s*(=>|\{)/.exec(rest);
  if (direct) return g.end + 1 + direct[0].length - (direct[1] === "{" ? 1 : 0);
  if (!/^\s*:/.test(rest)) return -1;
  // A return type runs to the `=>` or the `{` of the body.  Its own object
  // types follow a `:`, `|`, `&`, `<` or `,`; the body follows a finished type.
  let depth = 0;
  for (let i = g.end + 1 + rest.indexOf(":") + 1; i < s.code.length; i++) {
    const c = s.code[i]!;
    if (depth === 0 && c === "=" && s.code[i + 1] === ">") return i + 2;
    if (depth === 0 && c === "{" && /[\w>\])}]\s*$/.test(s.code.slice(Math.max(0, i - 40), i)))
      return i;
    if ("([{".includes(c) || c === "<") depth++;
    else if (c === ">" && s.code[i - 1] === "=") continue;
    else if (")]}".includes(c) || c === ">") depth--;
    if (depth < 0 || (depth === 0 && c === ";")) return -1;
  }
  return -1;
}

interface Scope {
  readonly from: number;
  readonly to: number;
}

/** Where the scope of the block `group` starts: a function's body shares it
 *  with the parameter list, read there or not. */
function functionStart(s: Scan, group: number): number {
  const { start, parent, open } = s.groups[group]!;
  if (open !== "{") return start;
  // The parameter list is a near sibling: only the groups of a return type
  // stand between it and the body.
  for (let i = group - 1, near = 0; i > parent && near < 12; i--) {
    const g = s.groups[i]!;
    if (g.parent !== parent) continue;
    near++;
    if (g.open === "(" && parameterBody(s, i) === start) return g.start;
  }
  return start;
}

/** The scope `t` declares its name in, or undefined when it only reads it. */
function declaredIn(t: Token, s: Scan): Scope | undefined {
  const before = s.code.slice(Math.max(0, t.start - 60), t.start);
  const enclosing = (group: number): Scope =>
    group < 0
      ? { from: 0, to: s.code.length }
      : { from: functionStart(s, group), to: s.groups[group]!.end };
  if (/\bexport\s+(?:async\s+)?(?:const|let|function|type|interface)\s+$/.test(before))
    return undefined;
  if (/\b(?:function|type|interface)\s+$/.test(before)) return enclosing(t.group);
  // `const x`, and `const { x, y }` / `const [x]`: the bracket is the pattern.
  let holder = t.group;
  let declared = /\b(?:const|let|var)\s+$/.test(before);
  if (!declared && holder >= 0) {
    const g = s.groups[holder]!;
    if (
      g.open !== "(" &&
      /\b(?:const|let|var)\s+$/.test(s.code.slice(Math.max(0, g.start - 12), g.start))
    ) {
      declared = true;
      holder = g.parent;
    }
  }
  if (declared) {
    const g = holder < 0 ? undefined : s.groups[holder]!;
    if (g?.open !== "(") return enclosing(holder);
    // `for (const x of xs) …`
    return { from: g.start, to: bodyEnd(s, g.end + 1, g.parent, /;/) };
  }
  // A parameter: directly in the list, or in a pattern that is.
  let list = t.group;
  let from = t.start;
  if (list >= 0 && s.groups[list]!.open === "{" && readingOf(t, s) !== "name") {
    from = s.groups[list]!.start;
    list = s.groups[list]!.parent;
  }
  if (list < 0 || s.groups[list]!.open !== "(") return undefined;
  if (!/[(,]\s*(?:\.\.\.)?$/.test(s.code.slice(Math.max(0, from - 60), from))) return undefined;
  const body = parameterBody(s, list);
  if (body < 0) return undefined;
  return { from: s.groups[list]!.start, to: bodyEnd(s, body, s.groups[list]!.parent, /[,;]/) };
}

// An author's binding that wears a name an emitter also writes by hand — `db`,
// `events` — is emitted as `authorLocal(name)`.  `spellLocals` settles it: the
// name itself where its scope holds no other use of the word, numbered
// (`events2`) where the emitter's own parameter, local or import is read there.
// The emitter's side keeps its name, so no emitter has to know which names the
// model wrote.

/** The number that marks an author's binding apart from an emitter's counter. */
const AUTHOR = 99;
const AUTHOR_LOCAL = new RegExp(`__([A-Za-z]\\w*?)__${AUTHOR}`, "g");

/** The reserved spelling of an author's binding called `name`. */
export const authorLocal = (name: string): string => `__${name}__${AUTHOR}`;

/** `text` with each author's spelling read as the name the model wrote. */
const authored = (text: string): string => text.replace(AUTHOR_LOCAL, "$1");

/** A name the build tool substitutes (`__APP_BASENAME__`) is not one. */
export const RESERVED_LOCAL = /^_{2,}[A-Za-z]\w*(?<!_)$/;

/** The word for a reserved name, before any clash is settled. */
export function wordFor(name: string): string {
  // `__orderLine__0`: named after something the model declares, so it is the
  // word already; the counter only tells two of them apart until here.
  const declared = /^_+([A-Za-z]\w*?)__\d+(\w*)$/.exec(name);
  if (declared) return `${declared[1]}${declared[2]}`;
  const stem = name.replace(/^_+/, "").replace(/_?\d+(?=_|$)/, "");
  if (/^[A-Z]/.test(stem)) return stem;
  const camel = stem.replace(/_+([a-z])/gi, (_, c: string) => c.toUpperCase());
  return Object.hasOwn(WORDS, camel) ? WORDS[camel]! : camel;
}

/** Index of the first token at or after offset `at`. */
function firstAt(tokens: readonly Token[], at: number): number {
  let [low, high] = [0, tokens.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (tokens[mid]!.start < at) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Every name `code` binds or reads, apart from members and object keys. */
export function namesRead(code: string): string[] {
  const s = scan(code);
  return s.tokens.filter((t) => ["name", "shorthand"].includes(readingOf(t, s))).map((t) => t.name);
}

/** The names of `sites` that a function binds itself around their site: an
 *  import read there would read the local instead. */
export function shadowedNames(
  src: string,
  sites: readonly { readonly name: string; readonly at: number }[],
): Set<string> {
  const out = new Set<string>();
  if (sites.length === 0) return out;
  const s = scan(src);
  const names = new Set(sites.map((site) => site.name));
  for (const t of s.tokens) {
    if (!names.has(t.name) || out.has(t.name)) continue;
    const use = readingOf(t, s);
    const scope = use === "member" || use === "key" ? undefined : declaredIn(t, s);
    if (scope && sites.some((x) => x.name === t.name && x.at >= scope.from && x.at <= scope.to))
      out.add(t.name);
  }
  return out;
}

/** `src` with every binding under the reserved prefix spelled as a word that
 *  is free where the binding is in scope. */
export function spellLocals(src: string): string {
  return respell(src).text;
}

/** A module after its locals were spelled, and where it changed. */
export interface Spelling {
  /** The text the emitter wrote. */
  readonly reserved: string;
  readonly text: string;
  /** Replaced ranges of `reserved`, in order.  None spans or adds a line. */
  readonly edits: readonly Edit[];
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** Where the character at `offset` of `reserved` stands in `text`. */
export function spelledOffset(spelling: Spelling, offset: number): number {
  let shift = 0;
  for (const e of spelling.edits) {
    if (e.end > offset) break;
    shift += e.text.length - (e.end - e.start);
  }
  return offset + shift;
}

/** `spellLocals`, with the edits it made. */
export function respell(src: string): Spelling {
  if (!/\b_{2,}[A-Za-z]/.test(src)) return { reserved: src, text: src, edits: [] };
  const s = scan(src);
  const uses = new Map<Token, Use>();
  const use = (t: Token): Use => {
    const known = uses.get(t);
    if (known !== undefined) return known;
    const found = readingOf(t, s);
    uses.set(t, found);
    return found;
  };
  const reserved = s.tokens.filter((t) => RESERVED_LOCAL.test(t.name) && use(t) !== "member");
  const declarations = reserved.flatMap((t) => {
    if (use(t) === "key") return [];
    const scope = declaredIn(t, s);
    return scope ? [{ name: t.name, scope, word: "" }] : [];
  });
  const inside = (at: number, scope: Scope): boolean => at >= scope.from && at <= scope.to;
  // The model's names are settled first, so an emitter's temporary of the same
  // word is the one that is numbered.
  const authorsFirst = [...declarations].sort(
    (a, b) => Number(authored(b.name) !== b.name) - Number(authored(a.name) !== a.name),
  );
  for (const [n, d] of authorsFirst.entries()) {
    const outer = authorsFirst
      .slice(0, n)
      .find((o) => SHADOWS.has(d.name) && o.name === d.name && inside(d.scope.from, o.scope));
    if (outer) {
      d.word = outer.word;
      continue;
    }
    const taken = new Set<string>();
    for (
      let i = firstAt(s.tokens, d.scope.from);
      s.tokens[i] && s.tokens[i]!.start <= d.scope.to;
      i++
    )
      if (use(s.tokens[i]!) === "name" || use(s.tokens[i]!) === "shorthand")
        taken.add(s.tokens[i]!.name);
    for (const other of authorsFirst.slice(0, n))
      if (inside(other.scope.from, d.scope) || inside(d.scope.from, other.scope))
        taken.add(other.word);
    const word = wordFor(d.name);
    d.word = word;
    for (let k = 2; taken.has(d.word) || escapeTsIdent(d.word) !== d.word; k++)
      d.word = `${word}${k}`;
  }
  const edits: Edit[] = [];
  for (const t of reserved) {
    if (use(t) === "key") continue;
    // The innermost declaration of the name that holds this occurrence.
    const owner = declarations
      .filter((d) => d.name === t.name && inside(t.start, d.scope))
      .sort((a, b) => b.scope.from - a.scope.from)[0];
    if (!owner) continue;
    // `{ x }` reads the binding under the key the model wrote.
    const key = authored(t.name);
    const text =
      use(t) !== "shorthand" || key === owner.word ? owner.word : `${key}: ${owner.word}`;
    edits.push({ start: t.start, end: t.start + t.name.length, text });
  }
  // A comment that names a local follows it.
  for (const [from, to] of s.comments)
    for (const m of src.slice(from, to).matchAll(/(?<![\w.$])_{2,}[A-Za-z]\w*/g)) {
      const owner = declarations.find((d) => d.name === m[0]);
      if (!owner) continue;
      const start = from + m.index;
      edits.push({ start, end: start + m[0].length, text: owner.word });
    }
  // What no declaration in the module owns is read under the name as written:
  // a key or a member, a string, and a binding another emitter declares plain.
  const edited = new Set(edits.map((e) => e.start));
  for (const m of src.matchAll(AUTHOR_LOCAL))
    if (!edited.has(m.index))
      edits.push({ start: m.index, end: m.index + m[0].length, text: m[1]! });
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const e of edits) {
    out += src.slice(at, e.start) + e.text;
    at = e.end;
  }
  return { reserved: src, text: out + src.slice(at), edits };
}

/** `src` with each binding named in `words` under the reserved spelling of its
 *  word, for `spellLocals` to settle: the emitters write `aggregate` in every
 *  repository, and the file says `order`.  Only a binding the text declares is
 *  renamed, with the occurrences that read it. */
export function renameBindings(src: string, words: Readonly<Record<string, string>>): string {
  const names = Object.keys(words).filter((name) => new RegExp(`\\b${name}\\b`).test(src));
  if (names.length === 0) return src;
  const s = scan(src);
  const tokens = s.tokens.filter((t) => names.includes(t.name));
  const uses = new Map(tokens.map((t) => [t, readingOf(t, s)]));
  const scopes = tokens.flatMap((t) => {
    const scope = uses.get(t) === "key" || uses.get(t) === "member" ? undefined : declaredIn(t, s);
    return scope ? [{ name: t.name, scope }] : [];
  });
  // The emitter may have numbered a local of the same word itself.
  const local = (name: string): string => {
    let k = names.indexOf(name);
    while (new RegExp(`\\b__${words[name]}__${k}(?!\\d)`).test(src)) k += names.length;
    return `__${words[name]}__${k}`;
  };
  const reserved = new Map(names.map((name) => [name, local(name)]));
  let out = "";
  let at = 0;
  for (const t of tokens) {
    const use = uses.get(t);
    if (use === "key" || use === "member") continue;
    if (!scopes.some((d) => d.name === t.name && t.start >= d.scope.from && t.start <= d.scope.to))
      continue;
    const word = reserved.get(t.name)!;
    out += src.slice(at, t.start) + (use === "shorthand" ? `${t.name}: ${word}` : word);
    at = t.start + t.name.length;
  }
  return out + src.slice(at);
}
