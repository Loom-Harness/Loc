// Type-check many generated projects in one process.
//
// `npx tsc` per project spends most of its time on the libraries.  Here the
// projects of a batch are one TypeScript program over an in-memory file map:
// the library files are parsed once per process, and every project resolves its
// packages from one shared install.
//
// The install is the union of the batch's dependency sets, so an import a
// project does not declare would resolve.  `undeclaredImports` closes that: a
// package a file names must be in its own project's `package.json`.
//
// Most of a generated project is the same in every project.  A file whose text
// and whose imports, transitively, are the same in two projects is ONE module
// here, parsed and checked once, and its verdict is every owner's.  Nothing that
// could change the verdict differs, so nothing is lost.

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type * as TS from "typescript";
import { installGeneratedProject } from "../e2e/support/npm-install.js";

export type ProjectKind = "node" | "react";

export interface Project {
  readonly id: string;
  /** Project-relative path → text. */
  readonly files: ReadonlyMap<string, string>;
}

export interface TypeError_ {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly code: number;
  readonly message: string;
}

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const packageJson = (p: Project): PackageJson =>
  JSON.parse(p.files.get("package.json") ?? "{}") as PackageJson;

const depsOf = (p: Project): Record<string, string> => {
  const pkg = packageJson(p);
  return { ...pkg.dependencies, ...pkg.devDependencies };
};

/** Sources the project's own `tsc` covers: its tests and tool configs run under
 *  their own runners and are compiled by the corpus gate. */
const isSource = (f: string): boolean =>
  /\.tsx?$/.test(f) && !/^e2e\/|\.d\.ts$|^(?:drizzle|tsup|vite|vitest)\.config\.ts$/.test(f);

/** A file another may import: a source, a declaration file or a JSON module. */
const isModule = (f: string): boolean => isSource(f) || /\.(d\.ts|json)$/.test(f);

const packageOf = (spec: string): string =>
  spec
    .split("/")
    .slice(0, spec.startsWith("@") ? 2 : 1)
    .join("/");

const isLocal = (spec: string): boolean => /^(\.|@\/)/.test(spec);

/** Resolve a relative or `@/` specifier to a file of the same project. */
function resolveLocal(files: ReadonlyMap<string, string>, from: string, spec: string) {
  const base = spec.startsWith("@/")
    ? `src/${spec.slice(2)}`
    : path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  const stem = base.replace(/\.jsx?$/, "");
  return [base, `${stem}.ts`, `${stem}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((c) =>
    files.has(c),
  );
}

/** A generated file, standing for every project that has it with the same
 *  imports behind it. */
interface Module {
  readonly file: string;
  readonly project: Project;
  readonly keys: (file: string) => string;
  readonly owners: string[];
}

export class TypeChecker {
  private root: string | undefined;
  private ts!: typeof TS;
  private readonly parsed = new Map<string, TS.SourceFile>();
  private readonly clean = new Set<string>();
  private readonly scanned = new Map<string, readonly string[]>();

  constructor(private readonly kind: ProjectKind) {}

  /** Install the union of `projects`' dependencies.  Two projects of one kind
   *  asking for different versions of a package is a harness error: the
   *  verdicts would not be the generated project's own. */
  install(projects: readonly Project[]): void {
    const deps: Record<string, string> = {};
    for (const p of projects) {
      for (const [name, version] of Object.entries(depsOf(p))) {
        if (deps[name] !== undefined && deps[name] !== version) {
          throw new Error(`${p.id}: ${name}@${version}, another project has ${deps[name]}`);
        }
        deps[name] = version;
      }
    }
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), `loom-sweep-${this.kind}-`));
    fs.writeFileSync(
      path.join(this.root, "package.json"),
      JSON.stringify({ name: "sweep-deps", private: true, type: "module", dependencies: deps }),
    );
    installGeneratedProject(this.root, { timeout: 300_000 });
    this.ts = createRequire(path.join(this.root, "package.json"))("typescript") as typeof TS;
  }

  /** The module specifiers a file's imports and re-exports name. */
  private specifiers(text: string): readonly string[] {
    let found = this.scanned.get(text);
    if (!found) {
      found = this.ts.preProcessFile(text, true, true).importedFiles.map((f) => f.fileName);
      this.scanned.set(text, found);
    }
    return found;
  }

  /** Every package a source file imports that its project does not declare. */
  undeclaredImports(p: Project): string[] {
    const declared = depsOf(p);
    const out = new Set<string>();
    for (const [f, text] of p.files) {
      if (!isSource(f)) continue;
      for (const s of this.specifiers(text)) {
        if (/^(\.|node:|@\/)/.test(s)) continue;
        const pkg = packageOf(s);
        if (!(pkg in declared) && !(`@types/${pkg}` in declared)) out.add(`${f}: ${pkg}`);
      }
    }
    return [...out].sort();
  }

  /** A key per file of a project, that changes when the file or anything it
   *  imports, transitively, changes. */
  private closureKeys(files: ReadonlyMap<string, string>): (file: string) => string {
    const keys = new Map<string, string>();
    const visit = (f: string, seen: Set<string>): void => {
      if (seen.has(f)) return;
      seen.add(f);
      if (f.endsWith(".json")) return;
      for (const s of this.specifiers(files.get(f)!)) {
        const target = isLocal(s) ? resolveLocal(files, f, s) : undefined;
        if (target) visit(target, seen);
      }
    };
    return (file) => {
      let key = keys.get(file);
      if (key === undefined) {
        const seen = new Set<string>();
        visit(file, seen);
        const h = crypto.createHash("sha256");
        for (const f of [...seen].sort()) h.update(`${f}\0${files.get(f)}\0`);
        key = h.digest("hex").slice(0, 24);
        keys.set(file, key);
      }
      return key;
    };
  }

  dispose(): void {
    if (this.root) fs.rmSync(this.root, { recursive: true, force: true });
  }

  /** Every diagnostic of every project, as strict `tsc --noEmit` reports it. */
  check(projects: readonly Project[]): TypeError_[] {
    const { ts, root } = this;
    if (root === undefined) throw new Error("install() first");
    const base = `${root}/modules/`;
    // One module per distinct closure: `owners` are the projects it stands for.
    const modules = new Map<string, Module>();
    for (const p of projects) {
      const keys = this.closureKeys(p.files);
      for (const f of p.files.keys()) {
        if (!isModule(f)) continue;
        const abs = `${base}${keys(f)}/${f}`;
        const known = modules.get(abs);
        if (known) known.owners.push(p.id);
        else modules.set(abs, { file: f, project: p, keys, owners: [p.id] });
      }
    }
    const options = this.options(projects);
    const host = ts.createCompilerHost(options);
    const source = host.getSourceFile.bind(host);
    const exists = host.fileExists.bind(host);
    const read = host.readFile.bind(host);
    const text = (abs: string): string | undefined => {
      const m = modules.get(abs);
      return m?.project.files.get(m.file);
    };
    host.getCurrentDirectory = () => root;
    host.realpath = (f) => f;
    host.readFile = (f) => text(f) ?? read(f);
    host.fileExists = (f) => modules.has(f) || (!f.startsWith(base) && exists(f));
    // A parsed library outlives the program, and so does a module most projects
    // have (a module's path names its content).  Keeping the rest would hold
    // every cell's own syntax trees until the sweep ends.
    host.getSourceFile = (f, v) => {
      const kept = this.parsed.get(f);
      if (kept) return kept;
      const own = text(f);
      const sf = own === undefined ? source(f, v) : ts.createSourceFile(f, own, v, true);
      if (sf && (own === undefined || modules.get(f)!.owners.length > projects.length / 2))
        this.parsed.set(f, sf);
      return sf;
    };
    host.resolveModuleNameLiterals = (literals, from, _r, opts) =>
      literals.map((l) => {
        const m = modules.get(from);
        if (!m || !isLocal(l.text)) return ts.resolveModuleName(l.text, from, opts, host);
        const target = resolveLocal(m.project.files, m.file, l.text);
        if (target === undefined) return { resolvedModule: undefined };
        return {
          resolvedModule: {
            resolvedFileName: `${base}${m.keys(target)}/${target}`,
            extension: path.posix.extname(target),
          },
        };
      });

    const program = ts.createProgram(
      [...modules.keys()].filter((f) => !f.endsWith(".json")),
      options,
      host,
    );
    const out: TypeError_[] = [];
    for (const [abs, m] of modules) {
      if (this.clean.has(abs) || !isSource(m.file)) continue;
      const sf = program.getSourceFile(abs)!;
      const found = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)];
      if (found.length === 0) this.clean.add(abs);
      for (const d of found) {
        for (const id of m.owners) {
          out.push({
            id,
            file: m.file,
            line: sf.getLineAndCharacterOfPosition(d.start ?? 0).line + 1,
            code: d.code,
            message: ts.flattenDiagnosticMessageText(d.messageText, " "),
          });
        }
      }
    }
    return out;
  }

  /** The options of the generated `tsconfig.json`, which every project of a
   *  kind emits alike.  `@/` is resolved per project above, so `paths`, which
   *  one program could spell for one project only, is dropped. */
  private options(projects: readonly Project[]): TS.CompilerOptions {
    const texts = new Set(projects.map((p) => p.files.get("tsconfig.json")));
    if (texts.size !== 1) throw new Error("the projects of a batch differ in tsconfig.json");
    const { compilerOptions } = JSON.parse([...texts][0]!) as {
      compilerOptions: Record<string, unknown>;
    };
    const { paths: _, ...json } = compilerOptions;
    const { options, errors } = this.ts.convertCompilerOptionsFromJson(json, this.root!);
    if (errors.length > 0) throw new Error(`tsconfig.json: ${String(errors[0]!.messageText)}`);
    return options;
  }
}
