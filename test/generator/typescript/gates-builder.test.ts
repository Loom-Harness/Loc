// The gates module of an aggregate (`gates-builder.ts`): what a hand-written
// handler over it compiles to, and what its functions do when they run.  No app
// ships the module yet, so neither the corpus nor a booted tier reaches it.
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { gateNames, renderGatesModule } from "../../../src/generator/typescript/gates-builder.js";
import { contextFiles, nodeModuleResolver } from "../../../src/generator/typescript/layout.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";
import { errorsIn } from "../../_helpers/generated-tsc.js";
import { buildLoomModel, enrichedContexts, generateSystemFiles } from "../../_helpers/index.js";

const SOURCE = `
system S {
  roles { agent manager }
  user { id: string  role: string }
  subdomain M {
    context Desk has handlers {
      aggregate Order {
        code: string
        carrier: string = ""
        percent: int = 0
        create(code: string) requires currentUser.role == agent { code := code }
        operation ship(order: string) requires currentUser.role == agent && code != "hold" { carrier := order }
        operation archive() requires currentUser.isSystem || currentUser.role == manager { carrier := "archived" }
        operation discount(percent: int) requires currentUser.role == agent && percent <= 10 { percent := percent }
        operation mayShip() { carrier := "maybe" }
        operation reopen(): string { carrier := ""  return code }
        destroy requires currentUser.role == manager && code != "keep" { }
      }
      aggregate Seal { category: string  create(category: string) { category := category } }
      aggregate Note has crud(requires: IsAgent) {
        title: string
        size: int
        tags: string[]
        secret: string? mask unless currentUser.role == manager
        operation relabel(to: string) requires !exists Seal as z where z.category == this.title { title := to }
        operation publish() when !exists Seal as z where z.category == this.title { size := 100 }
      }
      policy IsAgent(): bool = currentUser.role == agent
      aggregate Ledger persistedAs: eventLog {
        owner: string
        total: int
        create open(owner: string) { emit Opened { ledger: id, owner: owner } }
        operation add(n: int) requires currentUser.role == agent && total < 100 { emit Added { ledger: id, n: n } }
        apply(e: Opened) { owner := e.owner  total := 0 }
        apply(e: Added) { total := total + e.n }
      }
      event Opened { ledger: Ledger id, owner: string }
      event Added { ledger: Ledger id, n: int }
    }
  }
  api A has routes(of: M)
  storage pg { type: postgres }
  resource st { for: Desk, kind: state, use: pg }
  resource lg { for: Desk, kind: eventLog, use: pg }
  deployable d { platform: node  contexts: [Desk]  dataSources: [st, lg]  serves: A  port: 4000  auth: required }
}
language Domain {
  term Order { plural: Orders }
  term Seal { plural: Seals }
  term Note { plural: Notes }
  term Ledger { plural: Ledgers }
}`;

const kit = (f: string): string =>
  readFileSync(path.resolve(__dirname, "../../../kit/node", f), "utf8");
/** The generated app of `source` with the gates modules of its context `Desk`. */
async function gated(source: string) {
  const [files, loom] = await Promise.all([generateSystemFiles(source), buildLoomModel(source)]);
  const tree = new Map(
    [...files].flatMap(([p, t]) => (p.startsWith("d/") ? [[p.slice(2), t]] : [])),
  );
  const ctx = enrichedContexts(loom).find((c) => c.name === "Desk")!;
  const sink = new TsOutputMap("gates", nodeModuleResolver([ctx]));
  for (const agg of ctx.aggregates)
    if (!agg.isAbstract)
      sink.set(contextFiles("Desk").aggregateGates(agg.name), renderGatesModule(agg, ctx));
  for (const [p, t] of sink) tree.set(p, t);
  for (const f of ["platform/row.ts", "platform/gate.ts"]) tree.set(f, kit(f));
  return { tree, ctx };
}

let app: Map<string, string>;
let orderNames: ReturnType<typeof gateNames>;
beforeAll(async () => {
  const { tree, ctx } = await gated(SOURCE);
  app = tree;
  orderNames = gateNames(ctx.aggregates.find((a) => a.name === "Order")!);
});

const PRELUDE = `
import type { Actor } from "../platform/row";
import type { User } from "../platform/auth/user-types";
import { anonymousScope, type Db, tenantScope } from "../platform/store";
import * as ledgers from "./ledger.gates";
import { Note } from "./note";
import * as notes from "./note.gates";
import { Order } from "./order";
import * as orders from "./order.gates";
interface Store<L, N, R> { save(row: L): Promise<void>; insert(row: N): Promise<void>; remove(row: R): Promise<void> }
declare const caller: Actor<User>;
declare const db: Db;
declare const order: orders.LoadedOrder;
declare const note: notes.LoadedNote;
declare const ledger: ledgers.LoadedLedger;
declare const orderStore: Store<orders.LoadedOrder, orders.NewOrder, orders.RemovedOrder>;
declare const noteStore: Store<notes.LoadedNote, notes.NewNote, notes.RemovedNote>;
export async function handler() {
`;
/** What `tsc` says to a handler with this body: `ok`, or its error codes. */
const verdict = (body: string): string => {
  const file = "desk/handler.ts";
  const errors = errorsIn(new Map([...app, [file, `${PRELUDE}${body}\n}\n`]]), [file]);
  return errors.map((e) => /TS\d+/.exec(e)![0]).join(" ") || "ok";
};

it("the modules compile, one whose act has two gates on the same claim included", () => {
  const modules = [...app.keys()].filter((p) => p.endsWith(".gates.ts"));
  expect(modules).toHaveLength(4);
  expect(errorsIn(app, modules)).toEqual([]);
});

describe("a hand-written handler", () => {
  it("compiles when it goes through the functions", () => {
    expect(
      verdict(`
  const fresh = orders.newOrder(caller, { code: "A" });
  orders.shipOrder(caller, fresh, "DHL");
  await orderStore.insert(fresh);
  orders.shipOrder(caller, order, "DHL", () => {});
  const code: string = orders.reopenOrder(order);
  await orderStore.save(order);
  await orderStore.remove(orders.destroyOrder(caller, order));
  notes.updateNote(caller, note, { size: 3, secret: null });
  await notes.relabelNote(db, note, code);
  await notes.publishNote(db, note);
  await noteStore.save(note);
  ledgers.addLedger(caller, ledger, 3);
  ledgers.newLedger({ owner: "o" });
  if (orders.isOrder(note as unknown)) return;`),
    ).toBe("ok");
  });

  it.each([
    ["runs an operation on the row", `order.ship("DHL");`, "TS2339"],
    ["runs an ungated operation on the row", `order.reopen();`, "TS2339"],
    ["leaves the caller out", `orders.shipOrder(order, "DHL");`, "TS2554"],
    ["acts for nobody", `orders.shipOrder(anonymousScope(), order, "DHL");`, "TS2345"],
    ["acts for a tenant", `orders.shipOrder(tenantScope("t", "why"), order, "DHL");`, "TS2345"],
    [
      "copies the caller with another role",
      `orders.newOrder({ ...caller, user: { id: "x", role: "agent" } }, { code: "A" });`,
      "TS2345",
    ],
    ["saves an unchecked new row", `await orderStore.save(Order.create({ code: "A" }));`, "TS2345"],
    [
      "inserts an unchecked new row",
      `await orderStore.insert(Order.create({ code: "A" }));`,
      "TS2345",
    ],
    ["acts on an unchecked new row", `orders.reopenOrder(Order.create({ code: "A" }));`, "TS2345"],
    ["removes an unchecked row", `await orderStore.remove(order);`, "TS2345"],
    [
      "removes a row it never stored",
      `orders.destroyOrder(caller, orders.newOrder(caller, { code: "A" }));`,
      "TS2345",
    ],
    [
      "saves a row it let go",
      `await orderStore.save(orders.destroyOrder(caller, order));`,
      "TS2345",
    ],
    ["changes a list in place", `note.tags.push("x");`, "TS2339"],
    ["sends a field the update lacks", `notes.updateNote(caller, note, { sise: 3 });`, "TS2353"],
    ["runs an event-sourced operation on the row", `ledger.add(3);`, "TS2339"],
  ])("does not compile when it %s", (_what, body, code) => {
    expect(verdict(body)).toBe(code);
  });

  // The limits: the generator's import refusal, not the compiler, closes the
  // first; the store's `save` reports the second when it runs.
  it.each([
    ["narrows by the class", `if (order instanceof Order) order.ship("DHL");`],
    [
      "forgets to await a queried gate",
      `notes.relabelNote(db, note, "x"); await noteStore.save(note);`,
    ],
  ])("still compiles when it %s", (_what, body) => {
    expect(verdict(body)).toBe("ok");
  });
});

/** Runs `body` over the generated modules, with a seal store that counts. */
async function run(body: string, sealed = false): Promise<unknown> {
  const loaded = new Map<string, Record<string, unknown>>();
  const asked = { count: 0 };
  let ids = 0;
  const load = (file: string, text: string): Record<string, unknown> => {
    const exports: Record<string, unknown> = {};
    loaded.set(file, exports);
    const js = ts.transpileModule(text, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const require = (spec: string): Record<string, unknown> => {
      if (spec === "uuidv7") return { uuidv7: () => String(++ids) };
      const to = new URL(`${spec}.ts`, `http://x/${file}`).pathname.slice(1);
      if (to === "desk/seal.repository.ts")
        return {
          SealRepository: class {
            constructor() {
              const found = async () => {
                asked.count++;
                return sealed ? {} : null;
              };
              // biome-ignore lint/correctness/noConstructorReturn: any find of the store
              return new Proxy(this, { get: () => found });
            }
          },
        };
      return loaded.get(to) ?? load(to, app.get(to)!);
    };
    new Function("exports", "require", "asked", js)(exports, require, asked);
    return exports;
  };
  const { main } = load(
    "desk/x.ts",
    `import { assertSettled } from "../platform/gate";
import { principalScope, reactionScope } from "../platform/store";
import * as ledgers from "./ledger.gates";
import * as notes from "./note.gates";
import * as orders from "./order.gates";
declare const asked: { count: number };
const as = (role: string): any => principalScope({ id: role, role }, null);
const system: any = reactionScope({ id: "", role: "", isSystem: true }, null, "test");
const order = (code = "A"): any => orders.newOrder(system, { code });
const note: any = notes.newNote(as("agent"), { title: "t", size: 1, tags: ["a"] });
const db: any = {};
const told = async (f: () => unknown) => { try { await f(); return "ran"; } catch (e) { return (e as Error).message.split(":")[0]; } };
export async function main() { ${body} }`,
  );
  return (main as () => Promise<unknown>)();
}

describe("the generated functions", () => {
  it("judge a signed-in caller's create, and let a reaction's through", async () => {
    expect(
      await run(`return [
  await told(() => orders.newOrder(as("agent"), { code: "A" })),
  await told(() => orders.newOrder(as("manager"), { code: "A" })),
  await told(() => orders.newOrder(system, { code: "A" })),
];`),
    ).toEqual(["ran", "Forbidden", "ran"]);
  });

  it("judge the row and the arguments as they are at the call", async () => {
    expect(
      await run(`const o = order(), held = order("hold");
return [
  await told(() => orders.shipOrder(as("agent"), o, "DHL")), o.carrier,
  await told(() => orders.shipOrder(as("manager"), o, "UPS")), o.carrier,
  await told(() => orders.shipOrder(as("agent"), held, "DHL")),
  await told(() => orders.discountOrder(as("agent"), o, 10)), o.percent,
  await told(() => orders.discountOrder(as("agent"), o, 11)), o.percent,
  await told(() => orders.mayDiscountOrder(as("agent"), 11)),
  await told(() => orders.archiveOrder(system, o)), o.carrier,
];`),
    ).toEqual([
      "ran",
      "DHL",
      "Forbidden",
      "DHL",
      "Forbidden",
      "ran",
      10,
      "Forbidden",
      10,
      "Forbidden",
      "ran",
      "archived",
    ]);
  });

  it("run the entry's own check after the gates and before the act", async () => {
    expect(
      await run(`const o = order();
const stale = () => { throw new Error("stale"); };
return [
  await told(() => orders.shipOrder(as("manager"), o, "DHL", stale)),
  await told(() => orders.shipOrder(as("agent"), o, "DHL", stale)), o.carrier,
  await told(() => orders.destroyOrder(as("agent"), o, stale)),
  await told(() => orders.destroyOrder(as("manager"), o, stale)),
];`),
    ).toEqual(["Forbidden", "stale", "", "Forbidden", "stale"]);
  });

  it("merge a patch, and judge a masked field only when it is sent", async () => {
    expect(
      await run(`return [
  await told(() => notes.updateNote(as("agent"), note, { size: 5 })), note.title, note.size, note.tags,
  await told(() => notes.updateNote(as("agent"), note, { size: 9, secret: "s" })), note.size,
  await told(() => notes.updateNote(as("agent"), note, { size: 9, secret: null })), note.size,
];`),
    ).toEqual(["ran", "t", 5, ["a"], "Forbidden", 5, "Forbidden", 5]);
  });

  it("ask the database once, for a gate and for a state rule", async () => {
    const body = `return [
  await told(() => notes.relabelNote(db, note, "x")), note.title, asked.count,
  await told(() => notes.publishNote(db, note)), note.size, asked.count,
];`;
    expect(await run(body)).toEqual(["ran", "x", 1, "ran", 100, 2]);
    expect(await run(body, true)).toEqual([
      "Forbidden",
      "t",
      1,
      "operation 'publish' is not allowed in the current state of Note.",
      1,
      2,
    ]);
  });

  it("keep a row from being saved while a queried gate is still open", async () => {
    expect(
      await run(
        `const early = await told(() => { notes.relabelNote(db, note, "x"); assertSettled(note); });
await new Promise((done) => setTimeout(done, 5));
return [early, await told(() => assertSettled(note))];`,
        true,
      ),
    ).toEqual(["relabelNote was not awaited before the row was saved", "ran"]);
  });

  it("run an event-sourced create and its operations", async () => {
    expect(
      await run(`const l: any = ledgers.newLedger({ owner: "o" });
return [
  await told(() => ledgers.addLedger(as("agent"), l, 100)), l.total,
  await told(() => ledgers.addLedger(as("agent"), l, 1)), l.total,
];`),
    ).toEqual(["ran", 100, "Forbidden", 100]);
  });
});

describe("the names", () => {
  // Names the module, the kit or TypeScript's own library binds.
  it("of the kit and of TypeScript are free for a model's aggregate", async () => {
    const taken = [
      "Actor",
      "Caller",
      "Patch",
      "Db",
      "Created",
      "Loaded",
      "New",
      "Removed",
      "ResultOf",
      "Parameters",
      "ReturnType",
      "User",
    ];
    const { tree } = await gated(
      SOURCE.replace(
        /context Desk has handlers \{[\s\S]*?\n {4}\}\n/,
        `context Desk has handlers {
${taken
  .map(
    (n) => `aggregate ${n} {
  code: string
  create(code: string) requires currentUser.role == agent { code := code }
  operation touch(caller: string, db: int): string requires currentUser.role == agent && !exists Seal as z where z.category == this.code { code := caller  return code }
  destroy requires currentUser.role == manager { }
}`,
  )
  .join("\n")}
      aggregate Seal { category: string  create(category: string) { category := category } }
    }
`,
      )
        .replace(/ {2}resource lg.*\n/, "")
        .replace("[st, lg]", "[st]")
        .replace(/ {2}term (Order|Note|Ledger) .*\n/g, "")
        .replace(
          "language Domain {",
          `language Domain {\n${taken.map((n) => `  term ${n} { plural: ${n}Rows }`).join("\n")}`,
        ),
    );
    const modules = [...tree.keys()].filter((p) => p.endsWith(".gates.ts"));
    expect(modules).toHaveLength(taken.length + 1);
    expect(errorsIn(tree, modules)).toEqual([]);
  });

  it("of two operations whose functions would meet stay apart", () => {
    const { ship, mayShip } = Object.fromEntries(orderNames.operation) as Record<
      string,
      { run: string; may: string }
    >;
    expect(ship!.run).toBe("shipOrder");
    expect(mayShip!.run).toBe("mayShipOrder");
    expect(ship!.may).toBe("mayShipOrder_");
  });
});
