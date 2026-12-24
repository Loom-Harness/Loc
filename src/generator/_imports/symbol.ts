// ---------------------------------------------------------------------------
// Imports derived from use — the language-neutral half (M-T9.84; design:
// https://github.com/Loom-Harness/Loc/blob/35354de7c61ecac7622d9dbdac9f326bcf7023fd/docs/new-plan/missions/M-T9.84-derived-imports.md).
//
// An emitter writes a reference to an importable symbol through `ref(sym)`.
// The result is a MARKER — a private-use-area token carrying the symbol — not
// the final spelling.  Markers are plain string content, so they ride through
// every string-returning helper (`lines(...)`, `indent(...)`, the `ExprTarget`
// leaves, type renderers) unchanged.  Each emitted module is finalized once
// by its language's finalizer (`finalizePyModule`, …), which collects the
// markers that SURVIVED into the module's text, replaces each with the
// symbol's spelling, and derives the import block from exactly that set.
// An import therefore exists iff its usage is in the file: the two cannot
// drift, and text an emitter rendered and then discarded leaves no import.
//
// Spelling is context-free (`alias ?? name`, or `alias ?? module` for a
// whole-module import), fixed on the handle — this seam never allocates or
// renames.  A collision between two symbols is a thrown error, fixed by
// declaring an alias; the one allocation is the TypeScript finalizer's: it
// aliases a symbol whose name the module binds another way (`ts.ts`).
// ---------------------------------------------------------------------------

/** A language tag — one finalizer per tag. */
export type ImportLang = "py" | "java" | "cs" | "ts";

/** A typed handle on an importable symbol. */
export interface ImportSymbol {
  readonly lang: ImportLang;
  /** The module (python dotted path) the symbol is imported from. */
  readonly module: string;
  /** The imported member; absent for a whole-module import (`import re`). */
  readonly name?: string;
  /** The local binding (`from m import N as alias` / `import m as alias`). */
  readonly alias?: string;
  /** TypeScript only: the reference sits in a type position, so an import
   *  that only such references need is written `import type`. */
  readonly typeOnly?: true;
}

/** The marker delimiters — exported so a language finalizer can recognise
 *  its own private-use-area tokens (the C# `using` slot line). */
export const OPEN = "";
export const CLOSE = "";
const SEP = "|";

/** Every marker in a text. Module / name / alias never contain `|` or the
 *  private-use delimiters, so the token grammar is unambiguous. */
const MARKER_RE = /([a-z]+~?)\|([^|]*)\|([^|]*)\|([^|]*)/g;

const IDENT_PATH = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*$/;
/** A TypeScript module specifier: a package (`decimal.js`, `@hono/zod-openapi`,
 *  `node:crypto`) or a project-root path (`~/domain/errors`). */
const TS_MODULE = /^~?[@\w.:/-]+$/;
const IDENT = /^[A-Za-z_$][\w$]*$/;

function check(sym: ImportSymbol): ImportSymbol {
  if (!(sym.lang === "ts" ? TS_MODULE : IDENT_PATH).test(sym.module)) {
    throw new Error(`import symbol: bad module '${sym.module}'`);
  }
  if (sym.name !== undefined && !IDENT.test(sym.name)) {
    throw new Error(`import symbol: bad name '${sym.name}' (from ${sym.module})`);
  }
  if (sym.alias !== undefined && !IDENT.test(sym.alias)) {
    throw new Error(`import symbol: bad alias '${sym.alias}' (for ${sym.module})`);
  }
  return sym;
}

/** Write a reference to `sym`: returns the marker that the module's
 *  finalizer turns into the spelling AND an import line. */
export function ref(sym: ImportSymbol): string {
  check(sym);
  return `${OPEN}${symbolKey(sym)}${CLOSE}`;
}

/** The spelling a reference to `sym` resolves to. */
export function spelling(sym: ImportSymbol): string {
  if (sym.alias !== undefined) return sym.alias;
  return sym.name ?? sym.module;
}

/** The name `sym`'s import binds in the module namespace (`import a.b`
 *  binds `a`) — the key the collision check runs on. */
export function binding(sym: ImportSymbol): string {
  if (sym.alias !== undefined) return sym.alias;
  return sym.name ?? sym.module.split(".")[0]!;
}

/** A stable identity for de-duplication. */
export function symbolKey(sym: ImportSymbol): string {
  return `${tag(sym)}${SEP}${sym.module}${SEP}${sym.name ?? ""}${SEP}${sym.alias ?? ""}`;
}

/** The marker's language tag: the language, suffixed `~` for a TypeScript
 *  type-position reference. */
function tag(sym: ImportSymbol): string {
  return `${sym.lang}${sym.typeOnly ? "~" : ""}`;
}

function decode(tag: string, module: string, name: string, alias: string): ImportSymbol {
  const suffix = /~$/.test(tag) ? tag.slice(-1) : "";
  return {
    lang: (suffix ? tag.slice(0, -1) : tag) as ImportLang,
    ...(suffix === "~" ? { typeOnly: true as const } : {}),
    module,
    ...(name !== "" ? { name } : {}),
    ...(alias !== "" ? { alias } : {}),
  };
}

/** Resolve every marker in `text` to its spelling and return the distinct
 *  symbols that were referenced (in first-use order).  A symbol `isLocal`
 *  says the module defines itself (it is emitted INTO the symbol's own
 *  module) spells as its bare name and is not reported as used. */
export function resolveMarkers(
  text: string,
  isLocal: (sym: ImportSymbol) => boolean = () => false,
  /** The language's spelling, when it differs from {@link spelling} (a C#
   *  namespace-only reference spells as nothing). */
  spell: (sym: ImportSymbol) => string = spelling,
): { text: string; used: ImportSymbol[] } {
  const seen = new Map<string, ImportSymbol>();
  const out = text.replace(
    MARKER_RE,
    (_m, lang: string, mod: string, name: string, alias: string) => {
      const sym = decode(lang, mod, name, alias);
      if (sym.name !== undefined && isLocal(sym)) return sym.name;
      const key = symbolKey(sym);
      if (!seen.has(key)) seen.set(key, sym);
      return spell(sym);
    },
  );
  if (out.includes(OPEN) || out.includes(CLOSE)) {
    throw new Error("import marker: malformed marker left after resolution");
  }
  return { text: out, used: [...seen.values()] };
}

/** `text` with each marker replaced by what `change` makes of its symbol and
 *  the offset it stands at. */
export function mapMarkers(
  text: string,
  change: (sym: ImportSymbol, at: number) => string,
): string {
  return text.replace(
    MARKER_RE,
    (_m, lang: string, mod: string, name: string, alias: string, at: number) =>
      change(decode(lang, mod, name, alias), at),
  );
}

/** `text` with everything outside its markers passed through `change`. */
export function mapUnmarked(text: string, change: (plain: string) => string): string {
  return text
    .split(new RegExp(`(${OPEN}[^${CLOSE}]*${CLOSE})`))
    .map((part, i) => (i % 2 === 1 ? part : change(part)))
    .join("");
}

/** Spell every marker without deriving imports — for a fragment of a module
 *  that is matched against the finalized text (source-map fragments). */
export function spellMarkers(text: string): string {
  return resolveMarkers(text).text;
}

/** True when the text still carries an unresolved import marker. */
export function hasMarkers(text: string): boolean {
  return text.includes(OPEN);
}

/** Fail closed: a marker that reaches an emitted file means its module was
 *  never finalized, so its import was never written. */
export function assertNoMarkers(path: string, content: string): void {
  if (hasMarkers(content)) {
    const at = content.indexOf(OPEN);
    const line = content.slice(0, at).split("\n").length;
    throw new Error(
      `${path}:${line}: unresolved import marker — the module was emitted without its finalizer (M-T9.84)`,
    );
  }
}

/** Whether `text` reads the parameter or local `name` as plain text: a member
 *  of that name is no read of it, and neither is a marker's module.  It decides
 *  whether an emitted function declares a parameter, and how it spells one it
 *  does not read; it never decides an import, which follows from `ref`. */
export function readsLocalName(text: string, name: string): boolean {
  return new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(mapMarkers(text, () => " "));
}
