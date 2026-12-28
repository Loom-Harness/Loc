// Gate for D-TARGET-RESERVED-NAMES (docs/decisions).
// Eval-closure item 6 / ruling D2: a `.ddd` member whose name is a reserved
// word in the TARGET language — or the name of a private helper the target's
// entity emitter generates — must still produce a project that compiles, with
// the wire key and the DB column unchanged.
//
// Python is the backend with no escape hatch (no verbatim identifier, and
// every `.ddd` member lands in an identifier position: a keyword argument, an
// attribute, a `def` name), so it gets ONE funnel (`pythonIdent` /
// `pythonWireIdent`, `def` → `def_`) plus the two outward names re-pinned: the
// DB column via `mapped_column("def", …)` and the wire key via a pydantic
// `alias`.  The helper-name collision (`assertInvariants`) hit three backends
// (.NET CS0102, TS duplicate class member, python's backing field overwriting
// its own method) and is resolved the same way on each: the helper steps
// aside ONLY when a member takes its name.
//
// The compile/behavioural proof is the `python-reserved-words` corpus row
// (every backend's compile tier + the wire-golden differential); these are the
// fast-tier pins on the emitted text, plus one TABLE test that takes its
// keyword list from the python interpreter itself rather than from our table.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  escapePythonIdent,
  pythonIdent,
  pythonWireIdent,
  pythonWireNeedsAlias,
} from "../../src/util/naming.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { workflowText } from "../_helpers/node-layout.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";
import { uncheckedInt } from "../_helpers/unchecked-int.js";
import { validate } from "../_helpers/versioned.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = fs.readFileSync(
  path.join(here, "..", "fixtures", "corpus", "python-reserved-words.ddd"),
  "utf8",
);
const forPlatform = (p: string): string => FIXTURE.replaceAll("__PLATFORM__", platformSource(p));

/** A python >= 3.12 interpreter (the generated project uses PEP 695 generic
 *  classes), or undefined when the host has none. */
function python312(): string | undefined {
  for (const bin of ["python3.13", "python3.12", "python3"]) {
    try {
      const v = execFileSync(bin, ["-c", "import sys; print(sys.version_info >= (3, 12))"], {
        encoding: "utf8",
      }).trim();
      if (v === "True") return bin;
    } catch {
      // not on PATH — try the next
    }
  }
  return undefined;
}
const PY = python312();

/** Byte-compile every emitted `.py` file; returns the failures. */
function pyCompileAll(files: Map<string, string>): string[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-py-reserved-"));
  try {
    const pys = [...files].filter(([p]) => p.endsWith(".py"));
    for (const [p, content] of pys) {
      const abs = path.join(dir, p);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    const script = [
      "import ast, pathlib, sys",
      "bad = []",
      "for f in sorted(pathlib.Path(sys.argv[1]).rglob('*.py')):",
      "    try: ast.parse(f.read_text(), filename=str(f))",
      "    except SyntaxError as e: bad.append(f'{f.relative_to(sys.argv[1])}:{e.lineno}: {e.msg}')",
      "print('\\n'.join(bad))",
    ].join("\n");
    const out = execFileSync(PY!, ["-c", script, dir], { encoding: "utf8" }).trim();
    return out ? out.split("\n") : [];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("python member-ident funnel (naming.ts)", () => {
  it("escapes a python keyword and leaves every other name alone", () => {
    expect(pythonIdent("def")).toBe("def_");
    expect(pythonIdent("class")).toBe("class_");
    expect(pythonIdent("assertInvariants")).toBe("assert_invariants");
    expect(pythonIdent("label")).toBe("label");
    // The wire spelling keeps camelCase; only a keyword moves (and then aliases).
    expect(pythonWireIdent("lambda")).toBe("lambda_");
    expect(pythonWireNeedsAlias("lambda")).toBe(true);
    expect(pythonWireIdent("assertInvariants")).toBe("assertInvariants");
    expect(pythonWireNeedsAlias("assertInvariants")).toBe(false);
  });

  it.skipIf(!PY)("covers every HARD keyword the python interpreter reports", () => {
    // Ground truth from the interpreter, not from our own table: a keyword the
    // table forgot is a syntax error in every generated project that uses it.
    const kw = JSON.parse(
      execFileSync(PY!, ["-c", "import json, keyword; print(json.dumps(keyword.kwlist))"], {
        encoding: "utf8",
      }),
    ) as string[];
    // `snake()` lowercases, so `True`/`False`/`None` can never reach the funnel
    // as themselves — their lowercase spellings are ordinary identifiers.
    const missed = kw.filter((k) => escapePythonIdent(k.toLowerCase()) === k.toLowerCase());
    expect(missed.filter((k) => k === k.toLowerCase())).toEqual([]);
  });
});

describe.skipIf(!PY)("python: every keyword Loom accepts as a name, in every member role", () => {
  it("the generated project parses", async () => {
    const kw = JSON.parse(
      execFileSync(PY!, ["-c", "import json, keyword; print(json.dumps(keyword.kwlist))"], {
        encoding: "utf8",
      }),
    ) as string[];
    // Loom reserves many of these itself (`if`, `return`, `and`, …); only the
    // ones it accepts as a member name can reach a backend at all.
    const accepted: string[] = [];
    for (const k of kw.filter((k) => k === k.toLowerCase())) {
      // Validated on the python host: a word the frozen backends refuse as a
      // field name (`from`) never reaches the python emitter.
      const report = await validate(
        withPlurals(
          bindUiApis(`system P { subdomain S { context C has handlers { aggregate A is optimisticallyConcurrent { ${k}: int } } }
          storage pg { type: postgres }  resource st { for: C, kind: state, use: pg }
          deployable d { platform: python contexts: [C] dataSources: [st] serves: none port: 3000 } }`),
        ),
      );
      if (report.diagnostics.every((d) => d.severity !== "error")) accepted.push(k);
    }
    expect(accepted.length).toBeGreaterThan(5);
    const src = bindUiApis(`
      system KwTable {
        subdomain S {
          context C has handlers {
            valueObject V { ${accepted.map((k) => `${k}: int`).join("\n")} }
            aggregate A has crud {
              ${accepted.map((k) => `${k}: int`).join("\n")}
              v: V
              function f(${accepted.map((k) => `${k}: int`).join(", ")}): int = this.${accepted[0]}
            }
            criterion ByKw(${accepted[0]}: int) of A = this.${accepted[0]} == ${accepted[0]}
            query ListByKw { ${accepted[0]}: int }
            queryHandler ListByKw(q: ListByKw): A[] {
              let r = A.all(ByKw(q.${accepted[0]}))
              return r
            }
          }
        }
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        deployable d { platform: python contexts: [C] dataSources: [st] serves: none port: 3000 }
      }
    `);
    expect(pyCompileAll(await generateSystemFiles(withPlurals(src)))).toEqual([]);
  });
});

// A python handler binds a repository it reads to a local named after the
// repository, through the identifier escaper: `` read by a
// `queryHandler` binds `as_`, never the keyword.  The sweep above names its
// repository `Items` so it keeps testing member roles; this pins the
// repository-name position.
describe("python: a keyword-named repository read by a handler", () => {
  it("binds the repository local through the keyword escape", async () => {
    const files = await generateSystemFiles(
      withPlurals(`
      system KwRepo {
        subdomain S {
          context C has handlers {
            aggregate A is optimisticallyConcurrent, has crud { n: int }
            criterion ByN(n: int) of A = this.n == n
            query ListByN { n: int }
            queryHandler ListByN(q: ListByN): A[] {
              let r = A.all(ByN(q.n))
              return r
            }
          }
        }
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        deployable d { platform: python contexts: [C] dataSources: [st] port: 3000   serves: none
}
      }
    `),
    );
    const handler = [...files].find(([k]) => k.endsWith("app/application/list_by_n.py"))![1];
    expect(handler).toContain("as_ = ARepository(session");
  });
});

describe("python: keyword member names (python-reserved-words)", async () => {
  const files = await generateSystemFiles(withPlurals(forPlatform("python")));
  const read = (p: string): string => {
    const hit = [...files].find(([k]) => k.endsWith(p));
    if (!hit) throw new Error(`no emitted file ending ${p}`);
    return hit[1];
  };

  it("the domain class escapes attributes, kwargs, methods and params", () => {
    const thing = read("app/domain/thing.py");
    expect(thing).toContain(
      "def __init__(self, *, id: ThingId, def_: str, lambda_: int, pass_: bool,",
    );
    expect(thing).toContain("    def def_(self) -> str:");
    expect(thing).toContain("    def raise_(self) -> int:");
    expect(thing).toContain("    def nonlocal_(self, del_: int) -> int:");
    expect(uncheckedInt(thing)).toContain("        return del_ + self._lambda");
    expect(thing).toContain("    def class_(self, except_: int) -> None:");
    expect(thing).toContain("        self._lambda = self.nonlocal_(except_)");
    // The backing field `_assert_invariants` belongs to the MEMBER now; the
    // helper stepped aside instead of being overwritten by it.
    expect(thing).toContain("        self._assert_invariants = assert_invariants");
    expect(thing).toContain("    def _assert_invariants_(self) -> None:");
    expect(thing).not.toMatch(/def _assert_invariants\(self/);
  });

  it("value objects and enums escape the identifier, keep the value", () => {
    const vos = read("app/domain/value_objects.py");
    expect(vos).toContain('    lambda_ = "lambda"');
    expect(vos).toContain("    yield_: int");
  });

  it("the row model keeps the DB column name", () => {
    const schema = read("app/db/schema.py");
    expect(schema).toContain('    def_: Mapped[str] = mapped_column("def", Text)');
    expect(schema).toContain('    lambda_: Mapped[int] = mapped_column("lambda", Integer)');
    // An unreserved column is byte-identical (no explicit SQL name).
    expect(schema).toContain("    label: Mapped[str] = mapped_column(Text)");
  });

  it("the pydantic wire models and the read route keep the wire key via alias", () => {
    const routes = read("app/http/thing_routes.py");
    expect(routes).toContain('    def_: str = Field(alias="def")');
    expect(routes).toContain('    def_: WireStr = Field(alias="def")');
    expect(routes).toContain('    lambda_: Int32 = Field(ge=0, alias="lambda")');
    expect(routes).toContain('    pass_: StrictBool = Field(default=False, alias="pass")');
    // The routed read handler binds each param from a path token, by alias.
    expect(read("app/http/sales_api_routes.py")).toContain(
      'def_: Annotated[WireStr, Path(alias="def")]',
    );
    expect(routes).toContain("thing.class_(body.except_)");
    // Pydantic resolves a field validator by ATTRIBUTE, not alias: naming the
    // alias (`"lambda"`) is a PydanticUserError at import — uvicorn never boots.
    expect(routes).toContain('    @field_validator("lambda_", mode="wrap")');
    expect(routes).toContain('                ("lambda_", "greater_than_equal"): ');
    expect(routes).not.toContain('@field_validator("lambda"');
    expect(read("app/http/wire_models.py")).toContain('    yield_: Int32 = Field(alias="yield")');
  });

  it("the repository reads escaped attributes and writes declared keys", () => {
    const repo = read("app/db/repositories/thing_repository.py");
    expect(repo).toContain('"def": thing.def_,');
    expect(repo).toContain('"def": thing.def_,');
    expect(repo).toContain('"span": {"yield": thing.span.yield_, "label": thing.span.label}');
    expect(repo).toContain("def_=row.def_,");
    // `?sort=def` resolves to the escaped ORM attribute.
    expect(repo).toContain('"def": "def_"');
  });

  it.skipIf(!PY)("every emitted python file parses", () => {
    expect(pyCompileAll(files)).toEqual([]);
  });
});

describe(".NET: a member named after the private invariant helper", async () => {
  const files = await generateSystemFiles(withPlurals(forPlatform("dotnet")));
  const thing = [...files].find(([k]) => k.endsWith("Domain/Things/Thing.cs"))![1];

  it("keeps the member's property and renames only the helper (was CS0102)", () => {
    expect(thing).toContain("    public string AssertInvariants { get; private set; }");
    expect(thing).toContain("    private void AssertInvariants_()");
    expect(thing).toContain("        AssertInvariants_();");
    expect(thing).not.toContain("private void AssertInvariants()");
  });
});

describe("node: keyword VO field + the private invariant helper", async () => {
  const files = await generateSystemFiles(withPlurals(forPlatform("node")));
  const read = (p: string): string => [...files].find(([k]) => k.endsWith(p))![1];

  it("binds a strict-mode reserved VO field under an escaped ctor param", () => {
    const vos = read("things/value-objects.ts");
    expect(vos).toContain("    yield_: number,");
    expect(vos).toContain("    this.yield = yield_;");
    // The property itself keeps the declared (wire) name.
    expect(vos).toContain("  readonly yield: number;");
  });

  it("renames the helper only when a backing field takes its name", () => {
    const thing = read("things/thing.ts");
    expect(thing).toContain("  private _assertInvariants: string;");
    expect(thing).toContain("  private _assertInvariants_(): void {");
  });
});

describe("byte-identity: a model with no reserved names keeps the old helper names", async () => {
  const plain = (p: string) =>
    bindUiApis(`
    system Plain {
      subdomain S {
        context C has handlers {
          aggregate Note has crud {
            title: string
            invariant title != ""
          }
        }
      }
      storage pg { type: postgres }
      resource st { for: C, kind: state, use: pg }
      deployable d { platform: ${platformSource(p)} contexts: [C] dataSources: [st] serves: none port: 3000 }
    }
  `);
  it("python / .NET / node", async () => {
    const find = (m: Map<string, string>, suffix: string) =>
      [...m].find(([k]) => k.endsWith(suffix))![1];
    expect(
      find(await generateSystemFiles(withPlurals(plain("python"))), "app/domain/note.py"),
    ).toContain("    def _assert_invariants(self) -> None:");
    expect(
      find(await generateSystemFiles(withPlurals(plain("dotnet"))), "Domain/Notes/Note.cs"),
    ).toContain("    private void AssertInvariants()");
    expect(find(await generateSystemFiles(withPlurals(plain("node"))), "c/note.ts")).toContain(
      "  private _assertInvariants(): void {",
    );
  });

  it("the fixture parses clean on every backend clause", async () => {
    for (const p of ["node", "dotnet", "java", "python", "elixir"]) {
      const { doc } = await parseString(withPlurals(forPlatform(p)));
      expect(doc.parseResult.parserErrors).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// node (Hono) + the React frontend: a field / parameter named after a JS/TS
// reserved word.  Every TS BINDING position (method / function / ctor param,
// `const` local, repository-read param, criterion-fn param, workflow local)
// escapes through `escapeTsIdent` (`class` → `class_`); every PROPERTY
// position keeps the declared name (`this._class`, `get class()`, `{ class:
// … }`, `schema.things.class`, the zod wire key) — any string is a legal TS
// property.  Before the fix `public touch(class: string, …)` was a cascade of
// TS1390/TS1005 parse errors.  `enum`/`import`/`extends`/`static` are still
// Loom keywords, so they cannot reach the emitter from a parsed model; the
// names below are the reserved words Loom already accepts.
// ---------------------------------------------------------------------------

const TS_RESERVED_SRC = `
  system TsReserved {
    subdomain Core {
      context Things has handlers {
        valueObject Span {
          yield: int
          label: string
          function within(new: int, default: int): bool = new <= yield && default >= 0
        }

        criterion InClass(class: string) of Thing = this.class == class

        event Touched { class: string, new: int }

        aggregate Thing is optimisticallyConcurrent, has crud {
          class: string
          new: int
          default: bool
          interface: string
          yield: int
          span: Span
          derived protected: int = this.new + this.yield
          function delete(package: int, implements: int): int = package + implements + this.yield
          operation touch(class: string, new: int, default: bool, interface: string) {
            let public = Calc.sum(new, this.yield)
            this.class := class
            this.new := public
            this.default := default
            this.interface := interface
            emit Touched { class: class, new: new }
          }
          invariant new >= 0
        }

        criterion ThingsByClass(class: string, new: int) of Thing = this.class == class && this.new >= new
        query ListByClass { class: string  new: int }
        queryHandler ListByClass(q: ListByClass): Thing[] {
          let r = Thing.all(ThingsByClass(q.class, q.new))
          return r
        }
        query ListInClass { class: string }
        queryHandler ListInClass(q: ListInClass): Thing[] {
          let r = Thing.all(InClass(q.class))
          return r
        }

        domainService Calc {
          operation sum(new: int, default: int): int {
            let class = new + default
            return class
          }
        }

        workflow MakeThing transactional: default {
          create(class: string, new: int) {
            precondition new >= 0
            send CreateThing { class: class, new: new, default: true, interface: "i", yield: 2, span: Span { yield: 3, label: "x" } }
          }
        }
      }
    }

    api CoreApi has routes(of: Core)
    ui Web has pages(of: [CoreApi]), home { }
    storage pg { type: postgres }
    resource thingState { for: Things, kind: state, use: pg }
    deployable api { platform: node contexts: [Things] dataSources: [thingState] serves: CoreApi port: 3000 }
    deployable web { platform: web targets: api ui: Web { CoreApi: api } port: 3001 design: shadcn }
  }
`;

/** TS GRAMMAR diagnostics (codes 1000–1999: parse errors, `'class' is not
 *  allowed as a parameter name`, strict-mode reserved words) across every
 *  emitted `.ts` / `.tsx` file.  Imports are left unresolved, so the 2xxx
 *  type errors that produces are filtered out — only a reserved-word / syntax
 *  break shows up here. */
function tsGrammarErrors(files: Map<string, string>): string[] {
  const sources = new Map(
    [...files]
      .filter(([p]) => /\.(ts|tsx)$/.test(p) && !p.endsWith(".d.ts"))
      .map(([p, c]) => [`/${p}`, c]),
  );
  const options: ts.CompilerOptions = {
    noEmit: true,
    noResolve: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.ReactJSX,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name, lang) => {
    const text = sources.get(name);
    return text === undefined ? undefined : ts.createSourceFile(name, text, lang, true);
  };
  host.fileExists = (name) => sources.has(name);
  host.readFile = (name) => sources.get(name);
  const program = ts.createProgram([...sources.keys()], options, host);
  return [...program.getSyntacticDiagnostics(), ...program.getSemanticDiagnostics()]
    .filter((d) => d.code < 2000 && d.file)
    .map((d) => {
      const { line } = d.file!.getLineAndCharacterOfPosition(d.start ?? 0);
      return `${d.file!.fileName}:${line + 1}: TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
    });
}

describe("node + react: JS/TS reserved words as field / parameter names", async () => {
  const files = await generateSystemFiles(withPlurals(TS_RESERVED_SRC));
  const read = (p: string): string => {
    const hit = [...files].find(([k]) => k.endsWith(p));
    if (!hit) throw new Error(`no emitted file ending ${p}`);
    return hit[1];
  };

  it("escapes operation / function params and locals, keeps the properties", () => {
    const thing = read("api/things/thing.ts");
    expect(thing).toContain(
      "  public touch(class_: string, new_: number, default_: boolean, interface_: string): void {",
    );
    expect(thing).toContain("    const public_ = Calc.sum(new_, this._yield);");
    expect(thing).toContain("    this._class = class_;");
    expect(thing).toContain("    this._new = public_;");
    expect(uncheckedInt(thing)).toContain(
      "  public delete(package_: number, implements_: number): number { return package_ + implements_ + this._yield; }",
    );
    // Property positions keep the declared name.
    expect(thing).toContain("  get class(): string { return this._class; }");
    expect(uncheckedInt(thing)).toContain(
      "  get protected(): number { return this._new + this._yield; }",
    );
  });

  it("escapes value-object, domain-service and workflow bindings", () => {
    expect(read("api/things/value-objects.ts")).toContain(
      "  within(new_: number, default_: number): boolean { return new_ <= this.yield && default_ >= 0; }",
    );
    const svc = read("api/things/services.ts");
    expect(svc).toContain("function calcSum(new_: number, default_: number): number {");
    expect(uncheckedInt(svc)).toContain("const class_ = new_ + default_;");
    const wf = workflowText(files);
    expect(wf).toContain("const class_ = record.class;");
    expect(read("api/things/dispatch.ts")).toContain("newThing(work, { class: ");
  });

  it("escapes repository-read + criterion params, keeps the column and wire keys", () => {
    const repo = read("api/things/thing.repository.ts");
    expect(repo).toContain(
      "const inClassCriterion = (class_: string) => eq(schema.things.class, class_);",
    );
    expect(repo).toContain(
      "  async findByClass(class_: string, new_: number, page?: { offset?: number; limit?: number }): Promise<LoadedThing[]> {",
    );
    expect(repo).toContain("eq(schema.things.class, class_), gte(schema.things.new, new_)");
    expect(repo).toContain(".where(inClassCriterion(class_))");
    expect(read("api/things/repository-ports.ts")).toContain(
      "  findByClass(class_: string, new_: number",
    );
    // The wire (JSON) key is the declared spelling.
    expect(read("api/things/thing.wire.ts")).toMatch(
      /\{ id: thing\.id as string, class: thing\.class, new: thing\.new,/,
    );
  });

  it("every emitted node + react TS file is free of TS grammar errors", () => {
    expect(tsGrammarErrors(files)).toEqual([]);
  });
});

describe("byte-identity: a model with no reserved names keeps its node bindings", () => {
  it("params and locals are unchanged", async () => {
    const files = await generateSystemFiles(
      withPlurals(`
      system Plain {
        subdomain S {
          context C has handlers {
            aggregate Note is optimisticallyConcurrent, has crud {
              title: string
              operation retitle(next: string) {
                let t = next
                this.title := t
              }
            }
            criterion NotesByTitle(title: string) of Note = this.title == title
            query ListByTitle { title: string }
            queryHandler ListByTitle(q: ListByTitle): Note[] {
              let r = Note.all(NotesByTitle(q.title))
              return r
            }
          }
        }
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        deployable d { platform: node contexts: [C] dataSources: [st] port: 3000   serves: none
}
      }
    `),
    );
    const find = (suffix: string) => [...files].find(([k]) => k.endsWith(suffix))![1];
    expect(find("c/note.ts")).toContain("  public retitle(next: string): void {");
    expect(find("c/note.ts")).toContain("    const t = next;");
    expect(find("c/note.repository.ts")).toContain(
      "  async findByTitle(title: string, page?: { offset?: number; limit?: number }): Promise<LoadedNote[]> {",
    );
  });
});
