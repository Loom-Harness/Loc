// The one-program type check: what makes two projects' files one module, and
// what one program may not mix.  Packages come from this repository's install.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { programsOf } from "./harness.js";
import { type Project, TypeChecker } from "./typecheck.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TSCONFIG = JSON.stringify({
  compilerOptions: { target: "es2022", module: "esnext", strict: true, types: [], noEmit: true },
});

const project = (id: string, files: Readonly<Record<string, string>>): Project => ({
  id,
  files: new Map(Object.entries({ "tsconfig.json": TSCONFIG, ...files })),
});

const checker = (): TypeChecker => {
  const c = new TypeChecker("node");
  c.resolveFrom(REPO);
  return c;
};
const failing = (projects: readonly Project[]): string[] =>
  checker()
    .check(projects)
    .map((e) => `${e.id} ${e.file} TS${e.code}`);

describe("a file two projects share", () => {
  // One text in both projects; only the module behind its import differs.
  const importers: Readonly<Record<string, string>> = {
    "an import": 'import type { T } from "./dep";\nexport const x: T = 1;\n',
    "an import type": 'export const x: import("./dep").T = 1;\n',
    "a typeof import": 'export const x: ReturnType<typeof import("./dep")["f"]> = 1;\n',
    "a re-export":
      'export { f } from "./dep";\nimport { f } from "./dep";\nexport const x: number = f();\n',
    "a dynamic import": 'export const x: Promise<number> = import("./dep").then((m) => m.f());\n',
  };
  const dep = (t: string): string => `export type T = ${t};\nexport declare function f(): ${t};\n`;

  for (const [what, text] of Object.entries(importers)) {
    it(`is checked per project when what ${what} names differs`, () => {
      expect(
        failing([
          project("good", { "src/a.ts": text, "src/dep.ts": dep("number") }),
          project("bad", { "src/a.ts": text, "src/dep.ts": dep("string") }),
        ]),
      ).toEqual(["bad src/a.ts TS2322"]);
    });
  }

  it("is checked per project when the difference is two imports away", () => {
    const files = (t: string) => ({
      "src/a.ts": 'import { f } from "./mid";\nexport const x: number = f();\n',
      "src/mid.ts": 'export * from "./dep";\n',
      "src/dep.ts": dep(t),
    });
    expect(failing([project("good", files("number")), project("bad", files("string"))])).toEqual([
      "bad src/a.ts TS2322",
    ]);
  });

  it("reports its error for every project that has it", () => {
    const files = { "src/a.ts": "export const x: number = 'no';\n" };
    expect(failing([project("one", files), project("two", files)])).toEqual([
      "one src/a.ts TS2322",
      "two src/a.ts TS2322",
    ]);
  });

  it("may not reach a file by a reference the key does not follow", () => {
    const p = project("p", {
      "src/a.ts": '/// <reference path="./globals.d.ts" />\nexport const x = 1;\n',
      "src/globals.d.ts": "declare const g: number;\n",
    });
    expect(() => failing([p])).toThrow(/reference path="\.\/globals\.d\.ts"/);
  });
});

describe("a declaration that reaches past its importers", () => {
  // Compiles only where something declares `Env.user`.
  const shared = { "src/a.ts": "export const who = (e: Env): string => e.user;\n" };
  const ambient: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    "a script": { "src/env.ts": "interface Env { user: string }\n" },
    "a declaration file": { "src/env.d.ts": "interface Env { user: string }\n" },
    "declare global": {
      "src/env.ts": "declare global { interface Env { user: string } }\nexport {};\n",
    },
    "a module augmentation": {
      "src/env.ts":
        'import "typescript";\ndeclare module "typescript" { interface Env { user: string } }\n',
    },
  };

  it("fails the file that lacks it", () => {
    expect(failing([project("bare", shared)])).toEqual(["bare src/a.ts TS2304"]);
  });

  for (const [what, files] of Object.entries(ambient)) {
    it(`is refused when ${what} is in one project of a batch only`, () => {
      expect(() =>
        failing([project("bare", shared), project("declares", { ...shared, ...files })]),
      ).toThrow(/declares: one program has one global scope.*\+.*src\/env/);
    });
  }

  for (const [what, files] of Object.entries(ambient)) {
    it(`sets the key of its project apart: ${what}`, () => {
      const key = (own: Readonly<Record<string, string>>): string =>
        checker().ambientKey(project("p", { ...shared, ...own }));
      const other = Object.fromEntries(
        Object.entries(files).map(([f, text]) => [f, text.replace("user:", "user2:")]),
      );
      expect(key(files)).not.toBe(key({}));
      expect(key(files)).not.toBe(key(other));
      // A module of its own changes nothing.
      expect(key({ ...files, "src/b.ts": "export const b = 1;\n" })).toBe(key(files));
    });
  }

  it("is refused when a later batch brings it", () => {
    const c = checker();
    c.check([project("bare", shared)]);
    expect(() =>
      c.check([project("declares", { ...shared, ...ambient["declare global"] })]),
    ).toThrow(/one program has one global scope/);
  });

  it("does not carry a verdict into the next world", () => {
    const c = checker();
    const declares = { ...shared, ...ambient["declare global"] };
    expect(c.check([project("declares", declares)])).toEqual([]);
    c.newWorld();
    expect(c.check([project("bare", shared)]).map((e) => e.code)).toEqual([2304]);
  });

  it("is refused when it comes with a package one project imports", () => {
    const uses = project("uses", { "src/a.ts": 'import "vitest";\nexport const x = 1;\n' });
    const not = project("not", { "src/a.ts": "export const x = 1;\n" });
    expect(() => failing([not, uses])).toThrow(/uses: one program has one global scope/);
  });

  it("is fine when every project has it", () => {
    const files = { ...shared, ...ambient["declare global"] };
    expect(failing([project("one", files), project("two", files)])).toEqual([]);
  });
});

describe("the projects of one program", () => {
  const sizes = (projects: readonly Project[], count: number): string[] =>
    programsOf(projects, count).map((b) => b.map((p) => p.id).join(""));
  const text = (id: string, chars: number): Project =>
    project(id, { "src/a.ts": id.repeat(chars) });

  it("are bounded by their number", () => {
    expect(sizes([text("a", 1), text("b", 1), text("c", 1)], 2)).toEqual(["ab", "c"]);
  });

  it("are bounded by their distinct text, and one project always goes", () => {
    const large = [text("a", 1e6), text("b", 1e6), text("c", 2e6), text("d", 1)];
    expect(sizes(large, 9)).toEqual(["a", "b", "c", "d"]);
    // The same text counts once.
    const same = ["a", "b", "c"].map((id) => ({ ...text("x", 1e6), id }));
    expect(sizes(same, 9)).toEqual(["abc"]);
  });
});

describe("a checker the next sweep reuses", () => {
  it("judges the next sweep's files on their own", () => {
    const c = checker();
    const shared = "export type T = number;\n";
    const user = (value: string) =>
      `import type { T } from "./t";\nimport ts from "typescript";\nexport const x: T = ${value};\nexport const v: string = ts.version;\n`;
    expect(c.check([project("p", { "src/a.ts": user("1"), "src/t.ts": shared })])).toEqual([]);
    c.reset();
    const next = c.check([
      project("p", { "src/a.ts": user('"no"'), "src/t.ts": shared }),
      project("q", { "src/a.ts": 'import x from "no-such-package";\nexport { x };\n' }),
    ]);
    expect(next.map((e) => `${e.id} ${e.file} TS${e.code}`)).toEqual([
      "p src/a.ts TS2322",
      "q src/a.ts TS2307",
    ]);
  });

  it("is reused only where its install has every package, in the version asked for", () => {
    const asks = (dependencies: Record<string, string>) =>
      project("p", { "package.json": JSON.stringify({ dependencies }) });
    const c = checker();
    c.installed = { a: "1", b: "2" };
    expect(c.covers([asks({ a: "1" }), asks({ b: "2" })])).toBe(true);
    expect(c.covers([asks({ a: "1", c: "1" })])).toBe(false);
    expect(c.covers([asks({ a: "2" })])).toBe(false);
  });
});
