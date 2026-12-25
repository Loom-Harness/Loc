// ---------------------------------------------------------------------------
// Spelling the names an emitter invents — C#.
//
// A generated body mixes two kinds of name: the ones the model wrote and the
// ones an emitter needs beside them.  An emitter cannot see every model name in
// scope, so it writes its own under a reserved prefix — `__pending`, `__State`,
// `_FromEvents`.  That prefix is a note to this pass, not a name for a reader:
// each one becomes the word a person would have written, and moves off it only
// where the model (or the emitter) already uses that word.
//
//   - `spellCsMembers` settles the TYPES and MEMBERS (`Wallet.__State`,
//     `Wallet._FromEvents`).  Other files name them, so one word is chosen for
//     the whole project.
//   - `spellCsLocals` settles the LOCALS, lambda parameters and private-method
//     parameters of one file.  C# lets no nested scope reuse a name of an
//     enclosing one (CS0136), so a word counts as used when any enclosing or
//     nested block of the same member uses it.
//
// Lexical, not a parse, over `csCodeMask`: strings and comments are not code,
// the holes of an interpolated string are.  Text only moves within its line.
// The anonymous-object keys a Dapper query binds (`new { __take = … }`) name
// SQL placeholders, so those two passes leave them as written; the ones that
// carry the caller are `spellCsSqlParams`'s, which reads the SQL text too.
// ---------------------------------------------------------------------------

import { emissionSink } from "../../util/emission-sink.js";
import { escapeCsharpIdent, upperFirst } from "../../util/naming.js";
import { csCodeMask } from "./cs-code-scan.js";

/** The word for a reserved local whose own stem is not one a person would
 *  choose.  A stem not listed is used as it stands (`__lease` → `lease`); a
 *  trailing counter is dropped first (`__thrown3` → `thrown`). */
const LOCAL_WORDS: Readonly<Record<string, string>> = {
  acc: "total",
  ar: "auditRecord",
  byStream: "eventsByStream",
  cc: "concurrency",
  conflictDetail: "detail",
  ctx: "context",
  cur: "current",
  d: "document",
  db: "tracker",
  dbx: "conflict",
  deferred: "deferredEvents",
  dec: "parsed",
  doc: "document",
  e: "item",
  emitted: "emittedEvents",
  et: "entityType",
  ev: "domainEvent",
  ex: "exception",
  expected: "requiredVersion",
  f: "fork",
  field: "fieldName",
  forkTx: "forkTransaction",
  guardTx: "guardTransaction",
  hit: "cached",
  i: "index",
  idVal: "id",
  inst: "instance",
  it: "item",
  j: "json",
  kv: "stream",
  lim: "limit",
  lin: "lineage",
  many: "children",
  maskUser: "viewer",
  nav: "navigation",
  o: "option",
  off: "offset",
  one: "single",
  op: "operation",
  out: "results",
  owned: "ownTransaction",
  p: "window",
  pending: "pendingEvents",
  pre: "previous",
  prov: "provenance",
  q: "query",
  r: "row",
  raw: "rawIds",
  rec: "record",
  rm: "removed",
  s: "text",
  sid: "streamId",
  sp: "refusal",
  spCode: "code",
  spDetail: "detail",
  spProblem: "problem",
  spStatus: "status",
  spTitle: "title",
  spType: "type",
  t: "target",
  thrown: "exception",
  tid: "targetId",
  tx: "transaction",
  txErr: "exception",
  v: "value",
  vo: "item",
  written: "writtenVersion",
  x: "item",
};

/** The words for a reserved type or member, best first.  One not listed is its
 *  own stem (`_ApplyReserved` → `ApplyReserved`). */
const MEMBER_WORDS: Readonly<Record<string, readonly string[]>> = {
  _Apply: ["Apply", "ApplyEvent"],
  _Create: ["Restore", "Rehydrate"],
  _CreateBody: ["Initialize", "InitializeNew"],
  _FromEvents: ["FromEvents", "Replay"],
  _Init: ["RecordCreation", "RecordCreationEvent"],
  __ClaimGuid: ["ParseGuid", "ParseClaimGuid"],
  __Row: ["Row", "StoredRow"],
  __State: ["State", "StoredState"],
  __json: ["JsonOptions", "EventJsonOptions"],
};

/** Words that mean something to the compiler in some position a local can
 *  take, beside the reserved words `escapeCsharpIdent` knows. */
const CONTEXTUAL = new Set([
  "args",
  "await",
  "dynamic",
  "field",
  "from",
  "nameof",
  "select",
  "var",
  "when",
  "where",
  "yield",
]);

/** Whether `name` is, or is built on, a name the model wrote. */
const fromModel = (name: string, modelNames: ReadonlySet<string>): boolean =>
  modelNames.size > 0 && [...modelNames].some((n) => name.startsWith(n));

const isLocal = (name: string): boolean => /^__[a-z]/.test(name);
const isMember = (name: string): boolean => /^_{1,2}[A-Z]/.test(name) || name === "__json";

interface Token {
  /** The identifier, a verbatim `@` dropped. */
  readonly name: string;
  readonly start: number;
  readonly end: number;
  /** The innermost `{}` block, -1 at file level. */
  readonly block: number;
  /** Which member of its type the token stands in. */
  readonly member: string;
  /** Read through a receiver, or the key of a named argument or anonymous
   *  object: it names no binding of this scope. */
  readonly foreign: boolean;
  /** A bare anonymous-object member (`new { __id }`): key and value at once. */
  readonly shorthand: boolean;
}

interface Block {
  readonly parent: number;
  readonly kind: "namespace" | "type" | "body" | "anonymous";
  /** The member of the enclosing type a body belongs to. */
  readonly member: string;
}

interface Scan {
  readonly tokens: readonly Token[];
  readonly blocks: readonly Block[];
  /** Names a type's own member list declares: fields, methods, properties and
   *  a record's positional members. */
  readonly declared: ReadonlySet<string>;
}

const TYPE_HEADER = /\b(?:class|struct|interface|enum|record)\s+@?[A-Za-z_]/;

function scan(mask: string): Scan {
  const tokens: Token[] = [];
  const blocks: Block[] = [];
  const declared = new Set<string>();
  const stack: number[] = [];
  /** Members closed so far, per block (-1: the file). */
  const closed = new Map<number, number>();
  /** Start of the current declaration or statement. */
  let phrase = 0;
  let parens = 0;
  const parenStack: number[] = [];
  const kindOf = (b: number): Block["kind"] => (b < 0 ? "namespace" : blocks[b]!.kind);
  const memberAt = (b: number): string => {
    if (b < 0) return "file";
    const block = blocks[b]!;
    if (block.kind === "namespace") return "file";
    return block.kind === "type" ? `${b}:${closed.get(b) ?? 0}` : block.member;
  };
  const re = /@?[A-Za-z_]\w*|\d[\w.]*|[{}();]/g;
  for (let m = re.exec(mask); m !== null; m = re.exec(mask)) {
    const text = m[0];
    const here = stack.at(-1) ?? -1;
    if (text === "{") {
      const header = mask.slice(phrase, m.index);
      const kind: Block["kind"] = /\bnew\s*$/.test(header)
        ? "anonymous"
        : kindOf(here) === "body" || kindOf(here) === "anonymous"
          ? "body"
          : /\bnamespace\s+[\w.]+\s*$/.test(header)
            ? "namespace"
            : TYPE_HEADER.test(header)
              ? "type"
              : "body";
      blocks.push({ parent: here, kind, member: memberAt(here) });
      stack.push(blocks.length - 1);
      parenStack.push(parens);
      parens = 0;
      phrase = m.index + 1;
    } else if (text === "}") {
      const b = stack.pop();
      parens = parenStack.pop() ?? 0;
      const outer = stack.at(-1) ?? -1;
      if (b !== undefined && kindOf(outer) === "type" && parens === 0)
        closed.set(outer, (closed.get(outer) ?? 0) + 1);
      if (parens === 0) phrase = m.index + 1;
    } else if (text === "(") parens++;
    else if (text === ")") parens--;
    else if (text === ";") {
      if (parens === 0) {
        if (kindOf(here) === "type") closed.set(here, (closed.get(here) ?? 0) + 1);
        phrase = m.index + 1;
      }
    } else if (!/^\d/.test(text)) {
      const end = m.index + text.length;
      const name = text.replace(/^@/, "");
      const before = mask.slice(Math.max(0, m.index - 80), m.index).trimEnd();
      const after = /^\s*(=>|==|::|[^\s])?/.exec(mask.slice(end, end + 80))![1] ?? "";
      const listed = /[({,]$/.test(before);
      const anonymous = kindOf(here) === "anonymous" && parens === 0 && listed;
      const foreign =
        (/(?:[^.]|^)\.$|->$/.test(before) && !/\.\.$/.test(before)) ||
        (after === ":" && listed) ||
        (anonymous && after === "=");
      if (isLocal(name) || isMember(name)) {
        const header = mask.slice(phrase, m.index);
        if (kindOf(here) === "type" && parens === 0 && !/=|\(/.test(header)) declared.add(name);
        if (kindOf(here) !== "body" && parens > 0 && TYPE_HEADER.test(header)) declared.add(name);
      }
      tokens.push({
        name,
        start: m.index,
        end,
        block: here,
        member: memberAt(here),
        foreign,
        shorthand: anonymous && /^[,}]/.test(after),
      });
    }
  }
  return { tokens, blocks, declared };
}

/** A C# source with some ranges replaced. */
function edited(
  src: string,
  edits: readonly { readonly start: number; readonly end: number; readonly text: string }[],
): string {
  let out = "";
  let at = 0;
  for (const e of [...edits].sort((a, b) => a.start - b.start)) {
    out += src.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + src.slice(at);
}

/** `src` with each comment's mention of a renamed name following it.  A string
 *  is left alone: it may be SQL, a log value or a wire key. */
function commentEdits(
  src: string,
  mask: string,
  wordAt: (name: string, offset: number) => string | undefined,
): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  let offset = 0;
  for (const line of src.split("\n")) {
    const blankFrom = mask.slice(offset, offset + line.length).trimEnd().length;
    const comment = /\/\//.exec(line.slice(blankFrom));
    // The mask blanks a comment to the end of the line; a string closes before
    // the code after it.
    if (comment && !/["']/.test(line.slice(blankFrom, blankFrom + comment.index))) {
      const from = blankFrom + comment.index;
      for (const m of line.slice(from).matchAll(/(?<![\w@"/])_{1,2}[A-Za-z]\w*/g)) {
        const start = offset + from + m.index;
        const word = wordAt(m[0], start);
        if (word !== undefined) out.push({ start, end: start + m[0].length, text: word });
      }
    }
    offset += line.length + 1;
  }
  return out;
}

function localWord(name: string): string {
  // `__wallet__0`: named after something the model declares, so it is the word
  // already; the counter only tells two of them apart until here.
  const declared = /^__([A-Za-z]\w*?)__\d+$/.exec(name);
  if (declared) return declared[1]!;
  const stem = name.replace(/^_+/, "").replace(/_?\d+$/, "");
  const camel = stem.replace(/_+([a-z\d])/gi, (_, c: string) => c.toUpperCase()).replace(/_+$/, "");
  return Object.hasOwn(LOCAL_WORDS, camel) ? LOCAL_WORDS[camel]! : camel;
}

/** `src` with every reserved local spelled as a word that is free where the
 *  local is in scope.  `modelNames` are names the model itself wrote with a
 *  leading underscore: they stay. */
export function spellCsLocals(src: string, modelNames: ReadonlySet<string> = new Set()): string {
  if (!/\b__[a-z]/.test(src)) return src;
  const mask = csCodeMask(src);
  if (!/\b__[a-z]/.test(mask)) return src;
  const { tokens, blocks, declared } = scan(mask);
  const chain = (b: number): number[] => {
    const out: number[] = [];
    for (let at = b; at >= 0; at = blocks[at]!.parent) out.push(at);
    out.push(-1);
    return out;
  };
  const byMember = new Map<string, Token[]>();
  for (const t of tokens) {
    if (t.foreign) continue;
    const list = byMember.get(t.member);
    if (list) list.push(t);
    else byMember.set(t.member, [t]);
  }
  const words = new Map<string, Map<string, string>>();
  for (const [member, own] of byMember) {
    const reserved = new Map<string, Token[]>();
    for (const t of own) {
      if (!isLocal(t.name) || declared.has(t.name) || fromModel(t.name, modelNames)) continue;
      const list = reserved.get(t.name);
      if (list) list.push(t);
      else reserved.set(t.name, [t]);
    }
    if (reserved.size === 0) continue;
    const chosen = new Map<string, string>();
    words.set(member, chosen);
    for (const [name, uses] of reserved) {
      // The smallest block that holds every use holds the declaration.
      let common = chain(uses[0]!.block);
      for (const u of uses.slice(1)) {
        const other = new Set(chain(u.block));
        common = common.filter((b) => other.has(b));
      }
      const scope = common[0]!;
      const around = new Set(common);
      const taken = new Set<string>();
      for (const t of own)
        if (around.has(t.block) || chain(t.block).includes(scope))
          taken.add(chosen.get(t.name) ?? t.name);
      const word = localWord(name);
      let pick = word;
      for (
        let k = 2;
        taken.has(pick) || CONTEXTUAL.has(pick) || escapeCsharpIdent(pick) !== pick;
        k++
      )
        pick = `${word}${k}`;
      chosen.set(name, pick);
    }
  }
  const edits: { start: number; end: number; text: string }[] = [];
  for (const t of tokens) {
    if (t.foreign) continue;
    const word = words.get(t.member)?.get(t.name);
    if (word === undefined) continue;
    edits.push({ start: t.start, end: t.end, text: t.shorthand ? `${t.name} = ${word}` : word });
  }
  // A comment speaks of the member it stands in, or of the next one.
  const comments = commentEdits(src, mask, (name, offset) => {
    if (!isLocal(name)) return undefined;
    for (const t of tokens)
      if (t.start > offset && t.name === name) {
        const word = words.get(t.member)?.get(name);
        if (word !== undefined) return word;
      }
    return undefined;
  });
  return edited(src, [...edits, ...comments]);
}

/** Every `.cs` file of `files` with the reserved types and members spelled as
 *  words the project does not use for anything else.  Returns the files that
 *  changed. */
export function spellCsMembers(
  files: ReadonlyMap<string, string>,
  modelNames: ReadonlySet<string> = new Set(),
): Map<string, string> {
  const masks = new Map<string, string>();
  const reserved = new Set<string>();
  /** Names a file uses without a receiver — a declaration always does. */
  const taken = new Set<string>();
  for (const [path, src] of files) {
    if (!path.endsWith(".cs")) continue;
    const mask = csCodeMask(src);
    masks.set(path, mask);
    for (const m of mask.matchAll(/(?<![\w@])@?([A-Za-z_]\w*)/g)) {
      const name = m[1]!;
      if (isMember(name) && !fromModel(name, modelNames)) reserved.add(name);
      else if (!/(?:[^.]|^)\.\s*$/.test(mask.slice(Math.max(0, m.index - 4), m.index)))
        taken.add(name);
    }
  }
  const words = new Map<string, string>();
  for (const name of [...reserved].sort()) {
    const wants = MEMBER_WORDS[name] ?? [
      name
        .replace(/^_+/, "")
        .replace(/_\d+$/, "")
        .replace(/_+([A-Za-z\d])/g, (_, c: string) => c.toUpperCase()),
    ];
    let word = wants.find((w) => !taken.has(w));
    for (let k = 2; word === undefined; k++) {
      const numbered = `${wants[0]}${k}`;
      if (!taken.has(numbered)) word = numbered;
    }
    taken.add(word);
    words.set(name, word);
  }
  const out = emissionSink("dotnet names");
  if (words.size === 0) return out;
  for (const [path, mask] of masks) {
    const src = files.get(path)!;
    const edits = [...mask.matchAll(/(?<![\w@])__?[A-Za-z]\w*/g)].flatMap((m) => {
      const word = words.get(m[0]);
      return word === undefined ? [] : [{ start: m.index, end: m.index + m[0].length, text: word }];
    });
    const comments = commentEdits(src, mask, (name) => words.get(name));
    if (edits.length + comments.length > 0) out.set(path, edited(src, [...edits, ...comments]));
  }
  return out;
}

/** The words a reserved SQL parameter asks for (`emit/dapper.ts`): a claim
 *  (`__cu_tenantId`), the claim read as a guid (`__cu_tenantId__uuid`), or a
 *  test of the caller (`__pt_RoleIsManager__a79bf83a`). */
function sqlParamWord(name: string): string {
  const test = /^__pt_(\w*?)__[0-9a-f]{8}$/.exec(name);
  if (test) return `currentUser${test[1]}`;
  const [, claim, guid] = /^__cu_(\w+?)(__uuid)?$/.exec(name)!;
  return `currentUser${upperFirst(claim!)}${guid ? "Guid" : ""}`;
}

/** Every `.cs` file of `files` with the SQL parameters that carry the caller
 *  spelled as words.  A parameter is named in SQL text, in the object that
 *  binds it and in a scope constant another file reads, so one word serves the
 *  whole project.  Npgsql matches a placeholder without regard to case, and a
 *  row column or a find parameter of the same name would bind over the caller,
 *  so a word the project uses in any spelling is numbered past.  Returns the
 *  files that changed. */
export function spellCsSqlParams(
  files: ReadonlyMap<string, string>,
  modelNames: ReadonlySet<string> = new Set(),
): Map<string, string> {
  const RESERVED = /\b__(?:cu|pt)_\w+/g;
  const reserved = new Set<string>();
  const taken = new Set<string>();
  for (const [path, src] of files) {
    if (!path.endsWith(".cs")) continue;
    for (const m of src.matchAll(RESERVED)) if (!modelNames.has(m[0])) reserved.add(m[0]);
    for (const m of src.matchAll(/\w+/g)) taken.add(m[0].toLowerCase());
  }
  const words = new Map<string, string>();
  for (const name of [...reserved].sort()) {
    const wanted = sqlParamWord(name);
    let word = wanted;
    for (let k = 2; taken.has(word.toLowerCase()); k++) word = `${wanted}${k}`;
    taken.add(word.toLowerCase());
    words.set(name, word);
  }
  const out = emissionSink("dotnet sql parameters");
  if (words.size === 0) return out;
  for (const [path, src] of files) {
    if (!path.endsWith(".cs")) continue;
    const spelled = src.replace(RESERVED, (name) => words.get(name) ?? name);
    if (spelled !== src) out.set(path, spelled);
  }
  return out;
}

/** The names of `model` that start with an underscore, which the passes above
 *  must not take for an emitter's own. */
export function underscoredModelNames(model: unknown): ReadonlySet<string> {
  const out = new Set<string>();
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    for (const child of Array.isArray(value) ? value : Object.values(value)) {
      if (typeof child !== "string") visit(child);
      else if (/^_\w+$/.test(child)) out.add(child);
    }
  };
  visit(model);
  return out;
}

/** The reserved spelling of a local that wants to be called `word`.  `key`
 *  tells two locals of one body apart until `spellCsLocals` settles both. */
export function reservedLocal(word: string, key: string): string {
  let hash = 0;
  for (const c of key) hash = (Math.imul(hash, 31) + c.codePointAt(0)!) >>> 0;
  return `__${word}__${hash}`;
}

/** `src` with each name of `words` read as a local, parameter or field spelled
 *  as its word: the emitters write `aggregate` in every repository, and the
 *  file says `order`.  A name read through a receiver keeps its spelling. */
export function renameCsBindings(src: string, words: Readonly<Record<string, string>>): string {
  const edits = scan(csCodeMask(src)).tokens.flatMap((t) =>
    !t.foreign && Object.hasOwn(words, t.name)
      ? [{ start: t.start, end: t.end, text: words[t.name]! }]
      : [],
  );
  return edits.length === 0 ? src : edited(src, edits);
}
