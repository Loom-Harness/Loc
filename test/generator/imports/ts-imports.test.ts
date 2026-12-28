import { describe, expect, it } from "vitest";
import { hasMarkers, ref } from "../../../src/generator/_imports/symbol.js";
import {
  finalizeTsModule,
  hasSlots,
  jsGlobal,
  refType,
  tsDeclSlot,
  tsDefault,
  tsImportSlot,
  tsLocal,
  tsNamed,
  tsNamespace,
  tsPrivate,
  tsSpecifier,
} from "../../../src/generator/_imports/ts.js";
import { tsClashAlias } from "../../../src/generator/_symbols/plan.js";
import { generateCorpusCase } from "../../fixtures/corpus/harness.js";

// Imports derived from use — the TypeScript finalizer.

const mod = (...lines: string[]): string => lines.join("\n");
const Decimal = tsDefault("decimal.js", "Decimal");
const Ids = tsNamespace("~/domain/ids", "Ids");
const NotFound = tsNamed("~/domain/errors", "AggregateNotFoundError");
const Conflict = tsNamed("~/domain/errors", "ConcurrencyError");

describe("finalizeTsModule", () => {
  it("leaves a module with no marker and no slot untouched", () => {
    const src = mod("// x", 'import { a } from "b";', "", "export const c = a;", "");
    expect(finalizeTsModule(src, { path: "http/x.ts" })).toBe(src);
  });

  it("derives a line per referenced module after the leading imports", () => {
    const out = finalizeTsModule(
      mod(
        "// Auto-generated.",
        'import { z } from "zod";',
        "",
        `const n = new ${ref(Decimal)}(1); const i: ${refType(Ids)}.OrderId = x;`,
        "",
      ),
      { path: "db/repositories/order-repository.ts" },
    );
    expect(out).toBe(
      mod(
        "// Auto-generated.",
        'import { z } from "zod";',
        'import type * as Ids from "../../domain/ids";',
        'import Decimal from "decimal.js";',
        "",
        "const n = new Decimal(1); const i: Ids.OrderId = x;",
        "",
      ),
    );
  });

  it("places a module at its slot, in the slot's order, and drops unused slots", () => {
    const out = finalizeTsModule(
      mod(
        tsImportSlot("decimal.js"),
        tsImportSlot("~/domain/errors", { order: ["AggregateNotFoundError", "ConcurrencyError"] }),
        'import { z } from "zod";',
        "",
        `throw new ${ref(Conflict)}(); throw new ${ref(NotFound)}();`,
      ),
      { path: "http/order.routes.ts" },
    );
    expect(out).toBe(
      mod(
        'import {\n  AggregateNotFoundError,\n  ConcurrencyError,\n} from "../domain/errors";',
        'import { z } from "zod";',
        "",
        "throw new ConcurrencyError(); throw new AggregateNotFoundError();",
      ),
    );
  });

  it("a value reference anywhere makes the binding a value import; mixed lines inline `type`", () => {
    const A = tsNamed("~/domain/value-objects", "Money");
    const B = tsNamed("~/domain/value-objects", "Status");
    const out = finalizeTsModule(
      mod(tsImportSlot("~/domain/value-objects"), "", `${refType(A)} ${ref(A)} ${refType(B)}`),
      { path: "domain/order.ts" },
    );
    expect(out.split("\n").slice(0, 4).join("\n")).toBe(
      'import {\n  Money,\n  type Status,\n} from "./value-objects";',
    );
  });

  it("inlineType keeps `{ type X }` for an all-type import", () => {
    const D = tsNamed("~/domain/events", "DomainEventDispatcher");
    const out = finalizeTsModule(
      mod(tsImportSlot("~/domain/events", { inlineType: true }), `${refType(D)}`),
      { path: "http/routes.ts" },
    );
    expect(out.split("\n")[0]).toBe(
      'import { type DomainEventDispatcher } from "../domain/events";',
    );
  });

  it("exclusive slots split one module across lines", () => {
    const V = tsNamed("~/domain/value-objects", "Money");
    const E = tsNamed("~/domain/value-objects", "Status");
    const out = finalizeTsModule(
      mod(
        tsImportSlot("~/domain/value-objects", { order: ["Money"], exclusive: true }),
        tsImportSlot("~/domain/value-objects"),
        `${refType(E)} ${refType(V)}`,
      ),
      { path: "domain/events.ts" },
    );
    expect(out.split("\n").slice(0, 2)).toEqual([
      'import type { Money } from "./value-objects";',
      'import type { Status } from "./value-objects";',
    ]);
  });

  it("a binding a hand-written import provides gets no second line", () => {
    const out = finalizeTsModule(mod("import * as Ids from './ids';", `${ref(Ids)}.x`), {
      path: "domain/order.ts",
    });
    expect(out).toBe(mod("import * as Ids from './ids';", "Ids.x"));
  });

  it("a module's own symbols are bare and unimported", () => {
    const out = finalizeTsModule(`new ${ref(NotFound)}()`, { path: "domain/errors.ts" });
    expect(out).toBe("new AggregateNotFoundError()");
  });

  it("computes relative specifiers from the importing path", () => {
    expect(tsSpecifier("~/domain/ids", "index.ts")).toBe("./domain/ids");
    expect(tsSpecifier("~/domain/ids", "domain/order.ts")).toBe("./ids");
    expect(tsSpecifier("~/db/schema", "db/repositories/x.ts")).toBe("../schema");
    expect(tsSpecifier("hono/http-exception", "http/x.ts")).toBe("hono/http-exception");
  });
});

describe("the node backend finalizes every module it emits", () => {
  it.each([
    "core-domain",
    "auth-oidc",
    "channels-broker",
    "saga",
    "projection-join",
  ])("%s: every .ts is marker- and slot-free", async (feature) => {
    const files = await generateCorpusCase(feature, "node");
    const modules = [...files].filter(([p]) => p.endsWith(".ts"));
    expect(modules.length).toBeGreaterThan(10);
    const off = modules.filter(([, c]) => hasMarkers(c) || hasSlots(c)).map(([p]) => p);
    expect(off).toEqual([]);
  });
});

// A symbol whose local name the module binds another way is imported under an
// alias; the model's type keeps the bare name.
describe("finalizeTsModule: a model type that shares a library symbol's name", () => {
  const Http = tsNamed("hono/http-exception", "HTTPException");
  const VO_IMPORT = 'import { HTTPException } from "../domain/value-objects";';

  it("imports the symbol under an alias where a hand import binds the name from another module", () => {
    const out = finalizeTsModule(
      mod(
        VO_IMPORT,
        "",
        `if (err instanceof ${ref(Http)}) {}`,
        "const v: HTTPException | null = null;",
        "",
      ),
      { path: "http/x.routes.ts" },
    );
    expect(out).toBe(
      mod(
        VO_IMPORT,
        'import { HTTPException as _HTTPException } from "hono/http-exception";',
        "",
        "if (err instanceof _HTTPException) {}",
        "const v: HTTPException | null = null;",
        "",
      ),
    );
  });

  it("moves the module's own hand-written import of the symbol to the alias, writing no second one", () => {
    const out = finalizeTsModule(
      mod(
        'import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";',
        'import { OpenAPIHono } from "../domain/value-objects";',
        `export const app = new ${ref(tsNamed("@hono/zod-openapi", "OpenAPIHono"))}();`,
        "",
      ),
      { path: "http/x.routes.ts" },
    );
    expect(out).toBe(
      mod(
        'import {\n  OpenAPIHono as _OpenAPIHono,\n  createRoute,\n  z,\n} from "@hono/zod-openapi";',
        'import { OpenAPIHono } from "../domain/value-objects";',
        "export const app = new _OpenAPIHono();",
        "",
      ),
    );
  });

  it("rebinds a hand-written default, namespace and type-only import of the symbol", () => {
    const decimal = (kind: string): string =>
      finalizeTsModule(
        mod(kind, 'import { Decimal } from "../domain/value-objects";', `${ref(Decimal)}`, ""),
        { path: "db/repositories/x.ts" },
      );
    expect(decimal('import Decimal from "decimal.js";')).toContain(
      'import _Decimal from "decimal.js";',
    );
    expect(decimal('import type Decimal from "decimal.js";')).toContain(
      'import type _Decimal from "decimal.js";',
    );
    expect(decimal('import * as Decimal from "decimal.js";')).toContain(
      'import * as _Decimal from "decimal.js";',
    );
  });

  it("imports the symbol under an alias where the module declares the name itself", () => {
    const out = finalizeTsModule(
      mod(
        "// Auto-generated.",
        "export class Decimal { constructor(readonly v: string) {} }",
        `export const n = new ${ref(Decimal)}(1);`,
        "",
      ),
      { path: "domain/value-objects.ts" },
    );
    expect(out).toContain('import _Decimal from "decimal.js";');
    expect(out).toContain("new _Decimal(1)");
    expect(out).toContain("export class Decimal {");
  });

  it("aliases an import a function's own local hides at the call", () => {
    const log = tsNamed("~/platform/obs/als", "requestLog");
    const own = `export function f(): void {\n  const requestLog = load();\n  ${ref(log)}().info(requestLog.id);\n}\n`;
    expect(finalizeTsModule(own, { path: "c/a.ts" })).toBe(
      'import { requestLog as _requestLog } from "../platform/obs/als";\nexport function f(): void {\n  const requestLog = load();\n  _requestLog().info(requestLog.id);\n}\n',
    );
    // A local of another function hides nothing here.
    const other = `export function f(): void {\n  const requestLog = load();\n  use(requestLog);\n}\nexport function g(): void {\n  ${ref(log)}().info("x");\n}\n`;
    expect(finalizeTsModule(other, { path: "c/a.ts" })).not.toContain("_requestLog");
  });

  it("aliases a namespace import and a type-position reference alike", () => {
    const out = finalizeTsModule(
      mod(
        'import { Ids } from "../domain/value-objects";',
        `const a: ${refType(Ids)}.OrderId = x; const b = ${ref(Ids)}.OrderId(y);`,
        "",
      ),
      { path: "db/repositories/x.ts" },
    );
    expect(out).toContain('import * as _Ids from "../../domain/ids";');
    expect(out).toContain("const a: _Ids.OrderId = x; const b = _Ids.OrderId(y);");
  });

  it("picks an alias the module does not already bind", () => {
    const out = finalizeTsModule(
      mod(VO_IMPORT, "const _HTTPException = 1;", `new ${ref(Http)}();`, ""),
      { path: "http/x.routes.ts" },
    );
    expect(out).toContain(
      'import { HTTPException as __HTTPException } from "hono/http-exception";',
    );
    expect(out).toContain("new __HTTPException();");
  });

  it("leaves a module with no clash exactly as it was", () => {
    const hand = mod(
      'import { HTTPException } from "hono/http-exception";',
      `if (err instanceof ${ref(Http)}) {}`,
      "",
    );
    expect(finalizeTsModule(hand, { path: "http/x.routes.ts" })).toBe(
      mod(
        'import { HTTPException } from "hono/http-exception";',
        "if (err instanceof HTTPException) {}",
        "",
      ),
    );
    const derived = finalizeTsModule(`new ${ref(Http)}();`, { path: "http/x.routes.ts" });
    expect(derived).toBe(
      mod('import { HTTPException } from "hono/http-exception";', "new HTTPException();"),
    );
  });
});

// A model type named like a JavaScript container keeps the bare name; the
// container is what moves, to `globalThis.<name>`.  Import hygiene and spelling:
// the booted behaviour is `shadowed-runtime-names` in the corpus.
describe("shadowed JavaScript containers", () => {
  const body = [
    "// a Map<x> in a comment stays",
    "const byId = new Map<string, Map[]>();",
    'const text = "Set<q>";',
    "list.push(new Map(r.label));",
    `const seen = new ${jsGlobal("Set")}(ids);`,
  ];
  const at = { path: "names/box.repository.ts" };

  it("qualifies the container where a model type takes its name", () => {
    const out = finalizeTsModule(
      mod('import { Map, Set } from "./value-objects";', "", ...body),
      at,
    );
    expect(out).toContain("const byId = new globalThis.Map<string, Map[]>();");
    expect(out).toContain("const seen = new globalThis.Set(ids);");
    expect(out).toContain("list.push(new Map(r.label));");
    expect(out).toContain("// a Map<x> in a comment stays");
    expect(out).toContain('const text = "Set<q>";');
  });

  it("leaves every spelling bare in a module without the clash", () => {
    const out = finalizeTsModule(mod(...body), at);
    expect(out).toContain("const byId = new Map<string, Map[]>();");
    expect(out).toContain("const seen = new Set(ids);");
    expect(out).not.toContain("globalThis");
  });

  it("keeps the JavaScript class `Error` where a value object takes its name", () => {
    const body = [
      "const kind = new Error(r.code);",
      "class Lost extends Error {}",
      "if (err instanceof Error) throw new Error(`lost ${id}`);",
      `reject(new ${jsGlobal("Error")}("late"));`,
      'const text = "throw new Error";',
    ];
    const out = finalizeTsModule(mod('import { Error } from "./value-objects";', "", ...body), at);
    expect(out).toContain("const kind = new Error(r.code);");
    expect(out).toContain("class Lost extends globalThis.Error {}");
    expect(out).toContain("if (err instanceof globalThis.Error) throw new globalThis.Error(`lost");
    expect(out).toContain('reject(new globalThis.Error("late"));');
    expect(out).toContain('const text = "throw new Error";');
    expect(finalizeTsModule(mod(...body), at)).not.toContain("globalThis");
  });

  it("moves an import aside for an async function the module declares", () => {
    const out = finalizeTsModule(
      mod(`use(${ref(tsNamed("~/adapters/send", "send"))});`, "export async function send() {}"),
      at,
    );
    expect(out).toContain('import { send as _send } from "../adapters/send";');
    expect(out).toContain("use(_send);");
  });
});

// Import spelling, which no booted run can observe: each combination of
// claimants of one name, and who keeps it (`clashAliases`).  Every row runs with
// the references in both orders, so neither the side nor the spelling depends on
// where a reference stands.
describe("finalizeTsModule: referenced symbols that share a name", () => {
  const SYMBOLS = {
    model: tsNamed("~@value-objects", "X"),
    kernel: tsNamed("~/kernel/errors", "X"),
    platform: tsNamed("~/platform/log", "X"),
    libA: tsNamed("lib-a", "X"),
    libB: tsNamed("lib-b", "X"),
  };
  type Claimant = keyof typeof SYMBOLS;
  const HAND_MODEL = 'import { X } from "./value-objects";';
  const HAND_LIB = 'import { X } from "lib-a";';

  /** What each claimant is spelled as, and the import lines. */
  const finalize = (
    claimants: readonly Claimant[],
    header: readonly string[],
  ): { spelled: Record<string, string>; imports: string[] } => {
    const out = finalizeTsModule(
      mod(...header, "", ...claimants.map((c) => `${c}(${ref(SYMBOLS[c])});`), ""),
      {
        path: "host/x.ts",
        resolve: (m) => m.replace("~@", "~/host/"),
        isModelModule: (m) => m === "~@value-objects",
      },
    );
    return {
      spelled: Object.fromEntries(
        [...out.matchAll(/^(\w+)\((\w+)\);$/gm)].map((m) => [m[1], m[2]]),
      ),
      imports: out.split("\n").filter((l) => l.startsWith("import ")),
    };
  };

  it.each<[string, Partial<Record<Claimant, string>>, string[]]>([
    ["model type, runtime class", { model: "X", kernel: "_X" }, []],
    ["model type, library", { model: "X", libA: "_X" }, []],
    ["runtime class, library", { kernel: "X", libA: "_X" }, []],
    ["two runtime modules", { kernel: "X", platform: "_X" }, []],
    ["two libraries", { libA: "X", libB: "_X" }, []],
    ["model type, runtime class, library", { model: "X", kernel: "_X", libA: "__X" }, []],
    ["model type also imported by hand, library", { model: "X", libA: "_X" }, [HAND_MODEL]],
    ["model type, library also imported by hand", { model: "X", libA: "_X" }, [HAND_LIB]],
    ["both also imported by hand", { model: "X", libA: "_X" }, [HAND_LIB, HAND_MODEL]],
    [
      "a hand import no reference stands for, two others",
      { model: "_X", kernel: "__X" },
      ['import { X } from "lib-z";'],
    ],
    ["the module's own declaration, two others", { model: "_X", kernel: "__X" }, ["class X {}"]],
  ])("%s", (_name, expected, header) => {
    const claimants = Object.keys(expected) as Claimant[];
    const line = (c: Claimant): string => {
      const from = {
        model: "./value-objects",
        kernel: "../kernel/errors",
        platform: "../platform/log",
        libA: "lib-a",
        libB: "lib-b",
      }[c];
      const as = expected[c]!;
      return `import { X${as === "X" ? "" : ` as ${as}`} } from "${from}";`;
    };
    const unclaimed = header.filter((l) => l.includes("lib-z"));
    for (const order of [claimants, [...claimants].reverse()]) {
      const { spelled, imports } = finalize(order, header);
      expect(spelled).toEqual(expected);
      expect(imports.sort()).toEqual([...claimants.map(line), ...unclaimed].sort());
    }
  });
});

// An identifier may start with an underscore, so an author can spell an alias.
// String-tier: which name a binding resolves to is `tsc`'s, over spelling no
// booted run observes.
describe("finalizeTsModule: an author's name spelled like the alias", () => {
  const runtime = tsNamed("~/kernel/errors", "X");
  const model = tsNamed("~/host/types", "X");
  const isModelModule = (m: string): boolean => m === "~/host/types";
  const finalize = (...body: string[]): string =>
    finalizeTsModule(mod("", ...body, ""), { path: "host/x.ts", isModelModule });

  it.each<[string, string[]]>([
    ["a parameter", [`function f(_X: string) { return [_X, ${ref(model)}, ${ref(runtime)}]; }`]],
    ["a local", [`function f() { const _X = 1; return [_X, ${ref(model)}, ${ref(runtime)}]; }`]],
    ["a type", [`f(${ref(tsNamed("~/host/types", "_X"))}, ${ref(model)}, ${ref(runtime)});`]],
  ])("%s keeps it, and the alias takes the next", (_what, body) => {
    const out = finalize(...body);
    expect(out).toContain('import { X as __X } from "../kernel/errors";');
    expect(out).toMatch(/\b_X, X, __X\b/);
  });
});

describe("tsClashAlias", () => {
  it("prefixes an underscore until the name is free", () => {
    expect(tsClashAlias("X", new Set())).toBe("_X");
    expect(tsClashAlias("X", new Set(["_X"]))).toBe("__X");
  });
});

describe("names a module declares itself", () => {
  const local = (n: string): string => ref(tsLocal(n));
  const inner = { name: "InnerSchema", lines: [`const InnerSchema = ${ref(Decimal)};`] };
  const outer = { name: "OuterSchema", lines: [`const OuterSchema = [${local("InnerSchema")}];`] };
  const unused = { name: "UnusedSchema", lines: ["const UnusedSchema = 1;"] };
  const at = { path: "http/x.ts" };

  it("writes the declarations a reference reaches, each after the ones it names", () => {
    expect(
      finalizeTsModule(
        mod(tsDeclSlot([outer, unused, inner], [""]), `use(${local("OuterSchema")});`),
        at,
      ),
    ).toBe(
      mod(
        'import Decimal from "decimal.js";',
        "const InnerSchema = Decimal;",
        "const OuterSchema = [InnerSchema];",
        "",
        "use(OuterSchema);",
      ),
    );
  });

  it("removes a slot nothing reaches, with its trailing lines", () => {
    expect(finalizeTsModule(mod("a();", tsDeclSlot([unused], [""]), "b();"), at)).toBe(
      mod("a();", "b();"),
    );
  });

  it("accepts a name the emitter declared or imported by hand", () => {
    const declared = mod("const InnerSchema = 1;", `use(${local("InnerSchema")});`);
    expect(finalizeTsModule(declared, at)).toBe(mod("const InnerSchema = 1;", "use(InnerSchema);"));
    const imported = mod('import { X } from "./x";', `use(${local("X")});`);
    expect(finalizeTsModule(imported, at)).toBe(mod('import { X } from "./x";', "use(X);"));
  });

  it("throws on a name nothing declares, naming the file and the name", () => {
    expect(() => finalizeTsModule(`use(${local("GoneSchema")});`, at)).toThrow(
      "the generated file http/x.ts uses 'GoneSchema', but nothing declares it",
    );
    expect(() =>
      finalizeTsModule(mod(tsDeclSlot([outer]), `use(${local("OuterSchema")});`), at),
    ).toThrow("uses 'InnerSchema', but nothing declares it");
  });

  it("names the model's own word for an undeclared name, when it stands for one", () => {
    expect(() => finalizeTsModule(`use(${ref(tsLocal("GoneSchema", "Gone"))});`, at)).toThrow(
      "uses 'GoneSchema', which comes from 'Gone' in your model, but nothing declares it",
    );
  });

  it("does not hold the model's word where a word search would find it", () => {
    expect(ref(tsLocal("MoneySchema", "Money"))).not.toMatch(/\bMoney\b/);
  });

  it("throws on an offered name spelled as text, but not on a literal, member or key", () => {
    const slot = tsDeclSlot([unused]);
    expect(() => finalizeTsModule(mod(slot, "use(UnusedSchema);"), at)).toThrow(
      "uses 'UnusedSchema', but nothing declares it",
    );
    for (const ok of ['use("UnusedSchema");', "a.UnusedSchema;", "({ UnusedSchema: 1 });"]) {
      expect(finalizeTsModule(mod(slot, ok), at)).toBe(ok);
    }
  });

  it("refuses the same name offered by two slots", () => {
    expect(() => finalizeTsModule(mod(tsDeclSlot([inner]), tsDeclSlot([inner])), at)).toThrow(
      "'InnerSchema' is offered twice",
    );
  });
});

describe("a type the module declares for itself", () => {
  const Db = tsPrivate("Db");
  const own = [`type ${Db} = unknown;`, `export const open = (db: ${Db}): ${Db} => db;`];

  it("keeps its name in a module that binds no other", () => {
    expect(finalizeTsModule(own.join("\n"))).toBe(
      "type Db = unknown;\nexport const open = (db: Db): Db => db;",
    );
  });

  it("moves aside for a model type of the name, which keeps its own", () => {
    const text = [
      'import type { Db } from "./value-objects";',
      ...own,
      "export const of = (d: Db): Db => d;",
    ].join("\n");
    expect(finalizeTsModule(text)).toBe(
      [
        'import type { Db } from "./value-objects";',
        "type _Db = unknown;",
        "export const open = (db: _Db): _Db => db;",
        "export const of = (d: Db): Db => d;",
      ].join("\n"),
    );
  });
});

describe("plain names of a slot", () => {
  const react = (plain: string[]) =>
    tsImportSlot("react", { order: ["Fragment", "useState"], plain });
  const page = (lines: string[]) =>
    finalizeTsModule(lines.join("\n"), { path: "src/pages/x.tsx", oneLineImports: true });

  it("share the module's line with the referenced ones, in the slot's order", () => {
    const out = page([
      react(["Fragment"]),
      tsImportSlot("router", { plain: ["Link as RouterLink", "type To"], inlineType: true }),
      `const [a] = ${ref(tsNamed("react", "useState"))}(<Fragment />);`,
    ]);
    expect(out).toBe(
      [
        'import { Fragment, useState } from "react";',
        'import { Link as RouterLink, type To } from "router";',
        "const [a] = useState(<Fragment />);",
      ].join("\n"),
    );
  });

  it("are written beside an import of the same name from another module", () => {
    const own = 'import Fragment from "../components/Fragment";';
    expect(page([react(["Fragment"]), own, "<Fragment />;"])).toBe(
      ['import { Fragment } from "react";', own, "<Fragment />;"].join("\n"),
    );
  });

  it("are not written twice where a hand-written import already brings them", () => {
    const own = 'import { Fragment } from "react";';
    expect(page([react(["Fragment"]), own, "<Fragment />;"])).toBe(
      [own, "<Fragment />;"].join("\n"),
    );
  });

  it("must be import clauses", () => {
    expect(() => page([react(["* as React"]), "x;"])).toThrow(/no import clause/);
  });
});
