import { dropTsComments } from "../../util/ts-scan.js";
import { EXTERN_FUNCTION_DIR } from "../_frontend/extern-shim.js";

// ---------------------------------------------------------------------------
// What a React project holds and nothing in it uses.
//
// An api module offers a hook per read and write of its aggregate and the
// helpers under `src/lib` serve every kind of form, while a page uses a few of
// them.  Which ones is known only when every page is there, so the project is
// written in full and this last step leaves out the declarations and the files
// nothing reaches from the files `index.html` loads.
//
// Taken whole: the pages, components, stores and theme, which the model declares; the
// browser tests under `e2e/`, whose page objects name request types; the
// component library under `src/components/ui`, a file at a time, as shadcn
// installs it; and the contracts of the hand-written modules,
// which are all that such a module is offered (docs/extern.md).
// ---------------------------------------------------------------------------

/** The modules written for the generated pages to use: pruned by declaration. */
const PRUNED = /^src\/(?:api|auth|lib|platform)\/|^src\/(?:App\.tsx|i18n(?:\.params)?\.ts)$/;
const isPruned = (path: string): boolean =>
  PRUNED.test(path) && !path.startsWith(`${EXTERN_FUNCTION_DIR}/`);
/** Reached as a whole file or left out. */
const ON_DEMAND = /^src\/components\/ui\/|^src\/theme\.ts$/;

const STATEMENT = /^[A-Za-z_$]/;
const DECLARATION =
  /^(?:export )?(?:abstract |async )?(?:const|let|function\*?|class|interface|type|enum) ([\w$]+)/;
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

const isImport = (s: Statement): boolean =>
  s.name === undefined && s.lines.some((l) => /^(?:import\b|export (?:type )?[{*])/.test(l));

const words = (s: Statement): string[] => dropTsComments(s.lines.join("\n")).match(WORD) ?? [];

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
const PAGE_FILE = /["']\/(src\/[^"']+)["']/g;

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
    return used.length > 0 ? `${verb} { ${used.join(", ")} }${from};` : GONE;
  });
}

/** Leaves out of `files`, in place, every declaration and module that nothing
 *  reaches.  `kept` are more files taken whole, reached or not. */
export function dropUnused(
  files: Map<string, string> & { replace(path: string, text: string): unknown },
  kept: ReadonlySet<string> = new Set(),
): void {
  const code = [...files.keys()].filter((p) => /^(?:src|e2e)\/.*\.tsx?$/.test(p));
  const pruned = new Set(code.filter((p) => isPruned(p) && !kept.has(p)));
  const modules = new Map(code.map((p) => [p, moduleOf(files, p)]));
  const reached = new Set(
    code.filter((p) => kept.has(p) || !(isPruned(p) || ON_DEMAND.test(p))).map((p) => at(p)),
  );
  for (const [, path] of (files.get("index.html") ?? "").matchAll(PAGE_FILE))
    if (modules.has(path!)) reached.add(at(path!));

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
      for (const word of words(s)) {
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
    const read = new Set(left.filter((s) => !isImport(s)).flatMap(words));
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
  dropTexts(files, leftOut);
}

const textKeys = (text: string): string[] =>
  [...text.matchAll(/\bt(?:Rich)?\(\s*"([^"]+)"/g)].map((m) => m[1]!);

/** Leaves a text out of the catalogs when only code of `leftOut` shows it.  Every
 *  other key stays: one the server names is looked up by the code it sent. */
function dropTexts(
  files: Map<string, string> & { replace(path: string, text: string): unknown },
  leftOut: readonly string[],
): void {
  const shown = new Set([...files].flatMap(([p, t]) => (/\.tsx?$/.test(p) ? textKeys(t) : [])));
  const gone = new Set(leftOut.flatMap(textKeys).filter((k) => !shown.has(k)));
  if (gone.size === 0) return;
  for (const [path, catalog] of [...files]) {
    if (!/^src\/locales\/[^/]+\.json$/.test(path)) continue;
    const kept = Object.entries(JSON.parse(catalog)).filter(([key]) => !gone.has(key));
    files.replace(path, `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`);
  }
}

/** Leaves out of `package.json` the packages no file of the project names.  The tools of
 *  `devDependencies` are run, not imported, and stay. */
export function dropPackages(
  files: ReadonlyMap<string, string> & { replace(path: string, text: string): unknown },
): void {
  const code = [...files].flatMap(([p, t]) => (p.endsWith(".json") ? [] : [t])).join("\n");
  const manifest = JSON.parse(files.get("package.json")!) as { dependencies: object };
  const named = Object.entries(manifest.dependencies).filter(([name]) =>
    ['"', "/"].some((end) => code.includes(`"${name}${end}`)),
  );
  manifest.dependencies = Object.fromEntries(named);
  files.replace("package.json", `${JSON.stringify(manifest, null, 2)}\n`);
}
