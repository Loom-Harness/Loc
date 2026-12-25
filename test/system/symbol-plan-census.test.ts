import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

// ---------------------------------------------------------------------------
// The domain layer spells names only through the symbol plan
// (`src/generator/_symbols/plan.ts`).
//
// The defect class: a definition and its uses format one `.ddd` name
// independently, and the copies drift — the TS domain-service function is
// DEFINED as `calc_base` while a sibling call spells `base`; a python method
// is escaped to `raise_` at its `def` while a caller spells `raise`.  The
// plan holds each spelling once, so the domain emitters below must reach the
// target's escaping funnels only through it.
//
// THE DETECTOR is textual: a call to any raw funnel (`pythonIdent(`,
// `escapeTsIdent(`, `jid(`, …) in a listed file, comments excluded, is a
// finding.  Each listed file must also read the plan, so a file that stops
// spelling names at all (or is renamed away) is noticed rather than vacuously
// clean.
//
// Scope: the domain class emitters (aggregate / part / value object / enum /
// event / domain service) of the live backends, and the USE-SITE emitters
// that name those constructs from outside: the workflow and command / query
// handler emitters.  The other emitters still name symbols locally.
//
// The use-site emitters are held to a stricter rule than the domain classes:
// the casing helpers (`snake(`, `lowerFirst(`, `upperFirst(`, …) are refused
// too, because a use site that cases an operation, field or type name itself
// is a second copy of the spelling the plan's `op` / `prop` / `type` / `stem`
// slots own.  A name that is NOT a code symbol — a route segment, a file
// path, a table or column, an OpenAPI operation id — is waived by its exact
// call text and count; a new call, or a stale waiver, fails.
// ---------------------------------------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** The domain class emitters, per backend. */
const DOMAIN_EMITTERS: readonly string[] = [
  "src/generator/typescript/emit/aggregate.ts",
  "src/generator/typescript/emit/value-objects.ts",
  "src/generator/typescript/emit/domain-service.ts",
];

/** A casing call a use-site emitter keeps: the name it formats is not a code
 *  symbol, so the plan does not own its spelling. */
interface CasingWaiver {
  /** The call exactly as written, e.g. `snake(wf.name)`. */
  readonly call: string;
  /** How many times the file makes it. */
  readonly count: number;
  /** What the name is, and why the plan does not own it. */
  readonly standing: string;
}

/** Modules of a split emitter that spell no domain name of their own: they
 *  take names already rendered.  One that starts to read the plan leaves this
 *  list. */
const SPELLS_NO_NAME: ReadonlySet<string> = new Set([
  "src/platform/hono/shared/workflow-builder.ts",
  "src/platform/hono/shared/workflow/counted.ts",
  "src/platform/hono/shared/workflow/exits.ts",
  "src/platform/hono/shared/workflow/outbox.ts",
  "src/platform/hono/shared/workflow/reactors.ts",
  "src/platform/hono/shared/workflow/request.ts",
  "src/platform/hono/shared/workflow/state.ts",
]);

/** The workflow and command / query handler emitters, per backend, with the
 *  casing calls each one keeps. */
const USE_SITE_EMITTERS: Readonly<Record<string, readonly CasingWaiver[]>> = {
  "src/platform/hono/shared/workflow-builder.ts": [],
  "src/platform/hono/shared/workflow/counted.ts": [],
  "src/platform/hono/shared/workflow/exits.ts": [],
  "src/platform/hono/shared/workflow/instances.ts": [
    { call: "snake(wf.name)", count: 1, standing: "route segment of the workflow's endpoints" },
  ],
  "src/platform/hono/shared/workflow/outbox.ts": [],
  "src/platform/hono/shared/workflow/reactors.ts": [],
  "src/platform/hono/shared/workflow/request.ts": [],
  "src/platform/hono/shared/workflow/route.ts": [],
  "src/platform/hono/shared/workflow/shared.ts": [],
  "src/platform/hono/shared/workflow/state.ts": [],
  "src/platform/hono/shared/workflow/statements.ts": [],
  "src/platform/hono/shared/workflow-eventsourced-builder.ts": [],
  "src/platform/hono/shared/explicit-handlers-builder.ts": [],
  "src/platform/hono/shared/explicit-handlers/answer-schema.ts": [],
  "src/platform/hono/shared/explicit-handlers/dispatch.ts": [],
  "src/platform/hono/shared/explicit-handlers/route.ts": [],
  "src/platform/hono/shared/explicit-handlers/route-answers.ts": [],
  "src/platform/hono/shared/explicit-handlers/route-body.ts": [],
  "src/platform/hono/shared/explicit-handlers/route-hatch.ts": [],
  "src/platform/hono/shared/explicit-handlers/route-registration.ts": [],
  "src/platform/hono/shared/explicit-handlers/shared.ts": [
    { call: "snake(stem)", count: 1, standing: "file stem of the extern handler module" },
  ],
  // node: repository / query / projection emitters
  "src/platform/hono/shared/projection-builder.ts": [
    { call: "snake(p.name)", count: 1, standing: "route segment of the projection's endpoints" },
  ],
  "src/platform/hono/shared/projection-query-routes-builder.ts": [
    { call: "snake(p.name)", count: 2, standing: "route segment of the projection's endpoint" },
    {
      call: "snake(k.field)",
      count: 2,
      standing: "SQL alias of a grouped key column, read back off the raw result row",
    },
    {
      call: "snake(sel.field)",
      count: 4,
      standing: "SQL alias of an aggregate column, read back off the raw result row",
    },
    { call: "snake(key.column)", count: 1, standing: "SQL column of a group-by key" },
  ],
  "src/generator/typescript/base-reader-builder.ts": [],
  "src/generator/typescript/in-memory-run.ts": [],
  "src/generator/typescript/projection-finds.ts": [],
  "src/generator/typescript/repository-builder.ts": [],
  "src/generator/typescript/repository-document-builder.ts": [],
  "src/generator/typescript/repository-embedded-builder.ts": [],
  "src/generator/typescript/repository-eventsourced-builder.ts": [],
  "src/generator/typescript/repository-find-builder.ts": [],
  "src/generator/typescript/repository-find-predicate.ts": [],
  "src/generator/typescript/repository-port-builder.ts": [],
  "src/generator/typescript/repository-save-builder.ts": [],
  "src/generator/typescript/repository-wire-builder.ts": [],
  "src/generator/typescript/emit/mikroorm-document.ts": [],
  "src/generator/typescript/emit/mikroorm-embedded.ts": [
    {
      call: "lowerFirst(f.name)",
      count: 1,
      standing:
        "repository find method name; the drizzle builders define it as the raw find name and " +
        "the plan's `op` escapes `then` / `constructor` — one spelling is decided in #6318",
    },
  ],
  "src/generator/typescript/emit/mikroorm-event-sourced.ts": [],
  "src/generator/typescript/emit/mikroorm-filter.ts": [
    { call: "snake(col)", count: 1, standing: "SQL column of a filtered field" },
    {
      call: "snake(e.binding)",
      count: 1,
      standing: "SQL alias of an `exists` binding's subquery row",
    },
    { call: "snake(outerCol)", count: 1, standing: "SQL column of the outer query" },
    { call: "snake(x.member)", count: 1, standing: "SQL column of a joined row" },
    {
      call: "snake(`${x.receiver.member}_${x.member}`)",
      count: 1,
      standing: "SQL column of a flattened value-object leaf",
    },
  ],
  "src/generator/typescript/emit/mikroorm-relational.ts": [
    {
      call: "lowerFirst(f.name)",
      count: 1,
      standing:
        "repository find method name; the drizzle builders define it as the raw find name and " +
        "the plan's `op` escapes `then` / `constructor` — one spelling is decided in #6318",
    },
  ],
};

/** The raw escaping funnels the plan wraps. */
const RAW_FUNNEL =
  /\b(escapeTsIdent|escapeTargetMember|escapeTargetFieldMember|escapeTargetIdent|escapeCsharpIdent|escapeJavaIdent|jid|escapePythonIdent|escapePythonBuiltin|pythonIdent|pythonModuleFn|escapeElixirIdent|elixirLocal)\(/g;

/** The casing helpers a use-site emitter may not apply to a domain name. */
const CASING = /(?<![\w.])(snake|pascal|camel|lowerFirst|upperFirst)\(/g;

/** The plan's reader surface. */
const PLAN_READ =
  /\b(DOMAIN_NAMES|tsServiceOpFn|tsServiceSiblingScope|tsProjectionFind|pythonModuleFnName)\b/;

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** Raw funnel calls in `src`, as `<line>: <call>`. */
function rawFunnelCalls(src: string): string[] {
  const out: string[] = [];
  stripComments(src)
    .split("\n")
    .forEach((line, i) => {
      for (const m of line.matchAll(RAW_FUNNEL)) out.push(`${i + 1}: ${m[1]}(`);
    });
  return out;
}

/** The casing calls in `src` with their argument text, as `fn(arg)`. */
function casingCalls(src: string): string[] {
  const code = stripComments(src);
  const out: string[] = [];
  for (const m of code.matchAll(CASING)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < code.length && depth > 0; i++) {
      if (code[i] === "(") depth++;
      else if (code[i] === ")") depth--;
    }
    out.push(code.slice(m.index, i).replace(/\s+/g, " "));
  }
  return out;
}

function tally(calls: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of [...calls].sort()) out[c] = (out[c] ?? 0) + 1;
  return out;
}

describe("symbol-plan census: the use-site emitters spell names through the plan", () => {
  for (const [rel, waivers] of Object.entries(USE_SITE_EMITTERS)) {
    it(rel, () => {
      const file = path.join(ROOT, rel);
      expect(fs.existsSync(file), `${rel} is listed but missing — update USE_SITE_EMITTERS`).toBe(
        true,
      );
      const src = fs.readFileSync(file, "utf8");
      expect(rawFunnelCalls(src), `${rel} escapes a domain name itself`).toEqual([]);
      expect(
        tally(casingCalls(src)),
        `${rel} cases a name itself — read DOMAIN_NAMES.<target>.{op,prop,type,stem}, or waive ` +
          `the call in USE_SITE_EMITTERS when the name is not a code symbol`,
      ).toEqual(Object.fromEntries(waivers.map((w) => [w.call, w.count])));
      expect(PLAN_READ.test(stripComments(src)), `${rel} reads the symbol plan`).toBe(
        !SPELLS_NO_NAME.has(rel),
      );
    });
  }

  it("a file of the handler emitter that spells no name is not listed, and cases none", () => {
    const dir = "src/platform/hono/shared/explicit-handlers";
    const unlisted = fs
      .readdirSync(path.join(ROOT, dir))
      .map((f) => `${dir}/${f}`)
      .filter((rel) => !Object.hasOwn(USE_SITE_EMITTERS, rel));
    const offenders = unlisted.filter((rel) => {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      return (
        rawFunnelCalls(src).length > 0 ||
        casingCalls(src).length > 0 ||
        PLAN_READ.test(stripComments(src))
      );
    });
    expect(offenders, "list each in USE_SITE_EMITTERS").toEqual([]);
  });

  it("scans every listed use-site emitter", () => {
    const present = Object.keys(USE_SITE_EMITTERS).filter((rel) =>
      fs.existsSync(path.join(ROOT, rel)),
    );
    expectReach("use-site emitter files", present.length, 21);
  });

  it("the detector reads a casing call with its argument and ignores a plan read", () => {
    expect(casingCalls("x(`${upperFirst(wf.name)}State`, snake(f(a)));\n// snake(z)\n")).toEqual([
      "upperFirst(wf.name)",
      "snake(f(a))",
    ]);
    expect(casingCalls("DOMAIN_NAMES.ts.stem(r.repoName)")).toEqual([]);
  });
});

// A lower-cased plural is a table's constant or a repository's variable, and both
// may be a reserved word (`New` → `new`), so the node emitters ask the plan.
describe("symbol-plan census: no node emitter lower-cases a plural itself", () => {
  const LOWERED_PLURAL = /\b(?:lowerFirst|stem|camel)\(\s*(?:plural|repositoryName)\(/;
  const NODE_DIRS = ["src/generator/typescript", "src/platform/hono"];

  it("tsTableConst and tsRepoHandle are the only spellings", () => {
    const files = NODE_DIRS.flatMap((dir) =>
      fs
        .readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".ts"))
        .map((f) => `${dir}/${f}`),
    );
    expectReach("node emitter files", files.length, 60);
    const offenders = files.filter((f) =>
      LOWERED_PLURAL.test(stripComments(fs.readFileSync(path.join(ROOT, f), "utf8"))),
    );
    expect(offenders).toEqual([]);
  });

  it("sees both spellings", () => {
    expect(LOWERED_PLURAL.test("N.stem(plural(agg.name))")).toBe(true);
    expect(LOWERED_PLURAL.test("lowerFirst(plural(agg.name))")).toBe(true);
    expect(LOWERED_PLURAL.test("tsTableConst(agg.name)")).toBe(false);
  });
});

describe("symbol-plan census: the domain emitters spell names through the plan", () => {
  for (const rel of DOMAIN_EMITTERS) {
    it(rel, () => {
      const file = path.join(ROOT, rel);
      expect(fs.existsSync(file), `${rel} is listed but missing — update DOMAIN_EMITTERS`).toBe(
        true,
      );
      const src = fs.readFileSync(file, "utf8");
      expect(rawFunnelCalls(src), `${rel} formats a domain name itself`).toEqual([]);
      expect(PLAN_READ.test(stripComments(src)), `${rel} never reads the symbol plan`).toBe(true);
    });
  }

  it("scans every listed domain emitter", () => {
    const present = DOMAIN_EMITTERS.filter((rel) => fs.existsSync(path.join(ROOT, rel)));
    expectReach("domain emitter files", present.length, 3);
  });

  it("the detector sees a raw funnel call and ignores a commented one", () => {
    expect(rawFunnelCalls("const a = pythonIdent(f.name);\n// jid(x)\n")).toEqual([
      "1: pythonIdent(",
    ]);
    expect(rawFunnelCalls("DOMAIN_NAMES.java.field(n)")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// OpenAPI operationIds come from the plan.
//
// An operationId is decided once, as a token array (`opCreate`, `opFind`, …),
// and each backend renders it with `camelId` / `snakeId`; the emitters reach
// those deciders through `src/generator/_symbols/plan.ts`.  A hand-spelled
// operationId (`create${agg.name}`, `"list${T}"`) is a second copy of the
// decision, and the backends' specs drift apart the moment one copy changes.
//
// THE DETECTOR is textual, over every generator and platform source: on a
// line that assigns an operationId (`operationId:` / `operation_id=` / `opId =`),
// every `${…}` interpolation must call `camelId(` / `snakeId(`, or forward a
// value already named `operationId` / `opId`.  And no emitter imports the
// token module except through the plan.
// ---------------------------------------------------------------------------

const OPERATION_ID_SITE = /\b(?:operation_?[iI]d\s*[:=]|opId\s*=)\s*/g;
/** An interpolation that renders a decided id, or forwards one already made. */
const DECIDED = /^(?:camelId|snakeId)\(|^[\w.!(]*\b(?:operationId|opId)\b/;
/** A bare value spelled by a naming helper. */
const HELPER_CALL = /^(?:snake|pascal|camel|lowerFirst|upperFirst|elixir\w*|escape\w*|python\w*)\(/;

/** The top-level `${…}` bodies of the string literal opening `text`, or
 *  `undefined` when `text` does not open one. */
function literalInterpolations(text: string): string[] | undefined {
  const q = text[0];
  if (q !== '"' && q !== "'" && q !== "`") return undefined;
  const out: string[] = [];
  for (let i = 1; i < text.length && text[i] !== q; i++) {
    if (text[i] === "\\") i++;
    else if (text.startsWith("${", i)) {
      let depth = 1;
      let j = i + 2;
      for (; j < text.length && depth > 0; j++) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
      }
      out.push(text.slice(i + 2, j - 1));
      i = j - 1;
    }
  }
  return out;
}

/** True when the operationId value opening `value` is spelled by hand. */
function handSpelled(value: string): boolean {
  const v = value.replace(/^JSON\.stringify\(/, "");
  const decided = (x: string): boolean => DECIDED.test(x.trim().replace(/^JSON\.stringify\(/, ""));
  if (v.startsWith("${")) return !decided(v.slice(2));
  const interps = literalInterpolations(v);
  if (interps) return !interps.every(decided);
  return HELPER_CALL.test(v);
}

/** Hand-spelled operationIds in `src`, as `<line>: <text>`. */
function handSpelledOperationIds(src: string): string[] {
  const out: string[] = [];
  stripComments(src)
    .split("\n")
    .forEach((line, i) => {
      for (const m of line.matchAll(OPERATION_ID_SITE)) {
        if (handSpelled(line.slice(m.index + m[0].length))) {
          out.push(`${i + 1}: ${line.trim()}`);
          break;
        }
      }
    });
  return out;
}

describe("symbol-plan census: OpenAPI operationIds come from the plan", () => {
  const files = ["src/generator", "src/platform"].flatMap(liveSourceFiles);

  it("no emitter spells an operationId by hand", () => {
    const found: string[] = [];
    for (const rel of files) {
      for (const hit of handSpelledOperationIds(fs.readFileSync(path.join(ROOT, rel), "utf8"))) {
        found.push(`${rel}:${hit}`);
      }
    }
    expect(found, "spell it as camelId(op…(…)) / snakeId(op…(…)) from the symbol plan").toEqual([]);
  });

  it("no emitter imports the operationId tokens except through the plan", () => {
    const direct = files.filter(
      (rel) =>
        rel !== "src/generator/_symbols/plan.ts" &&
        /from "[./]*(?:ir\/)?util\/openapi-ids\.js"/.test(
          fs.readFileSync(path.join(ROOT, rel), "utf8"),
        ),
    );
    expect(direct).toEqual([]);
  });

  it("scans the generator and platform sources", () => {
    expectReach("generator + platform source files", files.length, 380);
  });

  it("the detector refuses a hand-spelled id and accepts a decider or a forwarded value", () => {
    expect(handSpelledOperationIds("operationId: `create${upperFirst(a)}`,\n")).toHaveLength(1);
    expect(handSpelledOperationIds('x(`operation_id="list${T}"`)\n')).toHaveLength(1);
    expect(handSpelledOperationIds("const opId = `${lowerFirst(h)}`;\n")).toHaveLength(1);
    expect(handSpelledOperationIds('x(`operationId: "${camelId(opList(B))}",`)\n')).toEqual([]);
    expect(handSpelledOperationIds("`operation_id: ${elixirString(op.operationId)}`\n")).toEqual(
      [],
    );
    expect(
      handSpelledOperationIds("`operation_id=${JSON.stringify(camelId(opCreate(a)))}`\n"),
    ).toEqual([]);
    expect(handSpelledOperationIds('`@router.get("/", operation_id="${opId}")`\n')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// OpenAPI schema component names come from the plan.
//
// `<X>ListResponse`, `<X>Paged`, `<Wf>InstanceResponse` and
// `<Wf>InstanceListResponse` are each a class every backend emits, the
// component its published spec names, and the type the frontend clients
// import; they agree only when every emitter reads `SCHEMA_NAMES`.
//
// THE DETECTOR is textual, over every generator and platform source but the
// plan: a `${…}` interpolation, or a `+ "…"` concatenation, immediately
// followed by one of the four suffixes is a finding.  A name whose prefix is
// not a domain name is waived by its exact text; a stale waiver fails.
// ---------------------------------------------------------------------------

const SCHEMA_SUFFIX = /^(?:InstanceListResponse|InstanceResponse|ListResponse|Paged)\b/;
const SCHEMA_CONCAT =
  /\+\s*["'`](?:InstanceListResponse|InstanceResponse|ListResponse|Paged)["'`]/g;

const SCHEMA_NAME_WAIVERS: readonly { file: string; text: string; standing: string }[] = [
  {
    file: "src/generator/_frontend/zod-schemas.ts",
    text: "${AUDIT_ENTRY_TYPE}ListResponse",
    standing: "the audit-history entry is a fixed runtime type, not a domain name",
  },
];

/** Schema names in `src` spelled from an interpolation or a concatenation. */
function handSpelledSchemaNames(src: string): string[] {
  const code = stripComments(src);
  const out: string[] = [];
  for (let i = code.indexOf("${"); i >= 0; i = code.indexOf("${", i + 2)) {
    let depth = 1;
    let j = i + 2;
    for (; j < code.length && depth > 0; j++) {
      if (code[j] === "{") depth++;
      else if (code[j] === "}") depth--;
    }
    const suffix = SCHEMA_SUFFIX.exec(code.slice(j));
    if (suffix) out.push(code.slice(i, j) + suffix[0]);
  }
  for (const m of code.matchAll(SCHEMA_CONCAT)) {
    out.push(m[0].replace(/\s+/, " ").replace(/[`']/g, '"'));
  }
  return out;
}

describe("symbol-plan census: OpenAPI schema component names come from the plan", () => {
  const files = ["src/generator", "src/platform"]
    .flatMap(liveSourceFiles)
    .filter((rel) => rel !== "src/generator/_symbols/plan.ts");
  const hits = files.flatMap((rel) =>
    handSpelledSchemaNames(fs.readFileSync(path.join(ROOT, rel), "utf8")).map((text) => ({
      file: rel,
      text,
    })),
  );
  const waived = (h: { file: string; text: string }): boolean =>
    SCHEMA_NAME_WAIVERS.some((w) => w.file === h.file && w.text === h.text);

  it("no emitter derives a schema component name from a domain name by hand", () => {
    const found = hits.filter((h) => !waived(h)).map((h) => `${h.file}: ${h.text}`);
    expect(found, "spell it as SCHEMA_NAMES.<name>(…) from the symbol plan").toEqual([]);
  });

  it("every schema-name waiver still names a live site", () => {
    const stale = SCHEMA_NAME_WAIVERS.filter(
      (w) => !hits.some((h) => h.file === w.file && h.text === w.text),
    ).map((w) => `${w.file}: ${w.text}`);
    expect(stale, "stale waiver").toEqual([]);
  });

  it("scans the generator and platform sources", () => {
    expectReach("generator + platform source files", files.length, 380);
  });

  it("the detector refuses a hand-spelled name and accepts the plan", () => {
    expect(handSpelledSchemaNames("x(`${agg.name}ListResponse`)\n")).toEqual([
      "${agg.name}ListResponse",
    ]);
    expect(handSpelledSchemaNames("`schema: ${upperFirst(wf.name)}InstanceResponse,`\n")).toEqual([
      "${upperFirst(wf.name)}InstanceResponse",
    ]);
    expect(handSpelledSchemaNames("`${f({ a })}InstanceListResponse`\n")).toEqual([
      "${f({ a })}InstanceListResponse",
    ]);
    expect(handSpelledSchemaNames('const n = stem + "Paged";\n')).toEqual(['+ "Paged"']);
    expect(handSpelledSchemaNames("`${SCHEMA_NAMES.paged(agg.name)}`\n")).toEqual([]);
    expect(handSpelledSchemaNames("`${T}Response ${T}PagedRow`\n")).toEqual([]);
    expect(handSpelledSchemaNames("// `${agg.name}ListResponse`\n")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// decimal.js's `Decimal` class is spelled through a hook, never bare.
//
// The defect class: the node backend spells the class bare in a module that
// also binds a model type named `Decimal`, and the two meet (TS2740 / TS2339
// on every money computation).  The node backend spells it through its import
// symbol (`T.Decimal` / `TT.Decimal`, `typescript/ts-symbols.ts`), which the
// module finalizer aliases beside a model type; the shared JS helpers take the
// spelling from their caller (`_expr/js-decimal.ts`), so the frontends keep
// the bare name their page shells import by scan.
//
// THE DETECTOR is textual over the node backend's sources and the shared
// helpers, comments excluded: a construction `new Decimal(`, a static
// `Decimal.<member>`, a returned or selected type `"Decimal"`, or an array
// type `Decimal[]`.  A fixed runtime module that binds no model type is waived
// by its exact line.
// ---------------------------------------------------------------------------

const DECIMAL_HOOK_SOURCES: readonly string[] = [
  ...liveSourceFiles("src/generator/typescript"),
  ...liveSourceFiles("src/platform/hono"),
  "src/generator/_expr/js-intrinsics.ts",
  "src/generator/_expr/js-collection-ops.ts",
  "src/generator/zod-refine.ts",
];

/** A bare spelling a fixed runtime module keeps: it is emitted verbatim and
 *  binds no model type, so nothing can clash with the class there. */
const BARE_DECIMAL_WAIVERS: readonly { file: string; line: string; standing: string }[] = [
  {
    file: "src/platform/hono/shared/emit.ts",
    line: "Decimal.set({ precision: ${DECIMAL_PRECISION} });",
    standing: "lib/decimal-setup.ts, a fixed module that imports only decimal.js",
  },
];

const BARE_DECIMAL =
  /\bnew Decimal\(|(?<![\w.$])Decimal\.[A-Za-z]|(?:return|\?|:)\s*"Decimal"|(?<![\w.$])Decimal\[\]/;

function bareDecimalLines(src: string): string[] {
  return stripComments(src)
    .split("\n")
    .filter((line) => BARE_DECIMAL.test(line))
    .map((line) => line.trim());
}

describe("symbol-plan census: decimal.js's Decimal is spelled through its hook", () => {
  it("no node or shared-helper source spells the class bare", () => {
    const found: string[] = [];
    for (const rel of DECIMAL_HOOK_SOURCES) {
      for (const line of bareDecimalLines(fs.readFileSync(path.join(ROOT, rel), "utf8"))) {
        if (BARE_DECIMAL_WAIVERS.some((w) => w.file === rel && line.includes(w.line))) continue;
        found.push(`${rel}: ${line}`);
      }
    }
    expect(
      found,
      "spell it T.Decimal / TT.Decimal on node, or take the caller's spelling in a shared helper",
    ).toEqual([]);
  });

  it("every waiver still names a live line", () => {
    for (const w of BARE_DECIMAL_WAIVERS) {
      const lines = bareDecimalLines(fs.readFileSync(path.join(ROOT, w.file), "utf8"));
      expect(
        lines.some((l) => l.includes(w.line)),
        `${w.file}: stale waiver`,
      ).toBe(true);
    }
  });

  it("scans the node backend and the shared helpers", () => {
    expectReach("node + shared-helper source files", DECIMAL_HOOK_SOURCES.length, 80);
  });

  it("the detector sees each bare spelling and ignores the hooks", () => {
    expect(bareDecimalLines("x(`new Decimal(${v})`);\n")).toHaveLength(1);
    expect(
      bareDecimalLines("x(`${r}.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)`);\n"),
    ).toHaveLength(1);
    expect(bareDecimalLines('      return "Decimal";\n')).toHaveLength(1);
    expect(bareDecimalLines("x(`new ${T.Decimal}(${v})`);\n")).toEqual([]);
    expect(bareDecimalLines("x(`${r}.toDecimalPlaces(2, ${decimal}.ROUND_HALF_EVEN)`);\n")).toEqual(
      [],
    );
    expect(bareDecimalLines('if (refsTsSymbol(scan, "Decimal")) go();\n')).toEqual([]);
    expect(bareDecimalLines("// new Decimal(0)\n")).toEqual([]);
  });
});
