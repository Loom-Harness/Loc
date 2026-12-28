// ---------------------------------------------------------------------------
// Imports derived from use — TypeScript (design:
// https://github.com/Loom-Harness/Loc/blob/35354de7c61ecac7622d9dbdac9f326bcf7023fd/docs/new-plan/missions/M-T9.84-derived-imports.md).
// Symbol constructors and the module finalizer: resolves `ref()` markers and
// writes one import line per module the surviving markers name.
//
//   handles    named (`tsNamed`), default (`tsDefault`), namespace
//              (`tsNamespace`); `refType` marks a type-position reference,
//              and a binding only type positions reach is imported `type`.
//   specifier  a package name verbatim; a project-root module (`~/domain/ids`)
//              relative to the importing file's own path (`../domain/ids`).
//   placement  a module's line goes where the emitter put its `tsImportSlot`
//              (which can also fix the specifier order — case-insensitive
//              by default — and the inline-`type` spelling), else after the
//              module's last leading import.
//   hand lines a binding an import statement the emitter still writes by hand
//              already provides gets no second line.
//   locals     a name the module declares itself (`tsLocal`) is spelled bare,
//              and must be declared: by a `tsDeclSlot`, whose candidate
//              declarations are written iff a reference reaches them, or by a
//              top-level declaration or import the emitter wrote.  A local
//              nothing provides is a thrown error.
//   clashes    a symbol whose local name the module binds another way (a hand
//              import of the name from a different module, a top-level
//              declaration of that name, another referenced symbol, or a
//              function's own local around the reference) is
//              imported under an alias (`tsClashAlias`,
//              src/generator/_symbols/plan.ts) and every reference to it
//              spells the alias — a model type that shares a library's or the
//              runtime's name keeps the bare name, the library's symbol moves
//              (`clashAliases` holds the whole order).
//
// A module with neither a marker nor a slot comes back unchanged.
// ---------------------------------------------------------------------------

import { blankTsLiterals } from "../../util/ts-scan.js";
import { UndeclaredNameError } from "../../util/undeclared-name.js";
import { tsClashAlias } from "../_symbols/plan.js";
import { shadowedNames } from "../_symbols/ts-locals.js";
import {
  CLOSE,
  hasMarkers,
  type ImportSymbol,
  mapMarkers,
  OPEN,
  ref,
  resolveMarkers,
  spelling,
} from "./symbol.js";

/** `import { <name> [as <alias>] } from "<module>"`. */
export function tsNamed(module: string, name: string, alias?: string): ImportSymbol {
  return { lang: "ts", module, name, ...(alias !== undefined ? { alias } : {}) };
}

/** `import <local> from "<module>"`. */
export function tsDefault(module: string, local: string): ImportSymbol {
  return { lang: "ts", module, name: "default", alias: local };
}

/** `import * as <local> from "<module>"`. */
export function tsNamespace(module: string, local: string): ImportSymbol {
  return { lang: "ts", module, alias: local };
}

/** The JavaScript container globals emitted code names, which a model type of
 *  the same name shadows in a module that imports it. */
const JS_CONTAINER_GLOBALS = [
  "Array",
  "Map",
  "ReadonlyMap",
  "ReadonlySet",
  "Set",
  "WeakMap",
  "WeakSet",
] as const;
/** The JavaScript class a model type named `Error` shadows. */
const ERROR_CLASS = "Error";
export type JsContainerGlobal = (typeof JS_CONTAINER_GLOBALS)[number];

/** The pseudo-module a JavaScript global is referenced "from": it is never
 *  imported. */
const GLOBAL_MODULE = "globalThis";

/** A reference to a JavaScript global in a position with no type arguments
 *  (`new ${jsGlobal("Set")}(ids)`), where the text alone cannot tell it from a
 *  value object of the same name.  Spelled bare, or `globalThis.<name>` in a
 *  module that binds a model type of that name.  A generic position
 *  (`Map<…>`, `new Set<string>()`) needs no marker: model types are never
 *  generic, so the finalizer qualifies it from the text. */
export function jsGlobal(name: JsContainerGlobal | typeof ERROR_CLASS): string {
  return ref({ lang: "ts", module: GLOBAL_MODULE, name });
}

/** The container globals and `Error` that `text` shadows: each name a project module's import or
 *  a top-level declaration binds. */
function shadowedGlobals(text: string, markers: readonly ImportSymbol[]): ReadonlySet<string> {
  const bound = topLevelDeclarations(text);
  for (const [local, specs] of handBindings(text)) {
    if ([...specs].some((spec) => spec.startsWith(".") || spec.startsWith("~"))) bound.add(local);
  }
  for (const s of markers) if (s.module.startsWith("~/")) bound.add(spelling(s));
  return new Set([...JS_CONTAINER_GLOBALS, ERROR_CLASS].filter((g) => bound.has(g)));
}

/** String literals and comments (left as they are), or a shadowed global in a
 *  generic position. */
const qualifyRe = (names: ReadonlySet<string>): RegExp =>
  new RegExp(
    `("(?:\\\\.|[^"\\\\\n])*"|'(?:\\\\.|[^'\\\\\n])*'|\\/\\/[^\n]*|\\/\\*[\\s\\S]*?\\*\\/)|(?<![\\w$.])(${[...names].join("|")})(?=<)`,
    "g",
  );

/** `text` with every generic use of a shadowed global, and every use of a
 *  shadowed `Error` as the JavaScript class, spelled `globalThis.X`. */
function qualifyShadowedGlobals(text: string, names: ReadonlySet<string>): string {
  if (names.size === 0) return text;
  const qualified = text.replace(
    qualifyRe(names),
    (whole, literal: string | undefined, name: string) =>
      literal !== undefined ? whole : `${GLOBAL_MODULE}.${name}`,
  );
  return names.has(ERROR_CLASS)
    ? qualified.replace(ERROR_CLASS_USE, (whole, literal: string | undefined, before: string) =>
        literal !== undefined ? whole : `${before}${GLOBAL_MODULE}.${ERROR_CLASS}`,
      )
    : qualified;
}

/** String literals and comments (left as they are), or `Error` where only the
 *  JavaScript class can stand: nothing tests, extends, throws or tags a
 *  model type.
 *  Any other construction may be a value object's, so it is `jsGlobal`'s. */
const ERROR_CLASS_USE =
  /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(\b(?:instanceof|extends|(?:throw\s+|__rollback\s*=\s*|Object\.assign\()new)\s+)Error\b/g;

/** A reference to `sym` in a type position (an annotation, `implements`, a
 *  type argument): it needs the binding only at compile time. */
export function refType(sym: ImportSymbol): string {
  return ref({ ...sym, typeOnly: true as const });
}

/** The module of a `tsLocal`: the emitted file itself. */
const LOCAL_MODULE = ".";

/** A name the emitted module declares itself (`MoneySchema`).  `construct` is
 *  the name in the model it stands for (`Money`), for the report when nothing
 *  declares it.  The marker holds it as `_Money_`: an emitter that searches its
 *  text for the word `Money` must not take the marker for a use of the class. */
export function tsLocal(name: string, construct?: string): ImportSymbol {
  const module = construct === undefined ? LOCAL_MODULE : `${LOCAL_MODULE}/_${construct}_`;
  return { lang: "ts", module, name };
}

/** Whether `text` is exactly one reference to a local `<Name>Schema` standing
 *  for the model type `Name`: a named wire schema of an enum or value object. */
export function isLocalSchemaRef(text: string): boolean {
  const m = /^ts\|([^|]*)\|([^|]*)\|/.exec(text.slice(OPEN.length, -CLOSE.length));
  if (!text.startsWith(OPEN) || !text.endsWith(CLOSE) || text.indexOf(CLOSE) !== text.length - 1)
    return false;
  return m !== null && m[1] === `${LOCAL_MODULE}/_${m[2]!.replace(/Schema$/, "")}_`;
}

/** The name `text` refers to when it is exactly one reference, whatever module
 *  it comes from. */
export function soleRefName(text: string): string | undefined {
  if (!text.startsWith(OPEN) || text.indexOf(CLOSE) !== text.length - CLOSE.length)
    return undefined;
  return /^ts\|[^|]*\|([^|]*)\|/.exec(text.slice(OPEN.length, -CLOSE.length))?.[1];
}

/** The pseudo-module of a `tsPrivate`. */
const PRIVATE_MODULE = "module-private";

/** The name of a type the emitted module declares for itself and nothing else
 *  imports (`type Db = …`).  The declaration and every use spell it through
 *  this symbol, so a module that also names a model type `Db` calls its own one
 *  `_Db`.  The marker holds it as `_Db_`, for the reason `tsLocal` gives. */
export function tsPrivate(name: string): string {
  return ref({ lang: "ts", module: PRIVATE_MODULE, name: `_${name}_` });
}

/** `text` with its `tsPrivate` names spelled: as written, or aside where the
 *  module binds the name another way. */
function spellPrivates(text: string): string {
  if (!text.includes(PRIVATE_MODULE)) return text;
  const { used } = resolveMarkers(text);
  const privates = used.filter((s) => s.module === PRIVATE_MODULE);
  const taken = new Set([
    ...handBindings(text).keys(),
    ...topLevelDeclarations(text),
    ...used.filter((s) => s.module !== PRIVATE_MODULE).map(spelling),
  ]);
  return privates.reduce((t, s) => {
    const name = s.name!.slice(1, -1);
    const local = taken.has(name) ? tsClashAlias(name, taken) : name;
    taken.add(local);
    return t.replaceAll(ref(s), local);
  }, text);
}

const isLocal = (s: ImportSymbol): boolean =>
  s.module === LOCAL_MODULE || s.module.startsWith(`${LOCAL_MODULE}/`);

/** One top-level declaration a module may need: the name it binds and its
 *  source lines, which may themselves carry markers. */
export interface TsDeclaration {
  readonly name: string;
  readonly lines: readonly string[];
}

const DECLS_OPEN = "\uE004";
const DECLS_CLOSE = "\uE005";
const DECLS_RE = /^\uE004(.*)\uE005$/;

interface DeclSlot {
  readonly decls: readonly TsDeclaration[];
  readonly after: readonly string[];
}

/** The line where a module's own declarations go: the finalizer replaces it
 *  with those `decls` a `tsLocal` reference reaches — directly, or through
 *  another written declaration — each after the ones it names, then `after`;
 *  or removes it when none is reached. */
export function tsDeclSlot(decls: readonly TsDeclaration[], after: readonly string[] = []): string {
  const slot: DeclSlot = { decls, after };
  return `${DECLS_OPEN}${JSON.stringify(slot)}${DECLS_CLOSE}`;
}

const SLOT_OPEN = "\uE002";
const SLOT_CLOSE = "\uE003";
const SLOT_RE = /^\uE002([^|]*)\|([^|]*)\|([a-z]*)\|([^|]*)\uE003$/;

export interface TsImportSlotOptions {
  /** Specifier order: the listed names first (those referenced), the rest
   *  after them case-insensitively. */
  readonly order?: readonly string[];
  /** The slot renders ONLY the listed names — the rest of the module's names
   *  go to another slot for the same module (or after the leading imports). */
  readonly exclusive?: boolean;
  /** Spell type-only names `{ type A }` even when every name is type-only
   *  (instead of `import type { A }`). */
  readonly inlineType?: boolean;
  /** Import clauses (`Card`, `type Row`, `Link as RouterLink`) of names a design
   *  pack's template spells as plain text, which no reference stands for. */
  readonly plain?: readonly string[];
}

/** The line an emitter places in a module's import header where the import
 *  of `module` goes; the finalizer replaces it with that import, or removes
 *  it when nothing from `module` is referenced. */
export function tsImportSlot(module: string, opts: TsImportSlotOptions = {}): string {
  const flags = `${opts.exclusive ? "x" : ""}${opts.inlineType ? "i" : ""}`;
  return `${SLOT_OPEN}${module}|${(opts.order ?? []).join(",")}|${flags}|${(opts.plain ?? []).join(",")}${SLOT_CLOSE}`;
}

/** True when the text still carries a slot. */
export function hasSlots(text: string): boolean {
  return text.includes(SLOT_OPEN) || text.includes(DECLS_OPEN);
}

interface Slot {
  readonly module: string;
  readonly order: readonly string[];
  readonly exclusive: boolean;
  readonly inlineType: boolean;
  readonly plain: readonly ImportSymbol[];
}

function parseSlot(line: string): Slot | null {
  const m = SLOT_RE.exec(line);
  if (!m) return null;
  return {
    module: m[1]!,
    order: m[2] === "" ? [] : m[2]!.split(","),
    exclusive: m[3]!.includes("x"),
    inlineType: m[3]!.includes("i"),
    plain: m[4] === "" ? [] : m[4]!.split(",").map((clause) => plainSymbol(m[1]!, clause)),
  };
}

/** The symbol one clause of a slot's `plain` names. */
function plainSymbol(module: string, clause: string): ImportSymbol {
  const [, type, name, alias] = /^(type )?([\w$]+)(?: as ([\w$]+))?$/.exec(clause) ?? [];
  if (name === undefined) throw new Error(`ts import: '${clause}' is no import clause`);
  return { ...tsNamed(module, name, alias), ...(type ? { typeOnly: true as const } : {}) };
}

const dirParts = (file: string): string[] => {
  const slash = file.lastIndexOf("/");
  return slash === -1 ? [] : file.slice(0, slash).split("/").filter(Boolean);
};

/** The specifier `fromFile` imports `module` by. */
export function tsSpecifier(module: string, fromFile: string | undefined): string {
  if (!module.startsWith("~/")) return module;
  if (fromFile === undefined) {
    throw new Error(`ts import: '${module}' is project-relative but the module has no path`);
  }
  const from = dirParts(fromFile);
  const to = module.slice(2).split("/");
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  const rel = [...from.slice(i).map(() => ".."), ...to.slice(i)].join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

/** A hand-written specifier naming a project-root module (`from "~/kernel/errors"`,
 *  `import("~/orders/ids")`) spelled relative to the module's own path, as the
 *  derived imports are: an emitter names a module by where it lives, never by
 *  its distance from the importing file. */
const HAND_ROOT_SPECIFIER = /(\bfrom\s+|\bimport\s*\(\s*|^import\s+)(["'])(~\/[^"']+)\2/gm;

function relativizeHandSpecifiers(text: string, path: string | undefined): string {
  if (!text.includes("~/")) return text;
  return text.replace(
    HAND_ROOT_SPECIFIER,
    (_w, head: string, q: string, module: string) => `${head}${q}${tsSpecifier(module, path)}${q}`,
  );
}

/** One imported binding, whatever position (value or type) references it. */
const bindingKey = (s: ImportSymbol): string => `${s.module}|${s.name ?? ""}|${s.alias ?? ""}`;

/** Every local name a hand-written top-level import statement binds, with the
 *  specifier(s) it binds it from. */
function handBindings(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (local: string, spec: string): void => {
    const specs = out.get(local) ?? new Set<string>();
    specs.add(spec);
    out.set(local, specs);
  };
  const re = /^import\s+(?:type\s+)?([^"';]*?)\s+from\s+["']([^"']+)["']/gm;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const clause = m[1]!;
    const spec = m[2]!;
    const brace = /\{([^}]*)\}/.exec(clause);
    if (brace) {
      for (const part of brace[1]!.split(",")) {
        const t = part.trim().replace(/^type\s+/, "");
        if (t === "") continue;
        const as = /\bas\s+(\w+)$/.exec(t);
        add(as ? as[1]! : t, spec);
      }
    }
    const rest = clause.replace(/\{[^}]*\}/, "");
    const ns = /\*\s+as\s+([\w$]+)/.exec(rest);
    if (ns) add(ns[1]!, spec);
    const def = /^\s*([\w$]+)\s*(,|$)/.exec(rest);
    if (def && !ns) add(def[1]!, spec);
  }
  return out;
}

/** The `tsLocal` symbols `text` references, in first-use order. */
const localSymbols = (text: string): ImportSymbol[] => resolveMarkers(text).used.filter(isLocal);

/** Their names. */
const localRefs = (text: string): string[] => localSymbols(text).map((s) => s.name!);

/** An offered declaration no reference reaches is not written, so the module
 *  may not name it as plain text: that name would be left undeclared. */
function refuseHandTyped(names: readonly string[], text: string, where: string): void {
  const spelled = names.filter((n) => text.includes(n));
  if (spelled.length === 0) return;
  const code = blankTsLiterals(resolveMarkers(text, undefined, () => "").text);
  const provided = new Set([...topLevelDeclarations(text), ...handBindings(text).keys()]);
  for (const n of spelled) {
    if (!provided.has(n) && new RegExp(`(?<![\\w$.])${n}(?![\\w$]|\\??\\s*:)`).test(code)) {
      throw new UndeclaredNameError(where, n, undefined);
    }
  }
}

/** `text` with every declaration slot replaced by the declarations reached. */
function expandDeclSlots(text: string, where: string): string {
  if (!text.includes(DECLS_OPEN)) return text;
  const lines = text.split("\n");
  const slots = lines.map((l): DeclSlot | null => {
    const m = DECLS_RE.exec(l);
    if (!m && l.includes(DECLS_OPEN)) {
      throw new Error(`${where}: a declaration slot must be a line of its own`);
    }
    return m ? (JSON.parse(m[1]!) as DeclSlot) : null;
  });
  const offered = new Map<string, TsDeclaration>();
  for (const d of slots.flatMap((s) => s?.decls ?? [])) {
    if (offered.has(d.name)) throw new Error(`${where}: '${d.name}' is offered twice`);
    offered.set(d.name, d);
  }
  const reached = new Set<string>();
  const reach = (names: readonly string[]): void => {
    for (const n of names) {
      const d = offered.get(n);
      if (!d || reached.has(n)) continue;
      reached.add(n);
      reach(localRefs(d.lines.join("\n")));
    }
  };
  const own = lines.filter((_, i) => slots[i] === null).join("\n");
  reach(localRefs(own));
  refuseHandTyped(
    [...offered.keys()].filter((n) => !reached.has(n)),
    [own, ...[...reached].flatMap((n) => offered.get(n)!.lines)].join("\n"),
    where,
  );
  return lines
    .flatMap((line, i) => {
      const slot = slots[i];
      if (!slot) return [line];
      const mine = new Set(slot.decls.map((d) => d.name));
      const written = new Set<string>();
      const out: string[] = [];
      const write = (name: string): void => {
        if (written.has(name) || !mine.has(name) || !reached.has(name)) return;
        written.add(name);
        const body = offered.get(name)!.lines;
        for (const n of localRefs(body.join("\n"))) write(n);
        out.push(...body);
      };
      for (const d of slot.decls) write(d.name);
      return out.length > 0 ? [...out, ...slot.after] : [];
    })
    .join("\n");
}

/** `input` with its declaration slots written and its `tsLocal` references
 *  spelled: what is left names other modules only.  `finalizeTsModule` starts
 *  here; a builder that writes its imports by hand calls it alone. */
export function declareLocals(input: string, path: string | undefined): string {
  const where = path ?? "<ts module>";
  const text = expandDeclSlots(input, where);
  const locals = localSymbols(text);
  if (locals.length === 0) return text;
  const provided = new Set([...topLevelDeclarations(text), ...handBindings(text).keys()]);
  const missing = locals.find((s) => !provided.has(s.name!));
  if (missing !== undefined) {
    const construct = missing.module.slice(LOCAL_MODULE.length + 2, -1);
    throw new UndeclaredNameError(where, missing.name!, construct || undefined);
  }
  return locals.reduce((t, s) => t.replaceAll(ref(s), s.name!), text);
}

/** Every name the module declares at its top level (`class`, `interface`,
 *  `type`, `enum`, `const`, `let`, `var`, `function`), exported or not. */
function topLevelDeclarations(text: string): Set<string> {
  const out = new Set<string>();
  const re =
    /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+|async\s+)?(?:class|interface|type|enum|const|let|var|function\*?)\s+([A-Za-z_$][\w$]*)/gm;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) out.add(m[1]!);
  return out;
}

/** The names of referenced values a local of the same name hides at a
 *  reference: a handler's record called `requestLog` around a call of the
 *  imported `requestLog()`.  Type positions are left out, since a value hides
 *  no type. */
function hiddenByLocals(text: string): Set<string> {
  const sites: { readonly name: string; readonly at: number }[] = [];
  const plain = new Set(mapMarkers(text, () => " ").match(/[A-Za-z_$][\w$]*/g));
  mapMarkers(text, (sym, at) => {
    if (!sym.typeOnly && plain.has(spelling(sym))) sites.push({ name: spelling(sym), at });
    return "";
  });
  return shadowedNames(text, sites);
}

/** One hand-written import binding that moves to an alias. */
interface HandRewrite {
  readonly spec: string;
  readonly local: string;
  readonly alias: string;
}

/** The alias each referenced symbol is spelled under because its local name is
 *  already bound in the module another way, keyed by `bindingKey`; and the
 *  hand-written imports of such a symbol itself, which move to the alias with
 *  it.
 *
 *  Who keeps a bare name several claim:
 *    1. a declaration of the module's own, or a local that stands around a
 *       reference;
 *    2. a hand-written import no reference stands for, since its uses are
 *       plain text that cannot be respelled;
 *    3. one referenced symbol: the model's own type (`isModelType`), else the
 *       one from a project module, else the one whose module sorts first.
 *  Every other referenced symbol takes `tsClashAlias` of the name, in the same
 *  order, so neither side nor spelling depends on where a reference stands. */
function clashAliases(
  used: readonly ImportSymbol[],
  hand: ReadonlyMap<string, ReadonlySet<string>>,
  declared: ReadonlySet<string>,
  path: string | undefined,
  isModelType: (sym: ImportSymbol) => boolean,
  /** Every underscored word of the module's text.  An author may name a type, a
   *  parameter or a local `_X`; an alias that is no word of the text collides
   *  with none of them and is shadowed by none, whatever the scope. */
  words: ReadonlySet<string>,
  /** Names a function of the module binds where it also reads the symbol of
   *  that name (`hiddenByLocals`). */
  hidden: ReadonlySet<string>,
): { aliases: Map<string, string>; rewrites: HandRewrite[] } {
  const aliases = new Map<string, string>();
  const rewrites: HandRewrite[] = [];
  const taken = new Set<string>([
    ...words,
    ...hand.keys(),
    ...declared,
    ...used.map((s) => spelling(s)),
  ]);
  const claimants = new Map<string, Map<string, ImportSymbol>>();
  for (const sym of used) {
    const of = claimants.get(spelling(sym)) ?? new Map<string, ImportSymbol>();
    if (!of.has(bindingKey(sym))) of.set(bindingKey(sym), sym);
    claimants.set(spelling(sym), of);
  }
  const specifier = (sym: ImportSymbol): string | undefined =>
    sym.module.startsWith("~/") && path === undefined ? undefined : tsSpecifier(sym.module, path);
  const rank = (sym: ImportSymbol): number =>
    isModelType(sym) ? 0 : sym.module.startsWith("~/") ? 1 : 2;
  for (const [local, of] of claimants) {
    const syms = [...of.values()].sort(
      (a, b) => rank(a) - rank(b) || (bindingKey(a) < bindingKey(b) ? -1 : 1),
    );
    const own = syms.map(specifier);
    const specs = hand.get(local) ?? new Set<string>();
    const fixed =
      declared.has(local) || hidden.has(local) || [...specs].some((spec) => !own.includes(spec));
    syms.forEach((sym, i) => {
      if (i === 0 && !fixed) return;
      const alias = tsClashAlias(local, taken);
      taken.add(alias);
      aliases.set(bindingKey(sym), alias);
      const spec = own[i];
      if (spec !== undefined && specs.has(spec)) rewrites.push({ spec, local, alias });
    });
  }
  return { aliases, rewrites };
}

/** `text` with the hand-written import of `local` from `spec` rebound to
 *  `alias` (`{ X }` → `{ X as _X }`, `import X` → `import _X`,
 *  `* as X` → `* as _X`). */
function rebindHandImport(text: string, { spec, local, alias }: HandRewrite): string {
  const re = /^(import\s+(?:type\s+)?)([^"';]*?)(\s+from\s+["'])([^"']+)(["'])/gm;
  return text.replace(
    re,
    (whole, head: string, clause: string, mid: string, from: string, q: string) => {
      if (from !== spec) return whole;
      const rebound = clause
        .replace(/\{([^}]*)\}/, (_b, inner: string) => {
          const parts = inner.split(",").map((part) => {
            const m = /^(\s*)((?:type\s+)?)([\w$]+)(?:\s+as\s+([\w$]+))?(\s*)$/.exec(part);
            if (!m) return part;
            const [, lead, kind, name, as, trail] = m;
            if ((as ?? name) !== local) return part;
            return `${lead}${kind}${name} as ${alias}${trail}`;
          });
          return `{${parts.join(",")}}`;
        })
        .replace(/(\*\s+as\s+)([\w$]+)/, (w, pre: string, name: string) =>
          name === local ? `${pre}${alias}` : w,
        )
        .replace(/^(\s*)([\w$]+)(\s*(?:,|$))/, (w, lead: string, name: string, tail: string) =>
          name === local && !/^\*/.test(clause.trim()) ? `${lead}${alias}${tail}` : w,
        );
      return `${head}${rebound}${mid}${from}${q}`;
    },
  );
}

interface Binding {
  readonly sym: ImportSymbol;
  typeOnly: boolean;
}

/** A named import, one specifier per line once there are several: two
 *  branches that each add a name edit different lines, so their generated
 *  trees merge without a conflict. */
function braced(
  head: string,
  specifiers: readonly string[],
  spec: string,
  oneLine = false,
): string {
  if (oneLine || specifiers.length === 1)
    return `${head} { ${specifiers.join(", ")} } from "${spec}";`;
  return `${head} {\n${specifiers.map((x) => `  ${x},`).join("\n")}\n} from "${spec}";`;
}

/** One import statement for a module: default, namespace, then named. */
function render(
  module: string,
  spec: string,
  bindings: readonly Binding[],
  slot: Slot | undefined,
  oneLine = false,
): string[] {
  const lines: string[] = [];
  const typed = (b: Binding): string => (b.typeOnly ? "type " : "");
  for (const b of bindings) {
    if (b.sym.name === "default")
      lines.push(`import ${typed(b)}${spelling(b.sym)} from "${spec}";`);
  }
  for (const b of bindings) {
    if (b.sym.name === undefined)
      lines.push(`import ${typed(b)}* as ${spelling(b.sym)} from "${spec}";`);
  }
  const named = bindings.filter((b) => b.sym.name !== undefined && b.sym.name !== "default");
  if (named.length > 0) {
    const order = slot?.order ?? [];
    const rank = (b: Binding): number => {
      const i = order.indexOf(b.sym.name!);
      return i === -1 ? order.length : i;
    };
    const ci = (b: Binding): string => b.sym.name!.toLowerCase();
    const sorted = [...named].sort(
      (x, y) => rank(x) - rank(y) || (ci(x) < ci(y) ? -1 : ci(x) > ci(y) ? 1 : 0),
    );
    const text = (b: Binding): string =>
      b.sym.alias !== undefined ? `${b.sym.name} as ${b.sym.alias}` : b.sym.name!;
    const allType = sorted.every((b) => b.typeOnly);
    const asType = allType && !slot?.inlineType;
    const specifiers = sorted.map((b) => (asType ? text(b) : `${typed(b)}${text(b)}`));
    lines.push(braced(asType ? "import type" : "import", specifiers, spec, oneLine));
  }
  if (lines.length === 0) throw new Error(`ts import: nothing to render for '${module}'`);
  return lines;
}

export interface FinalizeTsOptions {
  /** Where the module is emitted (project-relative) — the base of every
   *  project-root specifier, and the module whose own symbols are bare. */
  readonly path?: string;
  /** Names a virtual module (`~@ids`) as the project-root module it is for
   *  a file at `path`; the backend's layout module supplies it. */
  readonly resolve?: (module: string, path: string | undefined) => string;
  /** Whether a module, as an emitter names it (before `resolve`), exports the
   *  model's own types: such a type keeps its bare name where another
   *  referenced symbol shares it. */
  readonly isModelModule?: (module: string) => boolean;
  /** Write a named import on one line, however many names it has. */
  readonly oneLineImports?: boolean;
}

const VIRTUAL_MODULE = /~@[a-z-]+(?:\/[A-Za-z0-9_$-]+)*/g;

/**
 * Finalize one TypeScript module: spell every `ref()` marker, and write the
 * import of every binding a surviving marker needs that no hand-written
 * import already provides — at its module's slot, or after the leading
 * imports.  Unused slots are removed.
 */
export function finalizeTsModule(input: string, opts: FinalizeTsOptions = {}): string {
  const text = resolveTsModule(spellPrivates(declareLocals(input, opts.path)), opts);
  return opts.oneLineImports ? text : splitNamedImports(text);
}

/** A hand-written one-line named import with several specifiers, one per
 *  line, as `braced` writes the finalizer's own. */
function splitNamedImports(text: string): string {
  if (!text.includes("import ")) return text;
  return text.replace(
    /^(import(?: type)?) \{ ([^{}\n]+) \} from ("[^"\n]+");$/gm,
    (whole, head: string, names: string, spec: string) => {
      const specifiers = names.split(",").map((n) => n.trim());
      return specifiers.length < 2 || specifiers.includes("")
        ? whole
        : braced(head, specifiers, spec.slice(1, -1));
    },
  );
}

function resolveTsModule(input: string, opts: FinalizeTsOptions): string {
  const resolve = opts.resolve;
  const modelTypes = new Set(
    (opts.isModelModule && hasMarkers(input) ? resolveMarkers(input).used : [])
      .filter((s) => opts.isModelModule!(s.module))
      .map((s) => bindingKey({ ...s, module: resolve?.(s.module, opts.path) ?? s.module })),
  );
  const named =
    resolve !== undefined && input.includes("~@")
      ? input.replace(VIRTUAL_MODULE, (m) => resolve(m, opts.path))
      : input;
  const relative = relativizeHandSpecifiers(named, opts.path);
  const shadowed = shadowedGlobals(
    relative,
    hasMarkers(relative) ? resolveMarkers(relative).used : [],
  );
  const text = qualifyShadowedGlobals(relative, shadowed);
  if (!hasMarkers(text) && !hasSlots(text)) return text;
  const where = opts.path ?? "<ts module>";
  const self = opts.path !== undefined ? `~/${opts.path.replace(/\.tsx?$/, "")}` : undefined;
  const isSelf = (s: ImportSymbol): boolean => s.module === self;
  const isGlobal = (s: ImportSymbol): boolean => s.module === GLOBAL_MODULE;
  const { aliases, rewrites } = clashAliases(
    resolveMarkers(text, isSelf).used.filter((s) => !isGlobal(s)),
    handBindings(text),
    topLevelDeclarations(text),
    opts.path,
    (s) => modelTypes.has(bindingKey(s)),
    new Set(text.match(/(?<![\w$])_[\w$]*/g)),
    hiddenByLocals(text),
  );
  const rebound = rewrites.reduce(rebindHandImport, text);
  const hand = handBindings(rebound);
  const { text: spelled, used: spelledUsed } = resolveMarkers(rebound, isSelf, (s) => {
    if (isGlobal(s))
      return shadowed.has(s.name!) ? `${GLOBAL_MODULE}.${s.name}` : (s.name as string);
    return aliases.get(bindingKey(s)) ?? spelling(s);
  });
  const used = spelledUsed
    .filter((s) => !isGlobal(s))
    .map((s) => {
      const alias = aliases.get(bindingKey(s));
      return alias === undefined ? s : { ...s, alias };
    });

  // Merge references to one binding: a value reference anywhere wins.
  const bindings = new Map<string, Binding>();
  for (const s of used) {
    if (s.lang !== "ts")
      throw new Error(`${where}: a ${s.lang} import marker in a TypeScript module`);
    const key = `${s.module}|${s.name ?? ""}|${s.alias ?? ""}`;
    const prior = bindings.get(key);
    if (prior) prior.typeOnly &&= s.typeOnly === true;
    else bindings.set(key, { sym: s, typeOnly: s.typeOnly === true });
  }
  const lines = spelled.split("\n");
  const slots = lines.map(parseSlot);
  const plain = new Set<string>();
  for (const sym of slots.flatMap((slot) => slot?.plain ?? [])) {
    plain.add(bindingKey(sym));
    const prior = bindings.get(bindingKey(sym));
    if (prior) prior.typeOnly &&= sym.typeOnly === true;
    else bindings.set(bindingKey(sym), { sym, typeOnly: sym.typeOnly === true });
  }
  const pending = new Map<string, Binding[]>();
  for (const b of bindings.values()) {
    const from = hand.get(spelling(b.sym));
    // A plain name another module's import takes is written all the same: it
    // cannot move aside, so whoever imports the other must see the clash.
    if (from && (!plain.has(bindingKey(b.sym)) || from.has(tsSpecifier(b.sym.module, opts.path))))
      continue;
    const list = pending.get(b.sym.module) ?? [];
    list.push(b);
    pending.set(b.sym.module, list);
  }

  // Exclusive slots claim their names first; a module's open slot takes the rest.
  const claimed = new Map<number, Binding[]>();
  const take = (i: number, slot: Slot, pick: (b: Binding) => boolean): void => {
    const list = pending.get(slot.module) ?? [];
    claimed.set(i, [...(claimed.get(i) ?? []), ...list.filter(pick)]);
    pending.set(
      slot.module,
      list.filter((b) => !pick(b)),
    );
  };
  slots.forEach((s, i) => {
    if (s?.exclusive) take(i, s, (b) => b.sym.name !== undefined && s.order.includes(b.sym.name));
  });
  slots.forEach((s, i) => {
    if (s && !s.exclusive && !claimed.has(i)) take(i, s, () => true);
  });

  const out: string[] = [];
  let lastImport = -1;
  let inImport = false;
  lines.forEach((line, i) => {
    const s = slots[i];
    if (s) {
      const got = claimed.get(i) ?? [];
      if (got.length > 0)
        out.push(
          ...render(s.module, tsSpecifier(s.module, opts.path), got, s, opts.oneLineImports),
        );
      lastImport = out.length - 1;
      return;
    }
    if (line.includes(SLOT_OPEN)) throw new Error(`${where}: a slot must be a line of its own`);
    out.push(line);
    if (/^import\s/.test(line)) inImport = true;
    if (inImport) {
      lastImport = out.length - 1;
      if (/["'];?\s*$/.test(line)) inImport = false;
    }
  });

  const rest = [...pending.entries()].filter(([, l]) => l.length > 0);
  if (rest.length === 0) return out.join("\n");
  const block = rest
    .sort(([a], [b]) => (tsSpecifier(a, opts.path) < tsSpecifier(b, opts.path) ? -1 : 1))
    .flatMap(([mod, l]) =>
      render(mod, tsSpecifier(mod, opts.path), l, undefined, opts.oneLineImports),
    );
  let at = lastImport + 1;
  if (lastImport < 0) {
    at = 0;
    while (at < out.length && /^\s*\/\//.test(out[at]!)) at++;
  }
  out.splice(at, 0, ...block);
  return out.join("\n");
}

/** Fail closed: a slot that reaches an emitted file was never finalized. */
export function assertNoSlots(path: string, content: string): void {
  if (hasSlots(content)) {
    throw new Error(
      `${path}: unresolved import slot — the module was emitted without its finalizer`,
    );
  }
}
