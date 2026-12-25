// The generated gated functions (D-GATED-WRITES): what a handler can write against
// them, and what they do when they run.

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { gateNames } from "../../../src/generator/typescript/gates-builder.js";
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
      aggregate Seal { category: string  create(category: string) requires category != "bad" { category := category } }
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
      aggregate Meter persistedAs: eventLog {
        ticks: int
        operation tick(n: int) { emit Ticked { meter: id, n: n } }
        apply(e: Ticked) { ticks := ticks + e.n }
      }
      event Ticked { meter: Meter id, n: int }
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
  term Meter { plural: Meters }
}`;

/** The generated app of `source`, and its context `Desk`. */
async function gated(source: string) {
  const [files, loom] = await Promise.all([generateSystemFiles(source), buildLoomModel(source)]);
  const tree = new Map(
    [...files].flatMap(([p, t]) => (p.startsWith("d/") ? [[p.slice(2), t]] : [])),
  );
  return { tree, ctx: enrichedContexts(loom).find((c) => c.name === "Desk")! };
}

let app: Map<string, string>;
let orderNames: ReturnType<typeof gateNames>;
beforeAll(async () => {
  const { tree, ctx } = await gated(SOURCE);
  app = tree;
  orderNames = gateNames(ctx.aggregates.find((a) => a.name === "Order")!, ctx);
});

const PRELUDE = `
import type { Actor } from "../platform/row";
import type { User } from "../platform/auth/user-types";
import type { Caller, TenantScope } from "../platform/store";
import type { HandedWork } from "../platform/work";
import * as ledgers from "./ledger.gates";
import { Note } from "./note";
import * as notes from "./note.gates";
import { Order } from "./order";
import * as orders from "./order.gates";
interface Store<L, N, R> { save(row: L): Promise<void>; insert(row: N): Promise<void>; remove(row: R): Promise<void> }
declare const work: HandedWork<Actor<User>>;
declare const nobodys: HandedWork<Extract<Caller<User>, { kind: "anonymous" }>>;
declare const tenants: HandedWork<TenantScope>;
declare const order: orders.LoadedOrder;
declare const note: notes.LoadedNote;
declare const ledger: ledgers.LoadedLedger;
declare const orderStore: Store<orders.ChangedOrder, orders.NewOrder, orders.RemovedOrder>;
declare const noteStore: Store<notes.ChangedNote, notes.NewNote, notes.RemovedNote>;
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
  expect(modules).toHaveLength(5);
  expect(errorsIn(app, modules)).toEqual([]);
});

it("an event-sourced aggregate without a create has no factory, and no gate for one", () => {
  expect(app.get("desk/meter.gates.ts")).toContain("tickMeter");
  expect(app.get("desk/meter.gates.ts")).not.toContain("newMeter");
});

describe("a hand-written handler", () => {
  it("hands a loaded row, a new one and a domain object to what only reads", () => {
    const read = "const read = (rows: readonly orders.ReadOnlyOrder[]) => rows.length;";
    expect(
      verdict(`${read}
  read([order, await orders.newOrder(work, { code: "A" }), {} as Order]);`),
    ).toBe("ok");
    expect(
      verdict(`${read}\n  const row = {} as orders.ReadOnlyOrder;\n  await orderStore.save(row);`),
    ).toBe("TS2345");
  });
  it("compiles when it goes through the functions", () => {
    expect(
      verdict(`
  const fresh = await orders.newOrder(work, { code: "A" });
  await orderStore.insert(await orders.shipOrder(work, fresh, "DHL"));
  const shipped = await orders.shipOrder(work, order, "DHL", () => {});
  const { row, result } = await orders.reopenOrder(work, shipped);
  const code: string = result;
  await orderStore.save(row);
  await orderStore.remove(await orders.destroyOrder(work, row));
  await orderStore.remove(await orders.destroyOrder(work, order));
  await noteStore.save(await notes.updateNote(work, note, { size: 3, secret: null }));
  await noteStore.save(await notes.publishNote(work, await notes.relabelNote(work, note, code)));
  await ledgers.addLedger(work, ledger, 3);
  await ledgers.newLedger(work, { owner: "o" });
  await orders.reopenOrder(nobodys, order); // reads no user
  if (orders.isOrder(note as unknown)) return;`),
    ).toBe("ok");
  });

  it.each([
    [
      "forgets to await an act",
      `orders.shipOrder(work, order, "x"); await orderStore.save(order);`,
      "TS2345",
    ],
    [
      "saves an act it did not await",
      `await orderStore.save(orders.shipOrder(work, order, "x"));`,
      "TS2345",
    ],
    ["saves a row nothing changed", `await orderStore.save(order);`, "TS2345"],
    [
      "saves a new row an act ran on",
      `await orderStore.save(await orders.shipOrder(work, await orders.newOrder(work, { code: "A" }), "x"));`,
      "TS2345",
    ],
    ["runs an operation on the row", `order.ship("DHL");`, "TS2339"],
    ["runs an ungated operation on the row", `order.reopen();`, "TS2339"],
    ["leaves the work out", `await orders.shipOrder(order, "DHL");`, "TS2554"],
    ["acts for nobody", `await orders.shipOrder(nobodys, order, "DHL");`, "TS2345"],
    ["acts for a tenant", `await orders.shipOrder(tenants, order, "DHL");`, "TS2345"],
    [
      "makes a work for another role",
      `await orders.newOrder({ caller: { ...work.caller, user: { id: "x", role: "agent" } } }, { code: "A" });`,
      "TS2322",
    ],
    ["saves an unchecked new row", `await orderStore.save(Order.create({ code: "A" }));`, "TS2345"],
    [
      "inserts an unchecked new row",
      `await orderStore.insert(Order.create({ code: "A" }));`,
      "TS2345",
    ],
    [
      "acts on an unchecked new row",
      `await orders.reopenOrder(work, Order.create({ code: "A" }));`,
      "TS2345",
    ],
    ["removes an unchecked row", `await orderStore.remove(order);`, "TS2345"],
    [
      "removes a row it never stored",
      `await orders.destroyOrder(work, await orders.newOrder(work, { code: "A" }));`,
      "TS2345",
    ],
    [
      "saves a row it let go",
      `await orderStore.save(await orders.destroyOrder(work, order));`,
      "TS2345",
    ],
    ["changes a list in place", `note.tags.push("x");`, "TS2339"],
    [
      "sends a field the update lacks",
      `await notes.updateNote(work, note, { sise: 3 });`,
      "TS2353",
    ],
    ["runs an event-sourced operation on the row", `ledger.add(3);`, "TS2339"],
  ])("does not compile when it %s", (_what, body, code) => {
    expect(verdict(body)).toBe(code);
  });

  // The limits: the generator's import refusal, not the compiler, closes the
  // first; the store's `save` reports the second when it runs.
  it.each([
    ["narrows by the class", `if (order instanceof Order) order.ship("DHL");`],
    [
      "forgets to await a second act",
      `const once = await orders.shipOrder(work, order, "x"); orders.archiveOrder(work, once); await orderStore.save(once);`,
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
      // The acts log and count; the packages behind that are absent here.
      if (spec.endsWith("/platform/obs/als")) return { requestLog: () => ({ info: () => {} }) };
      if (spec.endsWith("/platform/obs/metrics")) return { recordDomainOperation: () => {} };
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
import { anonymousScope, principalScope, reactionScope, systemScope } from "../platform/store";
import { withWork } from "../platform/work";
import * as ledgers from "./ledger.gates";
import * as notes from "./note.gates";
import * as orders from "./order.gates";
import * as seals from "./seal.gates";
declare const asked: { count: number };
// A work that stays open: its entry never settles.
const open = (caller: any): any => {
  let work;
  void withWork({} as any, caller, {} as any, (opened) => { work = opened; return new Promise(() => {}); });
  return work;
};
const as = (role: string): any => open(principalScope({ id: role, role }, null));
const system: any = open(reactionScope({ id: "", role: "", isSystem: true }, null, "test"));
const nobodys: any = open(anonymousScope());
const seed: any = open(systemScope("first-boot seed"));
const order = (code = "A"): Promise<any> => orders.newOrder(as("agent"), { code });
const told = async (f: () => unknown) => { try { await f(); return "ran"; } catch (e) { return (e as Error).message.split(":")[0]; } };
export async function main() {
  const note: any = await notes.newNote(as("agent"), { title: "t", size: 1, tags: ["a"] });
  ${body}
}`,
  );
  return (main as () => Promise<unknown>)();
}

describe("the generated functions", () => {
  it("judge every caller's create, a reaction's included", async () => {
    expect(
      await run(`return [
  await told(() => orders.newOrder(as("agent"), { code: "A" })),
  await told(() => orders.newOrder(as("manager"), { code: "A" })),
  await told(() => orders.newOrder(system, { code: "A" })),
];`),
    ).toEqual(["ran", "Forbidden", "Forbidden"]);
  });

  // The app's own writes, a first-boot seed: every kind of act has its gate, and none runs.
  it("judge nothing for the system itself, whose act a state rule still refuses", async () => {
    const body = `const o = await orders.newOrder(seed, { code: "A" });
const kept = await orders.newOrder(seed, { code: "keep" });
return [
  await told(() => seals.newSeal(seed, { category: "bad" })),
  await told(() => orders.mayDiscountOrder(seed, 11)),
  await told(() => orders.discountOrder(seed, o, 11)), o.percent,
  await told(() => orders.destroyOrder(seed, kept)),
  await told(() => notes.publishNote(seed, note)),
];`;
    expect(await run(body)).toEqual(["ran", "ran", "ran", 11, "ran", "ran"]);
    expect((await run(body, true)) as unknown[]).toContain(
      "operation 'publish' is not allowed in the current state of Note.",
    );
  });

  it("judge a create by a caller who is nobody", async () => {
    expect(
      await run(`return [
  await told(() => seals.newSeal(nobodys, { category: "bad" })),
  await told(() => seals.newSeal(nobodys, { category: "good" })),
];`),
    ).toEqual(["Forbidden", "ran"]);
  });

  it("keep a changed row from being saved while a second act was not awaited", async () => {
    expect(
      await run(`const once = await orders.shipOrder(as("agent"), await order(), "DHL");
return [await told(() => { orders.archiveOrder(system, once); assertSettled(once); })];`),
    ).toEqual(["archiveOrder was not awaited before the row was saved"]);
  });

  it("judge the row and the arguments as they are at the call", async () => {
    expect(
      await run(`const o = await order(), held = await order("hold");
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
      await run(`const o = await order();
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
  await told(() => notes.relabelNote(as("agent"), note, "x")), note.title, asked.count,
  await told(() => notes.publishNote(as("agent"), note)), note.size, asked.count,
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
        `const early = await told(() => { notes.relabelNote(as("agent"), note, "x"); assertSettled(note); });
await new Promise((done) => setTimeout(done, 5));
return [early, await told(() => assertSettled(note))];`,
        true,
      ),
    ).toEqual(["relabelNote was not awaited before the row was saved", "ran"]);
  });

  it("run an event-sourced create and its operations", async () => {
    expect(
      await run(`const l: any = await ledgers.newLedger(system, { owner: "o" });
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
      "Acted",
      "Actor",
      "HandedWork",
      "Changed",
      "Caller",
      "Patch",
      "Db",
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
  operation touch(work: string, db: int): string requires currentUser.role == agent && !exists Seal as z where z.category == this.code { code := work  return code }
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
        .replace(/ {2}term (Order|Note|Ledger|Meter) .*\n/g, "")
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
