import { dropTsComments, dropTsTexts } from "../../util/ts-scan.js";

// ---------------------------------------------------------------------------
// What a generated TypeScript project holds and nothing in it uses.
//
// Which declarations are used is known only when every file is there.  This follows the
// names from the files that are always taken, by a light reading of the text: the
// top-level statements of each module and the words in them.  The census that checks the
// result reads the syntax tree instead (`test/_helpers/unused-emission.ts`).
// ---------------------------------------------------------------------------

const STATEMENT = /^[A-Za-z_$]/;
const DECLARATION =
  /^(?:export )?(?:declare )?(?:abstract |async )?(?:const|let|function\*?|class|interface|type|enum) ([\w$]+)/;
const NAMES_FROM = /^(?:import|export)\b[^"{}]*\{([^}]*)\} from "([^"]+)";$/;
const NAMED = /^(import type|import|export type|export) \{([^}]*)\}( from "[^"]+")?;$/m;
/** Stands for an import line that is left out, until the lines are joined. */
const GONE = "\u0000";
const WORD = /[A-Za-z_$][\w$]*/g;

interface Statement {
  readonly lines: readonly string[];
  /** The name it declares; undefined for an import, a comment of the file, the
   *  default export or a statement that runs, all of which come with the file. */
  readonly name?: string;
}

interface Module {
  readonly statements: readonly Statement[];
  /** What each imported or passed-on name is, by the name it has here. */
  readonly bindings: ReadonlyMap<string, { readonly from: string; readonly name: string }>;
  /** Every module it imports or passes on. */
  readonly imports: readonly string[];
  /** The ones it takes with every name: `import * as`, `export *`, `import(…)`. */
  readonly whole: readonly string[];
}

/** The top-level statements of `text`: each starts at the left margin and takes
 *  the comment directly above it. */
function statementsOf(text: string): Statement[] {
  const out: { lines: string[]; name?: string }[] = [];
  let comment: string[] = [];
  let open: { lines: string[]; name?: string } | undefined;
  const flush = (): void => {
    if (comment.length > 0) out.push({ lines: comment });
    comment = [];
  };
  for (const line of text.split("\n")) {
    if (STATEMENT.test(line)) {
      open = { lines: [...comment, line] };
      const name = DECLARATION.exec(line)?.[1];
      if (name) open.name = name;
      comment = [];
      out.push(open);
    } else if (/^(?:\/\/|\/\*)/.test(line)) {
      flush();
      open = undefined;
      comment = [line];
    } else if (comment.length > 0 && open === undefined) {
      comment.push(line);
      if (line === "") flush();
    } else if (open) open.lines.push(line);
    else out.push({ lines: [line] });
  }
  flush();
  return out;
}

const jsx = (path: string): boolean => path.endsWith("x");

const isImport = (s: Statement): boolean =>
  s.name === undefined && s.lines.some((l) => /^(?:import\b|export (?:type )?[{*])/.test(l));

const MEMBER = /(?<!\.)\??\.\s*[A-Za-z_$][\w$]*/g;

/** The words of `s` that may name a declaration: no member's name, and in a module without
 *  JSX, where a quote opens a text, none of a text. */
function words(s: Statement, jsx: boolean): string[] {
  const text = s.lines.join("\n");
  const code = jsx ? dropTsComments(text) : dropTsTexts(text);
  return code.replace(MEMBER, " ").match(WORD) ?? [];
}

/** The file `specifier` names in the module at `from`. */
function fileOf(
  files: ReadonlyMap<string, string>,
  from: string,
  specifier: string,
): string | undefined {
  let path: string;
  if (specifier.startsWith("@/")) path = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith(".")) {
    const at = from.split("/").slice(0, -1);
    for (const part of specifier.split("/")) {
      if (part === "..") at.pop();
      else if (part !== ".") at.push(part);
    }
    path = at.join("/");
  } else return undefined;
  return ["", ".ts", ".tsx"].map((e) => path + e).find((p) => files.has(p));
}

const SPECIFIER = /\b(?:from|import)\s*\(?\s*"([^"]+)"/g;
const WHOLE = /(?:\*\s*(?:as\s+[\w$]+\s+)?from|\bimport\s*\((?:\s*\/\*.*?\*\/)?)\s*"([^"]+)"/g;

function moduleOf(files: ReadonlyMap<string, string>, path: string): Module {
  const text = files.get(path)!;
  const bindings = new Map<string, { from: string; name: string }>();
  const statements = statementsOf(text);
  for (const { lines, name } of statements) {
    if (name !== undefined) continue;
    const [, names, specifier] =
      NAMES_FROM.exec(dropTsComments(lines.join("\n")).replace(/\s+/g, " ").trim()) ?? [];
    const from = specifier && fileOf(files, path, specifier);
    if (!from) continue;
    for (const part of (names ?? "").split(",")) {
      const [given, local = given] = part
        .trim()
        .replace(/^type /, "")
        .split(" as ");
      if (given) bindings.set(local!, { from, name: given });
    }
  }
  const named = (specifiers: RegExp): string[] =>
    [...text.matchAll(specifiers)].flatMap(([, s]) => fileOf(files, path, s!) ?? []);
  return { statements, bindings, imports: named(SPECIFIER), whole: named(WHOLE) };
}

/** `path` and the name a module declares, or the module alone. */
const at = (path: string, name = ""): string => `${path}#${name}`;

/** An import or a passing-on of the module at `path` with the names that are used. */
function onlyUsed(
  statement: string,
  path: string,
  reached: ReadonlySet<string>,
  read: Set<string>,
): string {
  return statement.replace(NAMED, (line, verb: string, list: string, from: string = "") => {
    const names = list
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    const used = names.filter((n) => {
      const [given, local = given] = n.replace(/^type /, "").split(" as ");
      if (verb.startsWith("import")) return read.has(local!);
      if (!reached.has(at(path, local))) return false;
      if (from === "") read.add(given!);
      return true;
    });
    if (used.length === names.length) return line;
    if (used.length === 0) return GONE;
    return list.includes("\n") && used.length > 1
      ? `${verb} {\n${used.map((n) => `  ${n},\n`).join("")}}${from};`
      : `${verb} { ${used.join(", ")} }${from};`;
  });
}

/** How each code file of a project is taken: `entry`, whole and always; `whole`, whole
 *  once something reaches it; `declarations`, by the ones something reaches. */
export type Taken = "entry" | "whole" | "declarations";

export type Files = Map<string, string> & { replace(path: string, text: string): unknown };

/** Leaves out of `files`, in place, every declaration and module that nothing reaches, and
 *  answers the text of each file that lost something.  `taken` answers undefined for a
 *  file that is no code of the project. */
export function dropUnreachedCode(
  files: Files,
  taken: (path: string) => Taken | undefined,
): string[] {
  const how = new Map(
    [...files.keys()].flatMap((p) => {
      const as = taken(p);
      return as === undefined ? [] : [[p, as] as const];
    }),
  );
  const code = [...how.keys()];
  const pruned = new Set(code.filter((p) => how.get(p) === "declarations"));
  const modules = new Map(code.map((p) => [p, moduleOf(files, p)]));
  const reached = new Set(code.filter((p) => how.get(p) === "entry").map((p) => at(p)));

  const reachNamed = (path: string, name: string): void => {
    const m = modules.get(path)!;
    const passed = m.bindings.get(name);
    reached.add(at(path, name));
    if (passed && modules.has(passed.from)) reachNamed(passed.from, passed.name);
  };
  // A set visits what is added to it while it is walked.
  for (const node of reached) {
    const [path, name] = node.split("#") as [string, string];
    const m = modules.get(path)!;
    reached.add(at(path));
    const named = new Set([...m.bindings.values()].map((b) => b.from));
    if (name === "")
      for (const from of m.imports)
        if (modules.has(from) && !(pruned.has(path) && named.has(from))) reached.add(at(from));
    if (name === "")
      for (const from of m.whole) {
        const all = modules.get(from);
        for (const s of all?.statements ?? []) if (s.name) reached.add(at(from, s.name));
        for (const passed of all?.bindings.keys() ?? []) reachNamed(from, passed);
      }
    if (!pruned.has(path)) {
      for (const b of m.bindings.values()) if (modules.has(b.from)) reachNamed(b.from, b.name);
      continue;
    }
    for (const s of m.statements) {
      if ((s.name ?? "") !== name) continue;
      if (isImport(s)) continue;
      for (const word of words(s, jsx(path))) {
        if (word === s.name) continue;
        const b = m.bindings.get(word);
        if (b && modules.has(b.from)) reachNamed(b.from, b.name);
        else if (m.statements.some((o) => o.name === word)) reached.add(at(path, word));
      }
    }
  }

  const leftOut: string[] = [];
  for (const path of code) {
    if (!reached.has(at(path))) {
      leftOut.push(files.get(path)!);
      files.delete(path);
      continue;
    }
    if (!pruned.has(path)) continue;
    const left = modules
      .get(path)!
      .statements.filter((s) => s.name === undefined || reached.has(at(path, s.name)));
    const read = new Set(left.filter((s) => !isImport(s)).flatMap((s) => words(s, jsx(path))));
    // Last statement first: a name passed on is one the import above it needs.
    const lines: string[] = [];
    for (const s of left.reverse()) {
      const own = s.lines.join("\n");
      lines.push(isImport(s) ? onlyUsed(own, path, reached, read) : own);
    }
    const text = lines.reverse().join("\n").replaceAll(`${GONE}\n`, "");
    if (text === files.get(path)) continue;
    leftOut.push(files.get(path)!);
    files.replace(path, `${text.trimEnd()}\n`);
  }
  return leftOut;
}
