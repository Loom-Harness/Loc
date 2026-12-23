// The record serializers (`src/generator/typescript/record-wire.ts`), run: the
// rendered module is compiled under strict `tsc` beside the value objects the
// generator emits, then imported and called.  Nothing emits the module, so no
// corpus fixture reaches it.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { finalizeTsModule } from "../../../src/generator/_imports/ts.js";
import {
  type AnswerEnv,
  answerWire,
  renderRecordWires,
} from "../../../src/generator/typescript/record-wire.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import type { BoundedContextIR, TypeIR } from "../../../src/ir/types/loom-ir.js";
import { allContexts } from "../../../src/ir/types/loom-ir.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";

const SOURCE = `
system Rec {
  subdomain People {
    context Staff {
      enum Tier { gold silver }
      valueObject Span { since: datetime  fee: money  tier: Tier }
      aggregate Employee is optimisticallyConcurrent { name: string  span: Span  create(name: string, span: Span) { name := name  span := span } }
      response Quote {
        total: money  at: datetime  span: Span  tiers: Tier[]  days: datetime[]
        who: Employee id  extra: json  doc: File
        note: string?  fees: money[]?
      }
      response EmployeeResponse { name: string }
      response Count { n: int }
      event Moved { at: datetime }
      error Refused { why: string }
      queryHandler One(): Quote requires true extern;
      queryHandler Many(): Quote[] requires true extern;
      queryHandler Maybe(): Count? requires true extern;
      queryHandler Page(): Count paged requires true extern;
      queryHandler ASpan(): Span requires true extern;
      queryHandler Event(): Moved requires true extern;
      queryHandler Instants(): datetime[] requires true extern;
      queryHandler Price(): money requires true extern;
      queryHandler Mixed(): Count or datetime or Span or Refused requires true extern;
      queryHandler Whole(): Employee requires true extern;
      queryHandler Declared(): EmployeeResponse requires true extern;
    }
  }
  api StaffApi { route GET "/one" -> Staff.One }
  storage primary { type: postgres }
  resource st { for: Staff, kind: state, use: primary }
  deployable d { platform: node  contexts: [Staff]  dataSources: [st]  serves: StaffApi  port: 4000 }
}`;

const MODULE = "~/staff/serializers";
let dir: string;
let ctx: BoundedContextIR;
const returns = new Map<string, TypeIR>();

const env = (): AnswerEnv => ({
  ctx,
  module: MODULE,
  owned: (kind, name, expr) => `ownedWire(${JSON.stringify(`${kind} ${name}`)}, ${expr})`,
  auditEntry: (expr) => `ownedWire("audit", ${expr})`,
});

/** One context, so a barrel (`~@ids`) is that context's own file. */
const finalize = (text: string, file: string): string =>
  finalizeTsModule(text, { path: file, resolve: (m) => m.replace(/^~@/, "~/staff/") });

function write(rel: string, text: string): void {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

const tsc = (...files: string[]): string => {
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        esModuleInterop: true,
        skipLibCheck: true,
        noEmit: true,
        erasableSyntaxOnly: true,
        types: [],
      },
      files,
    }),
  );
  try {
    execFileSync("npx", ["tsc", "-p", path.join(dir, "tsconfig.json")], { encoding: "utf8" });
    return "";
  } catch (err) {
    return (err as { stdout: string }).stdout;
  }
};

beforeAll(async () => {
  const { model, errors } = await parseString(SOURCE);
  expect(errors).toEqual([]);
  const loom = enrichLoomModel(lowerModel(model));
  ctx = allContexts(loom).find((c) => c.name === "Staff")!;
  for (const h of ctx.queryHandlers ?? []) if (h.returnType) returns.set(h.name, h.returnType);

  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-record-wire-"));
  fs.symlinkSync(path.resolve("node_modules"), path.join(dir, "node_modules"), "dir");
  const files = await generateSystemFiles(SOURCE);
  for (const [rel, text] of files) {
    if (/^d\/(staff\/(value-objects|ids|events)|kernel\/.*)\.ts$/.test(rel))
      write(rel.slice(2), text);
  }
  // The id module's generator, a dependency only the generated project has.
  write("uuidv7.d.ts", 'declare module "uuidv7" {\n  export function uuidv7(): string;\n}\n');
  write("platform/wire.ts", fs.readFileSync("kit/node/platform/wire.ts", "utf8"));
  const rendered = renderRecordWires([...returns.values()], ctx)!;
  write("staff/serializers.ts", finalize(rendered, "staff/serializers.ts"));
  // One function per declared result, as a route would answer it.
  const probe = [...returns].map(
    ([name, t]) =>
      `export const answer${name} = (c: Context, v: ${name === "Whole" || name === "Declared" ? "{ name: string }" : `Parameters<typeof raw${name}>[0]`}) => answer(c, ${answerWire(t, "v", env())}, 200);`,
  );
  write("probe.ts", finalize(PROBE_HEAD + probe.join("\n"), "probe.ts"));
}, 60_000);

afterAll(() => dir && fs.rmSync(dir, { recursive: true, force: true }));

/** The in-memory type each result has when a body answers it. */
const PROBE_HEAD = `
import type { Context } from "hono";
import type { Decimal as Dec } from "decimal.js";
import { answer, wire } from "./platform/wire";
type Serializers = typeof import("./staff/serializers");
type Quote = Parameters<Serializers["quoteWire"]>[0];
type Count = Parameters<Serializers["countWire"]>[0];
type Moved = Parameters<Serializers["movedWire"]>[0];
type Span = Parameters<Serializers["spanWire"]>[0];
declare function rawOne(v: Quote): void;
declare function rawMany(v: Quote[]): void;
declare function rawMaybe(v: Count | null): void;
declare function rawPage(v: { items: Count[]; page: number; pageSize: number; total: number; totalPages: number }): void;
declare function rawASpan(v: Span): void;
declare function rawEvent(v: Moved): void;
declare function rawInstants(v: Date[]): void;
declare function rawPrice(v: Dec): void;
declare function rawMixed(v: ({ type: "Count" } & Count) | { type: "datetime"; value: Date } | ({ type: "Span" } & Span)): void;
const ownedWire = <T extends object>(by: string, v: T) => wire({ by, ...v });
`;

describe("record serializers", () => {
  it("compile under strict tsc, with every answer behind the door", () => {
    expect(tsc("uuidv7.d.ts", "staff/serializers.ts", "probe.ts")).toBe("");
  });

  it("answer the wire form at every depth", async () => {
    const load = (rel: string) =>
      import(/* @vite-ignore */ pathToFileURL(path.join(dir, rel)).href);
    const probe = await load("probe.ts");
    const { Span, Tier } = await load("staff/value-objects.ts");
    const { Decimal } = await import("decimal.js");
    const { Hono } = await import("hono");
    const send = async (name: string, value: unknown): Promise<unknown> => {
      const app = new Hono();
      app.onError((err) => {
        throw err;
      });
      app.get("/", (c) => probe[`answer${name}`](c, value));
      const res = await app.request("/");
      expect(res.status).toBe(200);
      return res.json();
    };
    const at = new Date("2026-01-01T10:00:00.000Z");
    const span = new Span(at, new Decimal("2.5"), Tier.gold);
    const spanWire = { since: "2026-01-01T10:00:00Z", fee: "2.5000", tier: "gold" };
    const quote = {
      total: new Decimal("12.50"),
      at,
      span,
      tiers: [Tier.silver],
      days: [at],
      who: "e1",
      extra: { any: [1] },
      doc: { url: "u", key: "k", contentType: "t", size: 1 },
    };
    const quoteWire = {
      total: "12.5000",
      at: "2026-01-01T10:00:00Z",
      span: spanWire,
      tiers: ["silver"],
      days: ["2026-01-01T10:00:00Z"],
      who: "e1",
      extra: { any: [1] },
      doc: { url: "u", key: "k", contentType: "t", size: 1 },
      note: null,
      fees: null,
    };
    expect(await send("One", quote)).toEqual(quoteWire);
    expect(quote.total).toBeInstanceOf(Decimal);
    expect(await send("One", { ...quote, note: "n", fees: [new Decimal("1")] })).toEqual({
      ...quoteWire,
      note: "n",
      fees: ["1.0000"],
    });
    expect(await send("Many", [quote])).toEqual([quoteWire]);
    expect(await send("Maybe", null)).toBeNull();
    expect(await send("Maybe", { n: 1 })).toEqual({ n: 1 });
    const page = { page: 1, pageSize: 10, total: 1, totalPages: 1 };
    expect(await send("Page", { items: [{ n: 1 }], ...page })).toEqual({
      items: [{ n: 1 }],
      ...page,
    });
    expect(await send("ASpan", span)).toEqual(spanWire);
    expect(await send("Event", { at })).toEqual({ at: "2026-01-01T10:00:00Z" });
    expect(await send("Instants", [at])).toEqual(["2026-01-01T10:00:00Z"]);
    expect(await send("Price", new Decimal("7"))).toBe("7.0000");
    expect(await send("Mixed", { type: "Count", n: 2 })).toEqual({ type: "Count", n: 2 });
    expect(await send("Mixed", { type: "datetime", value: at })).toEqual({
      type: "datetime",
      value: "2026-01-01T10:00:00Z",
    });
    expect(await send("Whole", { name: "Ada" })).toEqual({ by: "aggregate Employee", name: "Ada" });
    // The record that describes an aggregate is answered by the aggregate's serializer.
    expect(await send("Declared", { name: "Ada" })).toEqual({
      by: "aggregate Employee",
      name: "Ada",
    });
  });

  it("refuses a type no route answers", () => {
    for (const t of [
      { kind: "primitive", name: "bytes" },
      { kind: "slot" },
      { kind: "entity", name: "User", declKind: "principal" },
    ] as TypeIR[]) {
      expect(() => answerWire(t, "v", env())).toThrow(/cannot answer a value of type/);
    }
  });
});
