// PROTOTYPE for #7878 step 9, second pass: the cases the first one left open,
// for the option the owner chose (generated functions over a read-only row).
// Each snippet is the body of a hand-written handler compiled against the
// generated modules; the run-time half executes them over a fake store.
import { readFileSync } from "node:fs";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import {
  applyGatedFunctions,
  refusedImports,
} from "../../../src/platform/hono/shared/gated-functions-prototype.js";
import {
  buildLoomModelUnchecked,
  enrichedContexts,
  generateSystemFilesUnchecked,
} from "../../_helpers/index.js";

const SOURCE = readFileSync("prototypes/7878-gates/gaps.ddd", "utf8");
const WHY = "a gated event-sourced create is refused today; this prototype is what would lift that";

let tree: Map<string, string>;
let app: Map<string, string>;
let ctx: ReturnType<typeof enrichedContexts>[number];
beforeAll(async () => {
  const [files, loom] = await Promise.all([
    generateSystemFilesUnchecked(SOURCE, WHY),
    buildLoomModelUnchecked(SOURCE, WHY),
  ]);
  ctx = enrichedContexts(loom).find((c) => c.name === "Desk")!;
  app = new Map([...files].flatMap(([p, t]) => (p.startsWith("d/") ? [[p.slice(2), t]] : [])));
  tree = applyGatedFunctions(app, ctx);
  // The stores need the database packages; their ports carry the same types.
  for (const a of ["Note", "Seal", "Ledger"])
    tree.set(
      `desk/${a.toLowerCase()}.repository.ts`,
      `import type { ${a}RepositoryPort } from "./repository-ports";
export declare class ${a}Repository implements ${a}RepositoryPort { constructor(db: { sql: true }, events: unknown); }
export interface ${a}Repository extends ${a}RepositoryPort {}`,
    );
  tree.set("uuidv7.d.ts", `declare module "uuidv7" { export function uuidv7(): string; }`);
});

const NEEDED =
  /^(platform\/(gate|store|auth\/user-types)|kernel\/errors|host\/events|desk\/(\w+(\.gates|\.repository)?|repository-ports|value-objects))\.ts$|\.d\.ts$/;
const SKIP = /(dispatch|bus|schema|public)\.ts$/;
const PRELUDE = `
import type { SignedIn } from "../platform/gate";
import type { LedgerId, NoteId } from "./ids";
import { Ledger } from "./ledger";
import * as ledgerGates from "./ledger.gates";
import type { LedgerRepository } from "./ledger.repository";
import { Note } from "./note";
import * as gates from "./note.gates";
import type { NoteRepository } from "./note.repository";
export async function handler(caller: SignedIn, db: { sql: true }, notes: NoteRepository, ledgers: LedgerRepository, id: NoteId, lid: LedgerId) {
  const note = await notes.getById(id);
  const ledger = await ledgers.getById(lid);
`;

function compile(snippets: readonly string[]): string[][] {
  const root = "/app/";
  const files = new Map(
    [...tree].filter(([p]) => NEEDED.test(p) && !SKIP.test(p)).map(([p, t]) => [root + p, t]),
  );
  for (const [i, s] of snippets.entries())
    files.set(`${root}desk/case${i}.ts`, `${PRELUDE}${s}\n}\n`);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: ["node"],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.directoryExists = (d) => d.startsWith("/app") || ts.sys.directoryExists(d);
  host.fileExists = (f) => files.has(f) || fileExists(f);
  host.readFile = (f) => files.get(f) ?? readFile(f);
  host.getSourceFile = (f, v) =>
    files.has(f) ? ts.createSourceFile(f, files.get(f)!, v) : getSourceFile.call(host, f, v);
  const all = ts.getPreEmitDiagnostics(ts.createProgram([...files.keys()], options, host));
  const text = (d: ts.Diagnostic) =>
    `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
  expect(
    all
      .filter((d) => !d.file?.fileName.includes("/desk/case"))
      .map((d) => `${d.file?.fileName}: ${text(d)}`),
  ).toEqual([]);
  return snippets.map((_, i) =>
    all.filter((d) => d.file?.fileName === `${root}desk/case${i}.ts`).map(text),
  );
}

const CASES: readonly (readonly [what: string, code: string, verdict: "ok" | RegExp])[] = [
  [
    "update: one field",
    `gates.updateNote(caller, note, { size: 3 }); await notes.save(note);`,
    "ok",
  ],
  ["update: called on the row", `note.update("t", 1, [], null);`, /^TS2339/],
  ["update: an unknown field", `gates.updateNote(caller, note, { sise: 3 });`, /^TS2353/],
  ["update: without a caller", `gates.updateNote(note, { size: 3 });`, /^TS2554/],
  ["remove", `await notes.remove(gates.destroyNote(caller, note));`, "ok"],
  ["remove: a bare id", `await notes.remove(note.id);`, /^TS2345/],
  ["remove: an unchecked row", `await notes.remove(note);`, /^TS2345/],
  [
    "remove: a new row",
    `gates.destroyNote(caller, gates.newNote(caller, { title: "t", size: 1, tags: [] }));`,
    /^TS2345/,
  ],
  [
    "event-sourced create",
    `await ledgers.insert(ledgerGates.newLedger(caller, { owner: "o" }));`,
    "ok",
  ],
  [
    "event-sourced create: ungated",
    `await ledgers.save(Ledger.create({ owner: "o" }));`,
    /^TS2345/,
  ],
  [
    "event-sourced operation",
    `ledgerGates.addLedger(caller, ledger, 3); await ledgers.save(ledger);`,
    "ok",
  ],
  ["event-sourced operation on the row", `ledger.add(3);`, /^TS2339/],
  ["exists gate", `await gates.relabelNote(db, note, "x"); await notes.save(note);`, "ok"],
  ["exists gate: no database handle", `await gates.relabelNote(note, "x");`, /^TS2554/],
  ["a list field changed in place", `note.tags.push("x");`, /^TS2339/],
  ["a list field's item replaced", `note.tags[0] = "x";`, /^TS2542/],
  ["a part added in place", `note.lines.push(note.lines[0]!);`, /^TS2339/],
  ["a part changed in place", `note.lines[0]!.text = "x";`, /^TS2540/],
  [
    "OPEN (throws at run time): exists gate without await",
    `gates.relabelNote(db, note, "x"); await notes.save(note);`,
    "ok",
  ],
  ["OPEN: narrowing by class", `if (note instanceof Note) note.addLine("x");`, "ok"],
];

describe("what tsc says to a hand-written handler", () => {
  let got: string[][];
  beforeAll(() => {
    got = compile(CASES.map(([, code]) => code));
  });
  it.each(
    CASES.map(([what, , verdict], i) => [what, verdict, i] as const),
  )("%s", (_w, verdict, i) => {
    if (verdict === "ok") expect(got[i]).toEqual([]);
    else {
      expect(got[i]).toHaveLength(1);
      expect(got[i]![0]).toMatch(verdict);
    }
  });
});

/** Runs an async body over the generated modules and a store that records. */
async function run(body: string, sealed: boolean): Promise<unknown> {
  const loaded = new Map<string, Record<string, unknown>>();
  let ids = 0;
  const load = (path: string, text: string): Record<string, unknown> => {
    const exports: Record<string, unknown> = {};
    loaded.set(path, exports);
    const js = ts.transpileModule(text, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const require = (spec: string): Record<string, unknown> => {
      if (spec === "uuidv7") return { uuidv7: () => String(++ids) };
      const to = new URL(`${spec}.ts`, `http://x/${path}`).pathname.slice(1);
      if (to.endsWith("seal.repository.ts"))
        return {
          SealRepository: class {
            async existsForNoteRelabel0() {
              asked.count++;
              return sealed ? {} : null;
            }
          },
        };
      return loaded.get(to) ?? load(to, tree.get(to)!);
    };
    new Function("exports", "require", "asked", js)(exports, require, asked);
    return exports;
  };
  const asked = { count: 0 };
  const { main } = load(
    "desk/x.ts",
    `import { assertSettled } from "../platform/gate";
import { principalScope } from "../platform/store";
import * as gates from "./note.gates";
declare const asked: { count: number };
const as = (role: string): any => principalScope({ id: role, role } as any, null);
const note: any = gates.newNote(as("agent"), { title: "t", size: 1, tags: ["a"] });
const saved: unknown[] = [];
const save = async (n: any) => { assertSettled(n); saved.push([n.title, n.size]); };
const attempt = async (f: () => unknown) => { try { await f(); return "ran"; } catch (e) { return (e as Error).message; } };
export async function main() { ${body} }`,
  );
  return (main as () => Promise<unknown>)();
}

describe("what happens at run time", () => {
  it("an update keeps the fields left out and judges the masked one only when it is sent", async () => {
    expect(
      await run(
        `return [
  await attempt(() => gates.updateNote(as("agent"), note, { size: 5 })), note.title, note.size,
  await attempt(() => gates.updateNote(as("agent"), note, { size: 9, secret: "s" })), note.size,
  await attempt(() => gates.updateNote(as("manager"), note, { size: 9 })),
];`,
        false,
      ),
    ).toEqual([
      "ran",
      "t",
      5,
      expect.stringContaining("Note.secret"),
      5,
      "Forbidden: AgentSmall()",
    ]);
  });
  it("an exists gate asks once, and refuses", async () => {
    const body = `return [await attempt(() => gates.relabelNote({} as any, note, "x")), note.title, asked.count];`;
    expect(await run(body, false)).toEqual(["ran", "x", 1]);
    expect(await run(body, true)).toEqual([expect.stringContaining("Forbidden"), "t", 1]);
  });
  it("a row whose act was not awaited cannot be saved, allowed or refused", async () => {
    for (const sealed of [false, true])
      expect(
        await run(
          `const first = await attempt(async () => { gates.relabelNote({} as any, note, "x"); await save(note); });
await new Promise((r) => setTimeout(r, 5));
return [first, saved.length, await attempt(() => save(note)), saved.length];`,
          sealed,
        ),
      ).toEqual(["relabelNote was not awaited before the row was saved", 0, "ran", 1]);
  });
  it("a refused destroy returns nothing to remove", async () => {
    expect(
      await run(
        `return [await attempt(() => gates.destroyNote(as("manager"), note)), gates.destroyNote(as("agent"), note) === note];`,
        false,
      ),
    ).toEqual(["Forbidden: AgentSmall()", true]);
  });
});

describe("the import refusal", () => {
  const hand = (text: string): string[] =>
    refusedImports(new Map([["desk/by-hand-handler-impl.ts", text]]), ctx);
  it("finds nothing in the converted app, and the class imports of today's", () => {
    expect(refusedImports(applyGatedFunctions(app, ctx), ctx)).toEqual([]);
    expect(refusedImports(app, ctx).length).toBeGreaterThan(0);
  });
  it("refuses a hand-written file that names the class or makes a caller", () => {
    expect(hand(`import { Note } from "./note";`)).toHaveLength(1);
    expect(hand(`import * as n from "./note";`)).toHaveLength(1);
    expect(hand(`import { type Line, Note as N } from "./note";`)).toHaveLength(1);
    expect(hand(`import { principalScope } from "../platform/store";`)).toHaveLength(1);
    expect(
      hand(`import type { Note } from "./note";\nimport { newNote } from "./note.gates";`),
    ).toEqual([]);
  });
});
