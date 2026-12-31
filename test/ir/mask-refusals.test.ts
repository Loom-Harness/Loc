// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md) for refusals
// (`src/ir/plan/mask-refusals.ts`): a caller who sees whether a call is refused
// finds a masked value by trying, so a refusal one decides needs the caller held
// to the mask, or `exposed(…)`.  A refused model emits nothing, so no booted
// tier can carry these.

import { describe, expect, it } from "vitest";
import { diagMessage } from "../../src/diagnostics/messages.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const HR = "currentUser.role == hr";

interface Shape {
  /** Members of `P`, whose `cost` is masked. */
  members?: string;
  /** Members of the part `Line`, whose `floor` is masked. */
  line?: string;
  ctx?: string;
  /** Capabilities of `P`, each followed by a comma. */
  caps?: string;
}

const model = ({ members = "", line = "", ctx = "", caps = "" }: Shape) => `system S {
  roles { hr staff }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context Work has handlers {
    aggregate Boss { name: string }
    aggregate P is ${caps}optimisticallyConcurrent, has crud {
      name: string
      price: int
      cost: int mask unless ${HR}
      boss: Boss id mask unless ${HR}
      derived margin: int = price - cost
      function pays(at: int): bool = at > cost
      contains lines: Line[]
      entity Line { qty: int  floor: int mask unless ${HR}  ${line} }
      ${members}
    }
    error TooLow { asked: int }
    valueObject Cash { amount: int  invariant amount >= 0 }
    criterion Costing(n: int) of P = this.price == n
    ${ctx}
  } }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  deployable d { platform: node contexts: [Work] resources: [state] serves: WorkApi port: 4000 auth: required }
}`;

const refused = (unit: string, via: string) => diagMessage("loom.mask-flow#refused", { unit, via });
const broken = (unit: string, via: string, rule: string) =>
  diagMessage("loom.mask-flow#rule-refuses", { unit, via, rule });

/** The mask errors of a model, and how many `exposed(…)` it accepts. */
async function findings(shape: Shape): Promise<{ refused: string[]; exposed: number }> {
  const { model: ast, errors } = await parseString(model(shape));
  expect(errors).toEqual([]);
  const all = validateLoomModel(toLoomModel(ast));
  expect(all.filter((d) => d.code === "loom.mask-exposed-nothing")).toEqual([]);
  return {
    refused: all.filter((d) => d.code === "loom.mask-flow").map((d) => d.message),
    exposed: all.filter((d) => d.code === "loom.mask-exposed").length,
  };
}

const NOTHING = { refused: [], exposed: 0 };
const handler = (body: string, header = "") => ({
  ctx: `command Q { p: P id  by: int }  commandHandler Q(cmd: Q): int ${header} { let x = P.get(cmd.p)  ${body}  return 1 }`,
});

describe("a body's refusal that a masked value decides", () => {
  it.each<[string, string, (read: string) => string]>([
    ["a precondition", "P.cost", (c) => `operation go(to: int) { precondition to > ${c} }`],
    [
      "a `requires` on the row",
      "P.cost",
      (c) => `operation go() requires ${c} > 5 { name := "x" }`,
    ],
    ["a `when`", "P.cost", (c) => `operation go() when ${c} > 5 { name := "x" }`],
    [
      "a declared error",
      "P.cost",
      (c) =>
        `operation go(to: int): int or TooLow { if to < ${c} { fail TooLow { asked: to } } return 1 }`,
    ],
    [
      "a declared error after a return",
      "P.cost",
      (c) =>
        `operation go(to: int): int or TooLow { if to >= ${c} { return 1 } fail TooLow { asked: to } }`,
    ],
    [
      "a precondition after a return",
      "P.cost",
      (c) =>
        `operation go(to: int): int { if to >= ${c} { return 1 } precondition to > 5 return 1 }`,
    ],
    [
      "the rule of a value object",
      "P.cost",
      (c) => `operation go(to: int) { let c = Cash { amount: to - ${c} } }`,
    ],
  ])("%s", async (_, via, op) => {
    const { refused: found } = await findings({ members: op("cost") });
    expect(found).toContain(refused("P.go", via));
    const accepted = await findings({ members: op("exposed(cost)") });
    expect(accepted.refused).toEqual([]);
    expect(accepted.exposed).toBeGreaterThan(0);
  });

  it.each<[string, string]>([
    ["a derived", "precondition margin > by"],
    ["a function", "precondition pays(by)"],
    ["a sum over a part", "precondition lines.sum(l => l.floor) > by"],
    ["a private operation it calls", "check(by)"],
  ])("through %s", async (_, body) => {
    const { refused: found } = await findings({
      members: `private operation check(at: int) { precondition at > cost }  operation go(by: int) { ${body} }`,
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("Whether 'P.go' is refused");
  });

  it.each<[string, string, string]>([
    ["a precondition", "precondition cmd.by > x.cost", "P.cost"],
    [
      "`.first` of rows it selected",
      "let y = x.lines.where(l => l.floor > cmd.by).first",
      "Line.floor",
    ],
    ["a load by a masked id", "let b = Boss.get(x.boss)", "P.boss"],
    [
      "a precondition behind another principal's gate",
      `with currentUser = cause { precondition ${HR} and cmd.by > x.cost }`,
      "P.cost",
    ],
  ])("in a handler: %s", async (_, body, via) => {
    expect((await findings(handler(body))).refused).toEqual([refused("Q", via)]);
    expect(await findings(handler(body, `requires ${HR}`))).toEqual(NOTHING);
  });

  it.each<[string, string]>([
    [
      "the caller is held to the mask",
      `operation go(to: int) requires ${HR} { precondition to > cost }`,
    ],
    ["the refusal reads a clear field", "operation go(to: int) { precondition to > price }"],
    ["a guard in the rule holds it", `operation go(to: int) { precondition ${HR} and to > cost }`],
    ["the masked branch ends in no refusal", `operation go() { if cost > 5 { cost := 5 } }`],
  ])("is none where %s", async (_, members) => {
    expect(await findings({ members })).toEqual(NOTHING);
  });

  it("is one after a `match` that a masked value sent out of the body", async () => {
    const shape = {
      ctx: "payload Low { n: int }  payload High { n: int }",
      members: `private operation side(to: int): Low or High {
          if to < cost { return Low { n: 1 } }
          return High { n: 2 }
        }
        operation go(to: int): int {
          let r = side(to)
          match r { Low l => { return 1 }  High h => { price := 1 } }
          precondition to > 5
          return 2
        }`,
    };
    expect((await findings(shape)).refused).toContain(refused("P.go", "P.cost"));
  });

  it("is told of once, not by each body that calls the operation", async () => {
    const shape = {
      members: "operation go(to: int) { precondition to > cost }",
      ...handler("x.go(cmd.by)"),
    };
    expect((await findings(shape)).refused).toEqual([refused("P.go", "P.cost")]);
  });
});

describe("a loop a masked value ends", () => {
  const LOOPS = [
    ["a branch in it", "for l in lines { if l.floor > to { return 1 } }"],
    ["the rows it walks", "for l in lines.where(x => x.floor > to) { return 1 }"],
    ["a branch in a branch", "for l in lines { if l.qty > 0 { if l.floor > to { return 1 } } }"],
    ["a loop in it", "for l in lines { for k in lines { if k.floor > to { return 1 } } }"],
  ] as const;

  it.each(LOOPS)("decides a refusal after it: %s", async (_, loop) => {
    const go = (body: string, gate = "") => ({
      members: `private operation side(to: int): int { ${loop} ${body} return 1 }
        operation go(to: int) ${gate} { let x = side(to)  name := name }`,
    });
    expect((await findings(go("precondition to < 0"))).refused).toEqual([
      refused("P.go", "Line.floor"),
    ]);
    expect(await findings(go("precondition to < 0", `requires ${HR}`))).toEqual(NOTHING);
    expect(await findings(go(""))).toEqual(NOTHING);
  });

  it.each(LOOPS)("decides a write after it: %s", async (_, loop) => {
    const go = (target: string) => ({
      members: `private operation side(to: int): int { ${loop} ${target} := to return 1 }
        operation go(to: int) requires ${HR} { let x = side(to)  name := name }`,
    });
    expect((await findings(go("price"))).refused).toEqual([
      expect.stringContaining("into 'P.price'"),
    ]);
    expect(await findings(go("cost"))).toEqual(NOTHING);
  });

  it("decides the rest of its body, a write into the parts and an event", async () => {
    const event = { ctx: "event Told { p: P id }" };
    const go = (body: string) => ({
      ...event,
      members: `private operation side(to: int): int { ${body} return 1 }
        operation go(to: int) requires ${HR} { let x = side(to)  name := name }`,
    });
    const end = "if l.floor > to { return 1 }";
    const told = async (body: string) => (await findings(go(body))).refused;
    expect(await told(`for l in lines { ${end} l.qty := 0 }`)).toHaveLength(1);
    expect(await told(`for l in lines { l.qty := 0 ${end} }`)).toHaveLength(1);
    expect(await told(`for l in lines { ${end} } emit Told { p: id }`)).toHaveLength(1);
    expect(await told("for l in lines { if l.qty > to { return 1 } } price := to")).toEqual([]);
  });

  it("leaves a field written after it as it may have been", async () => {
    const reset = (loop: string) => ({
      members: `invariant above: price >= cost
        operation reset(to: int): int { ${loop} price := to  cost := 1 return 1 }`,
    });
    const own = async (loop: string) =>
      (await findings(reset(loop))).refused.filter((m) => m.includes("'P.reset'"));
    expect(await own("")).toEqual([]);
    expect(await own("for l in lines { if l.qty > 3 { price := 9 return 1 } }")).toEqual([
      broken("P.reset", "P.cost", "price >= cost"),
    ]);
  });
});

describe("a part or a row found by a hidden id", () => {
  const parts = (on: string) => ({
    members: `contains slots: Slot[]  contains picks: Pick[]
      entity Slot { n: int  tags: int[]  cost: int mask unless ${HR} }
      entity Pick { slot: Slot id mask unless ${HR}  secret key: Slot id }
      ${on}`,
  });
  const secretGet = (unit: string, via: string) =>
    diagMessage("loom.mask-flow#secret-get", { unit, via });
  const op = (key: string, body: string, gate = "") =>
    parts(
      `operation go(p: Pick id) ${gate} { let k = picks.get(p)  let l = slots.get(${key})  ${body} }`,
    );

  it.each(["l.n := 9", "l.tags += 1", "name := name"])("is refused before `%s`", async (body) => {
    expect((await findings(op("k.slot", body))).refused).toContain(refused("P.go", "Pick.slot"));
    expect((await findings(op("k.key", body))).refused).toContain(secretGet("P.go", "Pick.key"));
  });

  it("is accepted for a caller held to the mask, but not into a field others read", async () => {
    const held = `requires ${HR}`;
    expect(await findings(op("k.slot", "l.cost := 9", held))).toEqual(NOTHING);
    expect((await findings(op("k.slot", "l.n := 9", held))).refused).toEqual([
      expect.stringContaining("into 'Slot.n'"),
    ]);
    expect((await findings(op("k.key", "l.cost := 9", held))).refused).toContain(
      secretGet("P.go", "Pick.key"),
    );
  });

  it.each(["exposed(k.slot)", "exposed(k.key)"])("is accepted written `%s`", async (key) => {
    const { refused: found, exposed } = await findings(op(key, "l.n := 9"));
    expect(found).toEqual([]);
    expect(exposed).toBe(1);
  });

  it("is refused through a private operation, once", async () => {
    const shape = parts(`private operation put(s: Slot id) { let l = slots.get(s)  l.n := l.n }
      operation go(p: Pick id) { let k = picks.get(p)  put(k.slot) }`);
    const { refused: told } = await findings(shape);
    expect(told.filter((m) => m.startsWith("Whether"))).toEqual([refused("P.go", "Pick.slot")]);
  });

  it("is refused in a handler that gets a row by a `secret`", async () => {
    const shape = (key: string) => ({
      members: "secret owner: Boss id",
      ...handler(`let b = Boss.get(${key})`),
    });
    expect((await findings(shape("x.owner"))).refused).toEqual([secretGet("Q", "P.owner")]);
    expect(await findings(shape("exposed(x.owner)"))).toEqual({ refused: [], exposed: 1 });
  });
});

describe("a rule of the entity that a masked value decides", () => {
  const rule = "invariant above: price >= cost";

  it("is refused for each operation that writes what it compares", async () => {
    const members = `${rule}
      operation reprice(to: int) { price := to }
      operation rename(to: string) { name := to }
      operation settle(to: int) requires ${HR} { price := to }`;
    expect((await findings({ members })).refused).toEqual(
      ["P.reprice", "P.update"].map((unit) => broken(unit, "P.cost", "price >= cost")),
    );
  });

  it("is accepted where it says `exposed(…)`", async () => {
    const members =
      "invariant above: price >= exposed(cost)  operation reprice(to: int) { price := to }";
    expect(await findings({ members })).toEqual({ refused: [], exposed: 1 });
  });

  it.each<[string, string]>([
    ["reads only the masked field, whose writes are gated", "invariant cost > 0"],
    ["compares it behind the mask", `invariant price >= cost when ${HR}`],
  ])("is none where it %s", async (_, members) => {
    expect(await findings({ members })).toEqual(NOTHING);
  });

  it("is refused in a guard, through a function and over a part", async () => {
    const guard = "invariant price > 5 when cost > 5";
    const fn = "function dear(): bool = price > cost  invariant dear()";
    expect((await findings({ members: guard })).refused).toHaveLength(1);
    expect((await findings({ members: fn })).refused).toHaveLength(1);
    const part = {
      line: "invariant qty >= floor",
      members: "operation add(n: int) { lines += Line { qty: n, floor: cost } }",
    };
    expect((await findings(part)).refused).toContain(broken("P.add", "P.cost", "qty >= floor"));
  });

  it("is refused for a write a private operation does", async () => {
    const members = `${rule}  private operation put(to: int) { price := to }  operation go(to: int) { put(to) }`;
    expect((await findings({ members })).refused).toContain(
      broken("P.go", "P.cost", "price >= cost"),
    );
  });

  it("is refused where a handler calls the operation as another principal", async () => {
    const members = `invariant above: price >= cost when ${HR}
      operation reprice(to: int) requires ${HR} { price := to }`;
    const calls = { members, ...handler("with currentUser = cause { x.reprice(cmd.by) }") };
    const unit = "Q";
    expect((await findings(calls)).refused).toContain(broken(unit, "P.cost", "price >= cost"));
    const held = {
      members,
      ...handler("with currentUser = cause { x.reprice(cmd.by) }", `requires ${HR}`),
    };
    expect(await findings(held)).toEqual(NOTHING);
  });

  it("does not count a field the operation overwrites with a clear value", async () => {
    const op = (gate: string) =>
      `${rule}  operation reset(to: int) ${gate} { price := to  cost := 1 }`;
    const own = (all: string[]) => all.filter((m) => m.includes("'P.reset'"));
    expect(own((await findings({ members: op("") })).refused)).toEqual([]);
  });

  it("counts one again where it calls a private operation, which may write it", async () => {
    const members = `${rule}  private operation put() { cost := cost + 1 }
      operation reset(to: int) { price := to  cost := 1  put() }`;
    expect((await findings({ members })).refused).toContain(
      broken("P.reset", "P.cost", "price >= cost"),
    );
  });

  it.each<[string, string, string]>([
    ["the clock", "due: datetime? mask unless HR", "now() < due when due != null"],
    ["the caller", "due: datetime? mask unless HR", "due != null when currentUser.role == staff"],
  ])("is refused for every operation where it reads %s", async (_, field, invariant) => {
    const members = `${field.replace("HR", HR)}  invariant ${invariant}
      operation rename(to: string) { name := to }`;
    const { refused: found } = await findings({ members });
    expect(found.some((m) => m.startsWith("'P.rename' can break") && m.includes("'P.due'"))).toBe(
      true,
    );
  });

  it("is refused for every operation where it reads a stamped field", async () => {
    const shape = {
      caps: "timestamped, ",
      members: `due: datetime? mask unless ${HR}  invariant updatedAt < due when due != null
        operation rename(to: string) { name := to }`,
    };
    const { refused: found } = await findings(shape);
    expect(found.some((m) => m.startsWith("'P.rename' can break"))).toBe(true);
  });

  it("is refused for a row an observer appends", async () => {
    const shape = {
      ctx: `aggregate Trail is appendOnly { top: int  low: int mask unless ${HR}  invariant top >= low }`,
      members: `observe onUpdate { Trail.create(top: this.price, low: this.cost) }
        operation reprice(to: int) { price := to }
        operation settle(to: int) requires ${HR} { price := to }`,
    };
    const { refused: found } = await findings(shape);
    expect(found).toContain(broken("P.reprice", "P.cost", "top >= low"));
    expect(found.join()).not.toContain("'P.settle'");
  });
});

describe("a command a body sends", () => {
  const members = `operation raise(v: int) requires ${HR} { precondition v > cost  price := v }`;
  const shape = (body: string, header = "") => ({
    members,
    ctx: `command In { p: P id  v: int }
      commandHandler Inn(cmd: In) { let x = P.get(cmd.p)  x.raise(cmd.v) }
      command Go { p: P id  to: int }
      workflow Going transactional: default { create(cmd: Go) ${header} { ${body} } }`,
  });

  it("is refused where it runs as another principal", async () => {
    const send = "with currentUser = cause { send In { p: cmd.p, v: cmd.to } }";
    expect((await findings(shape(send))).refused).toEqual([refused("Going", "P.cost")]);
    expect(await findings(shape(send, `requires ${HR}`))).toEqual(NOTHING);
  });

  it("is its handler's to answer for where it runs as the caller", async () => {
    expect(await findings(shape("send In { p: cmd.p, v: cmd.to }"))).toEqual(NOTHING);
  });

  it("is refused where a masked value chose to send it", async () => {
    const body = "let x = P.get(cmd.p)  if x.cost > cmd.to { send No { n: 1 } }";
    const always = shape(body);
    always.ctx +=
      "  command No { n: int }  commandHandler Never(cmd: No) { precondition cmd.n > 1 }";
    // The record is told of apart: it carries the choice to its handler.
    expect((await findings(always)).refused).toContain(refused("Going", "P.cost"));
  });
});

describe("a body only a listener's command calls", () => {
  const HELD = "currentUser.role == hr";
  const WITH_SYSTEM = `${HELD} or currentUser.isSystem`;
  const messages = async (mask: string, pay: string): Promise<string[]> => {
    const { model: ast, errors } = await parseString(`system P {
      roles { hr }
      user { id: string role: string }
      auth { provider: keycloak enforcement: opt }
      subdomain Core { context Pay has handlers {
        event Paid { e: Emp id }
        aggregate Emp is optimisticallyConcurrent {
          code: string
          salary: int mask unless ${mask}
          unique (code, salary)
          create(code: string, salary: int) requires ${mask} { code := code  salary := salary }
          ${pay} { precondition salary > 0  salary := 3 }
        }
        workflow payroll { on(p: Paid) { send PayEmp { id: p.e } } }
      } }
      api A has routes(of: Core)
      storage pg { type: postgres }
      resource st { for: Pay, kind: state, use: pg }
      deployable d { platform: node contexts: [Pay] resources: [st] serves: A port: 4000 auth: required }
    }`);
    expect(errors).toEqual([]);
    return validateLoomModel(toLoomModel(ast))
      .filter((d) => d.code !== "loom.listener-letters-unlisted")
      .map((d) => d.message);
  };
  const [unit, via] = ["Emp.pay", "Emp.salary"];
  const said = (system: boolean) => [
    diagMessage("loom.field-mask-unique-oracle#written", {
      name: "Emp",
      field: "salary",
      writer: unit,
      system,
    }),
    diagMessage("loom.mask-flow#refused", { unit, via, system }),
  ];

  it("is told that its gate on the system is not the mask, and what is", async () => {
    const found = await messages(HELD, "operation pay() requires currentUser.isSystem");
    expect(found.sort()).toEqual(said(true).sort());
    expect(found[0]).toContain("`mask unless … or currentUser.isSystem`");
    // Without such a gate there is nothing to say of it.
    expect((await messages(HELD, "internal operation pay()")).sort()).toEqual(said(false).sort());
  });

  it.each([
    `operation pay() requires currentUser.isSystem and (${WITH_SYSTEM})`,
    `internal operation pay() requires ${WITH_SYSTEM}`,
  ])("may do what the message says: `%s`", async (pay) => {
    expect(await messages(WITH_SYSTEM, pay)).toEqual([]);
  });
});
