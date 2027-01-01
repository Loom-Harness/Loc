// What a generated TypeScript project holds and nothing in it uses, read off the
// TypeScript syntax tree.  The generator leaves such code out by its own, lighter
// reading of the text (`src/generator/typescript/unreached.ts`,
// `src/generator/react/unused.ts`); this one shares nothing with it.
import path from "node:path";
import ts from "typescript";

interface Module {
  readonly declares: Map<string, ts.Node[]>;
  readonly binds: Map<string, readonly [file: string, name: string]>;
  readonly imports: string[];
  /** What runs, or passes names on, when the module loads. */
  readonly runs: ts.Node[];
}

const at = (from: string, specifier: string): string =>
  path.posix.join(path.posix.dirname(from), specifier).replace(/\.tsx?$/, "");

/** Every module of a project by its path, and what it declares and imports. */
function modulesOf(project: ReadonlyMap<string, string>): Map<string, Module> {
  const fileOf = (from: string, specifier: string): string | undefined => {
    const base = specifier.startsWith("@/") ? `src/${specifier.slice(2)}` : at(from, specifier);
    return [".ts", ".tsx"].map((e) => base + e).find((p) => project.has(p));
  };
  const out = new Map<string, Module>();
  for (const [file, text] of project) {
    if (!/\.tsx?$/.test(file)) continue;
    const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
    const m: Module = { declares: new Map(), binds: new Map(), imports: [], runs: [] };
    out.set(file, m);
    const declare = (name: string, node: ts.Node): void => {
      m.declares.set(name, [...(m.declares.get(name) ?? []), node]);
    };
    const declareAll = (name: ts.BindingName, node: ts.Node): void => {
      if (ts.isIdentifier(name)) declare(name.text, node);
      else for (const e of name.elements) if (ts.isBindingElement(e)) declareAll(e.name, node);
    };
    for (const st of tree.statements) {
      if (ts.isImportDeclaration(st) || (ts.isExportDeclaration(st) && st.moduleSpecifier)) {
        const to = fileOf(file, (st.moduleSpecifier as ts.StringLiteral).text);
        if (to === undefined) continue;
        m.imports.push(to);
        if (ts.isExportDeclaration(st)) {
          if (st.exportClause && ts.isNamedExports(st.exportClause))
            for (const e of st.exportClause.elements)
              m.binds.set(e.name.text, [to, (e.propertyName ?? e.name).text]);
          else m.binds.set(`* ${to}`, [to, "*"]);
          continue;
        }
        const clause = st.importClause;
        if (clause?.name) m.binds.set(clause.name.text, [to, "default"]);
        const named = clause?.namedBindings;
        if (named && ts.isNamespaceImport(named)) m.binds.set(named.name.text, [to, "*"]);
        else if (named)
          for (const e of named.elements)
            m.binds.set(e.name.text, [to, (e.propertyName ?? e.name).text]);
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) declareAll(d.name, d);
      } else if (
        ts.isFunctionDeclaration(st) ||
        ts.isClassDeclaration(st) ||
        ts.isInterfaceDeclaration(st) ||
        ts.isTypeAliasDeclaration(st) ||
        ts.isEnumDeclaration(st)
      ) {
        const isDefault = st.modifiers?.some((x) => x.kind === ts.SyntaxKind.DefaultKeyword);
        if (isDefault) declare("default", st);
        if (st.name) declare(st.name.text, isDefault ? ts.factory.createEmptyStatement() : st);
      } else if (ts.isExportAssignment(st)) declare("default", st);
      else if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause))
        for (const e of st.exportClause.elements) {
          // `export { a as b }` of the module's own names, or of ones it imports.
          if (e.propertyName)
            m.binds.set(e.name.text, [file, (e.propertyName as ts.Identifier).text]);
        }
      else m.runs.push(st);
    }
  }
  return out;
}

/** The modules of a project that nothing loads from `roots`: import statements,
 *  `export … from` and `import(…)`, as TypeScript's own scanner lists them. */
export function unloadedModules(
  project: ReadonlyMap<string, string>,
  roots: (file: string) => boolean,
): string[] {
  const modules = new Map(
    [...project.keys()].filter((f) => f.endsWith(".ts")).map((f) => [f.slice(0, -3), f]),
  );
  const loaded = new Set([...modules.values()].filter(roots));
  // A set visits what is added to it while it is walked.
  for (const file of loaded)
    for (const { fileName } of ts.preProcessFile(project.get(file)!, true, true).importedFiles) {
      const to = fileName.startsWith(".") ? modules.get(at(file, fileName)) : undefined;
      if (to) loaded.add(to);
    }
  return [...modules.values()].filter((f) => !loaded.has(f));
}

export interface Unused {
  /** Modules nothing loads. */
  readonly files: string[];
  /** `file name` of each top-level declaration nothing reads, in a module that is loaded.
   *  A default export counts as the module's: it is another way to import the same. */
  readonly names: string[];
}

/** What nothing reaches from `roots`, whose own exports count as used. */
export function unusedIn(
  project: ReadonlyMap<string, string>,
  roots: (file: string) => boolean,
): Unused {
  const modules = modulesOf(project);
  const loaded = new Set<string>();
  const used = new Set<string>();
  const todo: (() => void)[] = [];
  const load = (file: string): void => {
    if (loaded.has(file) || !modules.has(file)) return;
    loaded.add(file);
    const m = modules.get(file)!;
    todo.push(() => {
      for (const st of m.runs) read(file, st);
      m.imports.forEach(load);
    });
  };
  const use = (file: string, name: string): void => {
    const key = `${file} ${name}`;
    const m = modules.get(file);
    if (!m || used.has(key)) return;
    used.add(key);
    load(file);
    todo.push(() => {
      if (name === "*") for (const n of [...m.declares.keys(), ...m.binds.keys()]) use(file, n);
      else if (m.declares.has(name)) for (const node of m.declares.get(name)!) read(file, node);
      else if (m.binds.has(name)) use(...m.binds.get(name)!);
      else for (const [n, [to]] of m.binds) if (n.startsWith("* ")) use(to, name);
    });
  };
  const read = (file: string, node: ts.Node): void => {
    const m = modules.get(file)!;
    const visit = (x: ts.Node): void => {
      if (ts.isIdentifier(x)) {
        if (m.binds.has(x.text)) use(...m.binds.get(x.text)!);
        else if (m.declares.has(x.text)) use(file, x.text);
      } else if (ts.isStringLiteral(x) && x.text.startsWith(".")) {
        // `import("./pages/home")`, in a value or in a type.
        const base = at(file, x.text);
        for (const to of [`${base}.ts`, `${base}.tsx`]) if (modules.has(to)) use(to, "*");
      } else if (ts.isPropertyAccessExpression(x)) visit(x.expression);
      else ts.forEachChild(x, visit);
    };
    ts.forEachChild(node, visit);
  };
  for (const file of modules.keys()) if (roots(file)) use(file, "*");
  while (todo.length > 0) todo.pop()!();
  return {
    files: [...modules.keys()].filter((f) => !loaded.has(f)),
    names: [...modules]
      .filter(([f]) => loaded.has(f))
      .flatMap(([f, m]) => [...m.declares.keys()].map((n) => `${f} ${n}`))
      .filter((k) => !used.has(k) && !k.endsWith(" default")),
  };
}

/** The generated TypeScript projects of a system by their folder: a folder with
 *  a `package.json`, less the projects inside it. */
function projectsOf(files: ReadonlyMap<string, string>): Map<string, Map<string, string>> {
  const folders = [...files.keys()]
    .filter((p) => p.endsWith("/package.json"))
    .map((p) => p.slice(0, -"package.json".length))
    .sort((a, b) => b.length - a.length);
  const out = new Map<string, Map<string, string>>(folders.map((f) => [f, new Map()]));
  for (const [file, text] of files) {
    const folder = folders.find((f) => file.startsWith(f));
    if (folder) out.get(folder)!.set(file.slice(folder.length), text);
  }
  return out;
}

/** Serves each of its metrics by declaring it, whoever counts in it. */
const METRICS = "platform/obs/metrics.ts";

const YOURS = "This file is yours";
const holdsHandWritten = (project: ReadonlyMap<string, string>): boolean =>
  [...project.values()].some((text) => text.includes(YOURS));

/** The reasons a module of a node project may stay with nothing loading it.  What it
 *  loads itself stays with it. */
export const NODE_KEPT: Readonly<
  Record<string, (file: string, project: ReadonlyMap<string, string>) => boolean>
> = {
  "an aggregate the model declares, by its repository": (f) => f.endsWith(".repository.ts"),
  "a value object or domain service the model declares": (f, project) =>
    /\/(?:value-objects|services)\.ts$/.test(f) && /^export (?:class|const)/m.test(project.get(f)!),
  "the clients of a resource the model declares": (f) => f.startsWith("platform/resources/"),
  "a module the docs offer to a hand-written file (docs/extern.md)": (f, project) =>
    /^platform\/(?:work|fetch-outside|auth\/(?:callers|user-types|verifier))\.ts$/.test(f) &&
    holdsHandWritten(project),
};

/** The reasons a module of a React project may stay with nothing loading it.  What it
 *  reads itself stays with it. */
export const REACT_KEPT: Readonly<Record<string, RegExp>> = {
  "a component the model declares": /^src\/components\/[\w-]+\.tsx$/,
  "the theme the model declares": /^src\/theme\.ts$/,
  "a store the model declares": /^src\/stores\//,
  "a function the model declares": /^src\/lib\/_extern\//,
};
/** A file of the component library is written whole or not at all, as shadcn installs it. */
const LIBRARY = /^src\/components\/ui\//;

/** `package.json name` of each runtime dependency that no file of a project names. */
function unnamedPackages(project: ReadonlyMap<string, string>): string[] {
  const { dependencies = {} } = JSON.parse(project.get("package.json")!) as {
    dependencies?: Record<string, string>;
  };
  const named = new Set(
    [...project]
      .filter(([p]) => !p.endsWith(".json"))
      .flatMap(([, t]) => [...t.matchAll(/["']((?:@[\w.-]+\/)?[\w.-]+)[^"'\n]*["']/g)])
      .map((m) => m[1]!),
  );
  return Object.keys(dependencies)
    .filter((name) => !named.has(name))
    .map((name) => `package.json ${name}`);
}

export interface UnusedEmission {
  readonly node: number;
  readonly react: number;
  readonly unused: string[];
}

/** What the live projects of a system ship that nothing uses and no reason keeps. */
export function unusedEmission(files: ReadonlyMap<string, string>): UnusedEmission {
  let node = 0;
  let react = 0;
  const unused: string[] = [];
  for (const [folder, project] of projectsOf(files)) {
    const manifest = project.get("package.json")!;
    if (project.has("host/index.ts")) {
      node++;
      const entries = new Set(manifest.match(/[\w./-]+\.ts\b/g));
      const kept = Object.values(NODE_KEPT);
      const root = (f: string): boolean =>
        entries.has(f) ||
        kept.some((k) => k(f, project)) ||
        /\.(?:config|test)\.ts$/.test(f) ||
        project.get(f)!.includes(YOURS) ||
        // The tool configs name the schema and the test set-up as text.
        [...project].some(([p, t]) => p.endsWith(".config.ts") && t.includes(f));
      const loose = unloadedModules(project, root);
      const helpers = unusedIn(project, (f) => !/^platform\//.test(f) || f === METRICS || root(f));
      unused.push(...[...loose, ...helpers.names].map((n) => folder + n));
    } else if (project.has("src/main.tsx") && manifest.includes('"tw-animate-css"')) {
      react++;
      const sources = new Map([...project].filter(([p]) => /^(?:src|e2e)\//.test(p)));
      const kept = Object.values(REACT_KEPT);
      const found = unusedIn(
        sources,
        (f) =>
          // The page loads the entry, and the code highlighter beside it.
          project.get("index.html")?.includes(`"/${f}"`) === true ||
          f.endsWith(".d.ts") ||
          f.startsWith("e2e/") ||
          kept.some((k) => k.test(f)) ||
          sources.get(f)!.includes(YOURS),
      );
      const names = found.names.filter((n) => !LIBRARY.test(n));
      // What a hand-written file imports is not there to be read.
      if (!holdsHandWritten(project)) names.push(...unnamedPackages(project));
      unused.push(...[...found.files, ...names].map((n) => folder + n));
    }
  }
  return { node, react, unused };
}
