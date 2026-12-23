// PROTOTYPE for #7878 step 9: what `tsc` catches in each spelling of the
// operation gate, and what it lets through.  Every snippet is the body of one
// hand-written handler compiled against the generated modules, so a refusal is
// the refusal an author sees.  `ok` rows are the positive control and the list
// of what stays open.
import { readFileSync } from "node:fs";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import {
  applyGatePrototype,
  type GateSpelling,
} from "../../../src/platform/hono/shared/gate-prototype.js";
import { buildLoomModel, enrichedContexts, generateSystemFiles } from "../../_helpers/index.js";

const SOURCE = readFileSync("prototypes/7878-gates/gated-orders.ddd", "utf8");

/** The generated modules a handler reaches that need no npm package. */
const NEEDED = [
  "platform/gate.ts",
  "platform/store.ts",
  "platform/auth/user-types.ts",
  "kernel/errors.ts",
  "desk/order.ts",
  "desk/order.gates.ts",
  "desk/ids.ts",
  "desk/events.ts",
  "host/events.ts",
  "desk/repository-ports.ts",
];
const PRELUDE = `
import type { SignedIn } from "../platform/gate";
import { anonymousScope, principalScope, reactionScope, tenantScope } from "../platform/store";
import { Order } from "./order";
import * as gates from "./order.gates";
import type { LoadedOrder, NewOrder } from "./order.gates";
import type { OrderRepositoryPort } from "./repository-ports";
import type { OrderId } from "./ids";
export async function handler(orders: OrderRepositoryPort, caller: SignedIn, id: OrderId, id2: OrderId) {
  const order = await orders.getById(id);
  const other = await orders.getById(id2);
`;

const trees = {} as Record<GateSpelling, Map<string, string>>;
beforeAll(async () => {
  const [files, loom] = await Promise.all([generateSystemFiles(SOURCE), buildLoomModel(SOURCE)]);
  const ctx = enrichedContexts(loom).find((c) => c.name === "Desk")!;
  const app = new Map(
    [...files].flatMap(([p, t]) => (p.startsWith("d/") ? [[p.slice(2), t]] : [])),
  );
  for (const s of ["proof", "function"] as const) {
    const all = applyGatePrototype(app, ctx, "Order", s);
    trees[s] = new Map([...all].filter(([p]) => NEEDED.includes(p)));
    trees[s].set("uuidv7.d.ts", `declare module "uuidv7" { export function uuidv7(): string; }`);
  }
});

/** The messages `tsc --strict` gives each snippet, all compiled in one program. */
function compile(spelling: GateSpelling, snippets: readonly string[]): string[][] {
  const root = "/app/";
  const files = new Map([...trees[spelling]].map(([p, t]) => [root + p, t]));
  for (const [i, s] of snippets.entries())
    files.set(`${root}desk/case${i}.ts`, `${PRELUDE}${s}\n}\n`);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    erasableSyntaxOnly: true,
    skipLibCheck: true,
    types: ["node"],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  // The tree is in memory: every folder of it "exists".
  host.directoryExists = (d) => d.startsWith("/app") || ts.sys.directoryExists(d);
  host.fileExists = (f) => files.has(f) || fileExists(f);
  host.readFile = (f) => files.get(f) ?? readFile(f);
  host.getSourceFile = (f, v) =>
    files.has(f) ? ts.createSourceFile(f, files.get(f)!, v) : getSourceFile.call(host, f, v);
  const program = ts.createProgram([...files.keys()], options, host);
  const all = ts.getPreEmitDiagnostics(program);
  const text = (d: ts.Diagnostic) =>
    `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
  const outside = all.filter((d) => !d.file?.fileName.includes("/desk/case"));
  expect(outside.map((d) => `${d.file?.fileName}: ${text(d)}`)).toEqual([]);
  return snippets.map((_, i) =>
    all.filter((d) => d.file?.fileName === `${root}desk/case${i}.ts`).map(text),
  );
}

type Case = readonly [what: string, code: string, verdict: "ok" | RegExp];

const SHARED: readonly Case[] = [
  [
    "a checked create is inserted",
    `await orders.insert(gates.newOrder(caller, { code: "A" }));`,
    "ok",
  ],
  [
    "an unchecked new row, inserted",
    `await orders.insert(Order.create({ code: "A" }));`,
    /^TS2345/,
  ],
  ["an unchecked new row, saved", `await orders.save(Order.create({ code: "A" }));`, /^TS2345/],
  [
    "a checked new row, saved",
    `await orders.save(gates.newOrder(caller, { code: "A" }));`,
    /^TS2345/,
  ],
  ["a create without a caller", `gates.newOrder({ code: "A" });`, /^TS2554/],
  [
    "a hand-made caller",
    `gates.newOrder({ kind: "principal", user: caller.user, tenant: null }, { code: "A" });`,
    /^TS2345/,
  ],
  [
    "a copied caller with another role",
    `gates.newOrder({ ...caller, user: { id: "x", role: "agent" as const } }, { code: "A" });`,
    /^TS2345/,
  ],
  ["an anonymous caller", `gates.newOrder(anonymousScope(), { code: "A" });`, /^TS2345/],
  [
    "a tenant scope as caller",
    `gates.newOrder(tenantScope("t", "why"), { code: "A" });`,
    /^TS2345/,
  ],
  ["a private field set directly", `order._status = "shipped";`, /^TS(2341|2339|2551)/],
  // Still open.
  [
    "OPEN: a caller minted by hand",
    `gates.newOrder(principalScope({ id: "x", role: "agent" }, null), { code: "A" });`,
    "ok",
  ],
  [
    "OPEN: a reaction caller minted by hand",
    `gates.newOrder(reactionScope({ id: "x", role: "" }, null, "because"), { code: "A" });`,
    "ok",
  ],
  [
    "OPEN: a cast on the row",
    `await orders.insert(Order.create({ code: "A" }) as unknown as NewOrder);`,
    "ok",
  ],
];

const PROOF: readonly Case[] = [
  [
    "the gated call",
    `order.ship(gates.mayShipOrder(caller, order), "DHL"); await orders.save(order);`,
    "ok",
  ],
  [
    "a proof made before the load",
    `const p = gates.mayArchiveOrder(caller); order.archive(p);`,
    "ok",
  ],
  ["no proof", `order.ship("DHL");`, /^TS2554/],
  ["another operation's proof", `order.ship(gates.mayArchiveOrder(caller), "DHL");`, /^TS2345/],
  [
    "a hand-made proof",
    `order.ship({ op: "ship", row: order, args: undefined, on: () => undefined }, "DHL");`,
    /^TS2345/,
  ],
  ["a copied proof", `order.ship({ ...gates.mayShipOrder(caller, order) }, "DHL");`, /^TS2345/],
  [
    "other arguments than the checked ones",
    `order.discount(gates.mayDiscountOrder(caller, 5), 50);`,
    /^TS2554/,
  ],
  [
    "OPEN (throws at run time): another row's proof",
    `order.ship(gates.mayShipOrder(caller, other), "DHL");`,
    "ok",
  ],
  [
    "OPEN: a proof used after the row changed",
    `const p = gates.mayShipOrder(caller, order); order.reopen(); order.ship(p, "DHL"); order.ship(p, "UPS");`,
    "ok",
  ],
  ["OPEN: a read-only handler changes a row with an ungated operation", `order.reopen();`, "ok"],
];

const FUNCTION: readonly Case[] = [
  ["the gated call", `gates.shipOrder(caller, order, "DHL"); await orders.save(order);`, "ok"],
  ["the ungated operation", `gates.reopenOrder(order);`, "ok"],
  [
    "an operation on a checked new row",
    `const o = gates.newOrder(caller, { code: "A" }); gates.shipOrder(caller, o, "DHL"); await orders.insert(o);`,
    "ok",
  ],
  ["the row is readable", `const s: string = order.status + order.code; return s;`, "ok"],
  ["the operation called on the row", `order.ship("DHL");`, /^TS2339/],
  ["an ungated operation called on the row", `order.reopen();`, /^TS2339/],
  ["the function without a caller", `gates.shipOrder(order, "DHL");`, /^TS2554/],
  ["an unchecked row", `gates.shipOrder(caller, Order.create({ code: "A" }), "DHL");`, /^TS2345/],
  [
    "the row passed to code that changes an Order",
    `((o: Order) => o.ship("DHL"))(order);`,
    /^TS2345/,
  ],
  ["OPEN: narrowing by class", `if (order instanceof Order) order.ship("DHL");`, "ok"],
  ["OPEN: a cast on the row", `(order as unknown as Order).ship("DHL");`, "ok"],
];

describe.each([
  ["proof", [...SHARED, ...PROOF]],
  ["function", [...SHARED, ...FUNCTION]],
] as const)("%s: what tsc says to a hand-written handler", (spelling, cases) => {
  let got: string[][];
  beforeAll(() => {
    got = compile(
      spelling,
      cases.map(([, code]) => code),
    );
  });
  it.each(
    cases.map(([what, , verdict], i) => [what, verdict, i] as const),
  )("%s", (_w, verdict, i) => {
    if (verdict === "ok") expect(got[i]).toEqual([]);
    else {
      expect(got[i]).toHaveLength(1);
      expect(got[i]![0]).toMatch(verdict);
    }
  });
});

/** Runs `body` as `desk/x.ts` over the generated modules. */
function run(spelling: GateSpelling, body: string): unknown {
  const loaded = new Map<string, Record<string, unknown>>();
  let n = 0;
  const load = (path: string, text: string): Record<string, unknown> => {
    const exports: Record<string, unknown> = {};
    loaded.set(path, exports);
    const js = ts.transpileModule(text, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const require = (spec: string): Record<string, unknown> => {
      if (spec === "uuidv7") return { uuidv7: () => String(++n) };
      const to = new URL(`${spec}.ts`, `http://x/${path}`).pathname.slice(1);
      const source = trees[spelling].get(to);
      if (source === undefined) throw new Error(`no generated module ${to}`);
      return loaded.get(to) ?? load(to, source);
    };
    new Function("exports", "require", js)(exports, require);
    return exports;
  };
  return load("desk/x.ts", body).result;
}

const RUN = `
import { principalScope, reactionScope } from "../platform/store";
import { Order } from "./order";
import * as gates from "./order.gates";
const agent = principalScope({ id: "a", role: "agent" }, null);
const clerk = principalScope({ id: "c", role: "clerk" }, null);
const system = reactionScope({ id: "", role: "", isSystem: true }, null, "test");
const row = (code: string): any => Order.create({ code });
const attempt = (f: () => unknown): string => { try { f(); return "ran"; } catch (e) { return (e as Error).message; } };
`;

describe("what happens at run time", () => {
  it("the create gate judges a signed-in caller and lets a reaction through, in both spellings", () => {
    for (const s of ["proof", "function"] as const)
      expect(
        run(
          s,
          `${RUN} export const result = [agent, clerk, system].map((c) => attempt(() => gates.newOrder(c, { code: "A" })));`,
        ),
      ).toEqual(["ran", expect.stringContaining("Forbidden"), "ran"]);
  });
  it("proof: another row's proof throws; a proof outlives the state it was checked on", () => {
    expect(
      run(
        "proof",
        `${RUN}
const a = row("A"), b = row("hold");
const p = gates.mayShipOrder(agent, a);
export const result = [
  attempt(() => b.ship(p, "DHL")),
  attempt(() => { a.ship(p, "DHL"); a.reopen(); a._code = "hold"; a.ship(p, "UPS"); }),
];`,
      ),
    ).toEqual(["the gate of 'ship' was checked on another row", "ran"]);
  });
  it("function: the gate is judged on the row as it is at the call", () => {
    expect(
      run(
        "function",
        `${RUN}
const a = row("A");
export const result = [
  attempt(() => { gates.shipOrder(agent, a, "DHL"); gates.reopenOrder(a); }),
  (a._code = "hold", attempt(() => gates.shipOrder(agent, a, "UPS"))),
  attempt(() => gates.archiveOrder(system, a)),
];`,
      ),
    ).toEqual(["ran", expect.stringContaining("Forbidden"), "ran"]);
  });
});
