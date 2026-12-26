// Who calls whom in a generated node backend, resolved by the TypeScript checker.
//
// A gate, a scope or a mask protects a request only when the request's own code
// runs it.  Text cannot tell: `closeTicket` in `ticket.gates.ts` spells its
// refusal whether or not a body calls it.  So a census asks this module which
// functions the app reaches from `host/index.ts`, and which calls a body makes.
//
// The checker runs over the emitted files alone, without the project's packages:
// a name from a package has no type, a name from the project resolves through
// imports, re-exports, constructors and repository ports.  What it cannot
// resolve is not a call, so an unknown spelling fails a census, never passes it.

import * as path from "node:path";
import ts from "typescript";

/** One function of the app: a top-level function, a class member, a route's
 *  handler, or a module's own top-level code.  A closure belongs to the function
 *  it is written in. */
export interface Body {
  /** Project-relative path (`support/dispatch.ts`). */
  readonly file: string;
  /** The function's name; a route handler's `operationId`, else its path. */
  readonly label: string;
  /** The class declaring it, for a member. */
  readonly owner?: string;
  readonly node: ts.Node;
  readonly calls: readonly Call[];
}

export interface Call {
  readonly node: ts.CallExpression;
  /** What the callee resolves to: every declaration of its symbol. */
  readonly targets: readonly ts.Declaration[];
}

export interface NodeCalls {
  /** The path of the project in the emission (`d/`). */
  readonly root: string;
  readonly bodies: readonly Body[];
  /** Whether the running app gets to `body`. */
  reached(body: Body): boolean;
  /** The body a declaration is, if it is one. */
  bodyOf(node: ts.Node): Body | undefined;
  /** The innermost body holding a line (1-based) of a file. */
  bodyAt(file: string, line: number): Body | undefined;
  /** The declarations `name` resolves to. */
  declarationsOf(name: ts.Node): readonly ts.Declaration[];
}

/** The names the project's code uses of the standard library, in the few shapes
 *  that carry a project type through (`Promise`, an array's items). */
const LIB = `
interface Array<T> { [n: number]: T; length: number; [Symbol.iterator](): Iterator<T>; map<U>(f: (v: T, i: number) => U): U[]; filter(f: (v: T) => unknown): T[]; find(f: (v: T) => unknown): T | undefined; at(i: number): T | undefined }
interface ReadonlyArray<T> { readonly [n: number]: T; readonly length: number; [Symbol.iterator](): Iterator<T>; map<U>(f: (v: T, i: number) => U): U[]; filter(f: (v: T) => unknown): T[]; find(f: (v: T) => unknown): T | undefined; at(i: number): T | undefined }
interface Iterator<T> { next(): { done: boolean; value: T } }
interface Iterable<T> { [Symbol.iterator](): Iterator<T> }
interface SymbolConstructor { readonly iterator: unique symbol }
declare var Symbol: SymbolConstructor;
interface PromiseLike<T> { then<R>(f: (v: T) => R | PromiseLike<R>): PromiseLike<R> }
interface Promise<T> { then<R>(f: (v: T) => R | PromiseLike<R>): Promise<R>; catch(f: (e: unknown) => unknown): Promise<T>; finally(f: () => unknown): Promise<T> }
interface PromiseConstructor { new <T>(f: (y: (v: T) => void, n: (e: unknown) => void) => void): Promise<T>; all<T>(v: readonly (T | PromiseLike<T>)[]): Promise<T[]>; resolve<T>(v: T): Promise<T> }
declare var Promise: PromiseConstructor;
interface Map<K, V> { get(k: K): V | undefined; set(k: K, v: V): Map<K, V>; values(): Iterable<V>; has(k: K): boolean }
interface MapConstructor { new <K, V>(v?: unknown): Map<K, V> }
declare var Map: MapConstructor;
interface Boolean {} interface Function {} interface CallableFunction {} interface NewableFunction {}
interface IArguments {} interface Number {} interface Object {} interface RegExp {} interface String {}
type Awaited<T> = T extends PromiseLike<infer U> ? Awaited<U> : T;
type Partial<T> = { [K in keyof T]?: T[K] };
type Pick<T, K extends keyof T> = { [P in K]: T[P] };
type Exclude<T, U> = T extends U ? never : T;
type Extract<T, U> = T extends U ? T : never;
type Omit<T, K> = Pick<T, Exclude<keyof T, K>>;
type NonNullable<T> = T & {};
type Record<K extends string, T> = { [P in K]: T };
type Parameters<T> = T extends (...a: infer P) => unknown ? P : never;
type ReturnType<T> = T extends (...a: never[]) => infer R ? R : never;
`;

const OPTIONS: ts.CompilerOptions = {
  noLib: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  types: [],
};

/** Parsed files, by path and text: most of a project is the same in every app. */
const PARSED = new Map<string, ts.SourceFile>();
function parsed(file: string, text: string): ts.SourceFile {
  const hit = PARSED.get(file);
  if (hit?.text === text) return hit;
  const made = ts.createSourceFile(file, text, OPTIONS.target!, true);
  PARSED.set(file, made);
  return made;
}

/** The node backends of an emission: the folders that hold a `host/index.ts`. */
export const nodeRoots = (files: ReadonlyMap<string, string>): string[] =>
  [...files.keys()]
    .filter((p) => p.endsWith("host/index.ts") && files.has(p.replace(/index\.ts$/, "app.ts")))
    .map((p) => p.slice(0, -"host/index.ts".length))
    .sort();

const APP = "/app/";
const LIB_FILE = "/lib.d.ts";

const isRuntimeSource = (p: string): boolean =>
  p.endsWith(".ts") &&
  !/\.(test|spec|config)\.ts$/.test(p) &&
  !/^(e2e|tests?|web|migrations?)\//.test(p);

export function nodeCalls(files: ReadonlyMap<string, string>, root: string): NodeCalls {
  const texts = new Map<string, string>([[LIB_FILE, LIB]]);
  for (const [p, text] of files) {
    if (p.startsWith(root) && isRuntimeSource(p.slice(root.length)))
      texts.set(APP + p.slice(root.length), text);
  }
  const program = ts.createProgram([...texts.keys()], OPTIONS, {
    getSourceFile: (f) => (texts.has(f) ? parsed(f, texts.get(f)!) : undefined),
    getDefaultLibFileName: () => LIB_FILE,
    writeFile: () => {},
    getCurrentDirectory: () => APP,
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (f) => texts.has(f),
    readFile: (f) => texts.get(f),
    directoryExists: (d) => d === "/" || `${d}/`.startsWith(APP),
    getDirectories: () => [],
  });
  const checker = program.getTypeChecker();

  const symbolAt = (name: ts.Node): ts.Symbol | undefined => {
    const s =
      ts.isIdentifier(name) && ts.isShorthandPropertyAssignment(name.parent)
        ? checker.getShorthandAssignmentValueSymbol(name.parent)
        : checker.getSymbolAtLocation(name);
    return s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  };
  const declarationsOf = (name: ts.Node): readonly ts.Declaration[] =>
    symbolAt(name)?.declarations ?? [];

  // The bodies, and what each refers to.
  interface Open {
    readonly body: Body;
    readonly calls: Call[];
    readonly names: ts.Node[];
    /** Bodies written inside it that run with it (its routes). */
    readonly inner: Body[];
  }
  const open: Open[] = [];
  const byNode = new Map<ts.Node, Body>();
  /** What a body can be called by.  Any other name leads to none, so it is not
   *  worth the checker's time: most names are locals and columns. */
  const callable = new Set<string>();
  const begin = (file: string, label: string, node: ts.Node, owner?: string): Open => {
    callable.add(label);
    const calls: Call[] = [];
    const o: Open = {
      body: { file, label, node, calls, ...(owner ? { owner } : {}) },
      calls,
      names: [],
      inner: [],
    };
    open.push(o);
    byNode.set(node, o.body);
    return o;
  };
  /** Whoever implements a port's method, by class name and member. */
  const implementers = new Map<ts.Declaration, ts.ClassDeclaration[]>();

  const visit = (node: ts.Node, into: Open, file: string): void => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const names = ts.isImportDeclaration(node)
        ? node.importClause?.namedBindings
        : node.exportClause;
      if (names && !ts.isNamespaceImport(names) && !ts.isNamespaceExport(names))
        for (const n of names.elements) if (n.propertyName) callable.add(n.name.text);
      if (node.moduleSpecifier && !(ts.isImportDeclaration(node) && node.importClause?.isTypeOnly))
        into.names.push(node.moduleSpecifier);
      return;
    }
    if (ts.isClassDeclaration(node)) {
      const owner = node.name?.text ?? "";
      const cls = begin(file, owner, node, owner);
      for (const h of node.heritageClauses ?? []) {
        for (const t of h.types) {
          for (const d of declarationsOf(t.expression)) {
            implementers.set(d, [...(implementers.get(d) ?? []), node]);
          }
          if (h.token === ts.SyntaxKind.ExtendsKeyword) visit(t.expression, cls, file);
        }
      }
      for (const m of node.members) {
        if (ts.isMethodDeclaration(m) || ts.isAccessor(m)) {
          const own = begin(file, m.name.getText(), m, owner);
          ts.forEachChild(m, (c) => visit(c, own, file));
        } else ts.forEachChild(m, (c) => visit(c, cls, file));
      }
      return;
    }
    if (ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent)) {
      const own = begin(file, node.name?.text ?? "default", node);
      ts.forEachChild(node, (c) => visit(c, own, file));
      return;
    }
    if (ts.isVariableDeclaration(node) && ts.isSourceFile(node.parent.parent.parent)) {
      const own = begin(file, node.name.getText(), node);
      if (node.initializer) visit(node.initializer, own, file);
      // The module evaluates it as it loads, unless it only defines a function.
      if (node.initializer && !isFunction(node.initializer)) into.inner.push(own.body);
      return;
    }
    if (ts.isCallExpression(node)) {
      const callee = calledName(node);
      if (callee) {
        into.calls.push({
          node,
          get targets() {
            return callable.has(callee.getText()) ? declarationsOf(callee) : [];
          },
        });
      }
      const route = routeLabel(node);
      if (route !== undefined) {
        visit(node.expression, into, file);
        for (const a of node.arguments) {
          if (!isFunction(a)) {
            visit(a, into, file);
            continue;
          }
          const own = begin(file, route, a);
          into.inner.push(own.body);
          ts.forEachChild(a, (c) => visit(c, own, file));
        }
        return;
      }
    }
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) into.names.push(node);
    else ts.forEachChild(node, (c) => visit(c, into, file));
  };
  const modules = new Map<string, Body>();
  for (const source of program.getSourceFiles()) {
    if (source.fileName === LIB_FILE) continue;
    const file = source.fileName.slice(APP.length);
    const own = begin(file, "", source);
    modules.set(source.fileName, own.body);
    for (const s of source.statements) visit(s, own, file);
  }

  const openOf = new Map(open.map((o) => [o.body, o]));
  const reached = new Set<Body>();
  const refersTo = (o: Open): Body[] => {
    const out: Body[] = [...o.inner];
    for (const name of o.names) {
      if (ts.isStringLiteral(name)) {
        const at = resolveModule(name);
        if (at && modules.has(at)) out.push(modules.get(at)!);
        continue;
      }
      if (!callable.has((name as ts.Identifier | ts.PrivateIdentifier).text)) continue;
      for (const d of declarationsOf(name)) {
        const body = byNode.get(d);
        if (body) out.push(body);
        // A port's method runs in every class implementing the port.
        if (d.parent && ts.isInterfaceDeclaration(d.parent)) {
          const member =
            ts.isMethodSignature(d) || ts.isPropertySignature(d) ? d.name.getText() : "";
          for (const cls of implementers.get(d.parent) ?? []) {
            const m = cls.members.find((x) => x.name?.getText() === member);
            if (m && byNode.has(m)) out.push(byNode.get(m)!);
          }
        }
      }
    }
    return out;
  };
  const resolveModule = (spec: ts.StringLiteral): string | undefined => {
    if (!spec.text.startsWith(".")) return undefined;
    const from = path.posix.dirname(spec.getSourceFile().fileName);
    const at = `${path.posix.join(from, spec.text).replace(/\.[cm]?js$/, "")}.ts`;
    return texts.has(at) ? at : undefined;
  };
  const queue = [modules.get(`${APP}host/index.ts`)!];
  while (queue.length > 0) {
    const next = queue.pop()!;
    if (reached.has(next)) continue;
    reached.add(next);
    queue.push(...refersTo(openOf.get(next)!));
  }

  const bodies = open.map((o) => o.body);
  return {
    root,
    bodies,
    reached: (b) => reached.has(b),
    bodyOf: (n) => byNode.get(n),
    declarationsOf,
    bodyAt: (file, line) => {
      const source = program.getSourceFile(APP + file);
      if (!source) return undefined;
      const start = source.getLineStarts()[line - 1]!;
      const at = start + (/^\s*/.exec(source.text.slice(start))?.[0].length ?? 0);
      let best: Body | undefined;
      for (const b of bodies) {
        if (b.file !== file || b.node.getStart() > at || b.node.end <= at) continue;
        if (!best || b.node.end - b.node.pos <= best.node.end - best.node.pos) best = b;
      }
      return best;
    },
  };
}

export const isFunction = (n: ts.Node): n is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(n) || ts.isFunctionExpression(n);

/** An expression without the parentheses and casts around it. */
export function bare(e: ts.Expression): ts.Expression {
  let x = e;
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x))
    x = x.expression;
  return x;
}

/** The name a call calls: `f(…)`, `x.m(…)`; undefined for anything computed. */
export function calledName(call: ts.CallExpression): ts.Node | undefined {
  const e = bare(call.expression);
  if (ts.isIdentifier(e)) return e;
  return ts.isPropertyAccessExpression(e) ? e.name : undefined;
}

/** What names a route's handler: its `operationId`, else its path. */
function routeLabel(call: ts.CallExpression): string | undefined {
  const e = call.expression;
  // `serve(app, createRoute({ … }), handler)`, or a plain `app.get("/path", handler)`.
  const served = ts.isIdentifier(e) && e.text === "serve";
  if (!served) {
    if (!ts.isPropertyAccessExpression(e)) return undefined;
    if (!["get", "post", "put", "patch", "delete"].includes(e.name.text)) return undefined;
  }
  if (!call.arguments.some(isFunction)) return undefined;
  const first = call.arguments[served ? 1 : 0];
  if (!first) return undefined;
  if (ts.isStringLiteral(first)) return first.text;
  let label: string | undefined;
  const find = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && ts.isStringLiteral(n.initializer)) {
      const key = n.name.getText();
      if (key === "operationId") label = n.initializer.text;
      else if (key === "path") label ??= n.initializer.text;
    }
    if (!isFunction(n)) ts.forEachChild(n, find);
  };
  find(first);
  return label;
}
