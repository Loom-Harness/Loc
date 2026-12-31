// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md).
// What a body may leave of a `mask unless` field where somebody else reads it
// (`src/ir/plan/mask-stores.ts`): a stored field, an event, something outside
// the model.  A refused model emits nothing, so no booted tier can carry the
// refusals; `snapshot-changes` boots one accepted with `exposed(…)`.

import { describe, expect, it } from "vitest";
import { maskedStateLoggedInClear } from "../../src/ir/plan/mask-stores.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const HR = "currentUser.role == hr";
const MASK = `mask unless ${HR}`;

const model = (context: string, members = "", system = "", beside = "") => `system S {
  roles { hr staff }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context Work has handlers {
    aggregate Emp has crud {
      name: string
      tier: string
      rate: int
      pay: int ${MASK}
      badge: string ${MASK}
      function high(): bool = pay > 100
      ${members}
    }
    aggregate Note has crud {
      amount: int
      kept: int ${MASK}
      operation amend(v: int) { amount := v }
      operation keep(v: int) { kept := v }
    }
    command Price { amount: int }
    commandHandler Take(cmd: Price) { let n = Note.create(amount: cmd.amount, kept: 0) }
    port Gate { effect notify(v: int): bool }
    criterion ByName(n: string) of Emp = this.name == n
    ${context}
  } }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  storage smtp { type: smtp, config: { from: "a@b.test" } }
  resource state { for: Work, kind: state, use: pg }
  resource mail { for: Work, kind: mailer, use: smtp }
  adapter TestGate for Work.Gate
  deployable d { platform: node contexts: [Work] resources: [state, mail] adapters: [TestGate] serves: WorkApi port: 4000 auth: required }
  ${system}
}
${beside}`;

async function diagnostics(context: string, members?: string) {
  const { model: ast, errors } = await parseString(model(context, members));
  expect(errors).toEqual([]);
  return validateLoomModel(toLoomModel(ast)).filter((d) => d.code?.startsWith("loom.mask-"));
}

/** The target of every refusal: the quoted name after the masked field's. */
async function leaks(context: string, members?: string): Promise<string[]> {
  return (await diagnostics(context, members))
    .filter((d) => d.code === "loom.mask-flow")
    .map((d) => [...d.message.matchAll(/'([^']+)'/g)][2]?.[1] ?? d.message);
}

const flow = (body: string, trigger = "emp: Emp id, note: Note id") =>
  `workflow W transactional: default { create(${trigger}) { ${body} } }`;
const LOAD = "let e = Emp.get(emp)  let n = Note.get(note)";

describe("the audit trail", () => {
  const audited = (observer: string) => `aggregate Pay is changeAudited has crud {
      salary: int ${MASK}
      ${observer}
    }`;

  it("takes a recorded row of a masked aggregate: `read AuditEntry` is the grant to it", async () => {
    expect(await leaks(audited(""))).toEqual([]);
  });

  const entry = (args: string) => `observe onUpdate {
        AuditEntry.create(kind: disclosure, targetType: typeName(this), targetId: this.id,
          commandId: command.id, at: now(), ${args})
      }`;

  it.each([
    ["a masked value", 'action: "x", after: salary', "AuditEntry.after"],
    ["a snapshot in another column", 'action: "x", fields: snapshot(this)', "AuditEntry.fields"],
    ["a template around a masked value", "action: `paid ${salary}`", "AuditEntry.action"],
  ])("does not take %s", async (_what, args, target) => {
    expect(await leaks(audited(entry(args)))).toEqual([target]);
  });
});

describe("a masked value left where its mask does not follow is refused", () => {
  it.each([
    ["an assignment", "Emp.rate", "", "operation go() { rate := pay }"],
    ["a comparison", "Emp.tier", "", `operation go() { tier := pay > 9 ? "a" : "b" }`],
    [
      "a write inside a branch on it",
      "Emp.tier",
      "",
      `operation go() { if pay > 9 { tier := "a" } }`,
    ],
    ["a write through a function", "Emp.tier", "", `operation go() { tier := high() ? "a" : "b" }`],
    [
      "a private operation's argument",
      "Emp.rate",
      "",
      "private operation set(v: int) { rate := v }  operation go() { set(pay) }",
    ],
    [
      "a field masked for other callers",
      "Emp.sick",
      "",
      "sick: int mask unless currentUser.role == staff  operation go() { sick := pay }",
    ],
    [
      "a new part",
      "Slip.net",
      "",
      "contains slips: Slip[]  entity Slip { net: int }  operation go() { slips += Slip { net: pay } }",
    ],
    [
      "a stamp",
      "Emp.last",
      "",
      "stamped last: int  stamp onCreate { last := 0 }  stamp onUpdate { last := pay }",
    ],
    ["a create", "Note.amount", flow(`${LOAD} let m = Note.create(amount: e.pay, kept: 0)`), ""],
    ["another aggregate's operation", "Note.amount", flow(`${LOAD} n.amend(e.pay)`), ""],
    [
      "a domain service",
      "Note.amount",
      `domainService S { operation run(n: Note, v: int) { n.amend(v) } } ${flow(`${LOAD} S.run(n, e.pay)`)}`,
      "",
    ],
    [
      "a loop over rows",
      "Note.amount",
      flow(
        "for e in Emp.all(ByName(b)) { let m = Note.create(amount: e.pay, kept: 0) }",
        "b: string",
      ),
      "",
    ],
    [
      "an event field",
      "Paid.v",
      "event Paid { emp: Emp id  v: int }",
      "operation go() { emit Paid { emp: id, v: pay } }",
    ],
    [
      "workflow state",
      "W.seen",
      "event Go { emp: Emp id } workflow W { emp: Emp id  seen: int  create(g: Go) by g.emp { let e = Emp.get(g.emp) seen := e.pay } }",
      "operation go() { emit Go { emp: id } }",
    ],
    ["a command", "Price.amount", flow(`${LOAD} send Work.Price { amount: e.pay }`), ""],
    ["a mailer", "mail.send", flow(`${LOAD} mail.send(e.badge, "hi", "x")`), ""],
    ["a port", "Gate.notify", flow(`${LOAD} let ok = Gate.notify(e.pay)`), ""],
    ["the log text", "Emp.inspect", "", "derived inspect: string = `Emp {pay}`"],
  ])("%s", async (_what, target, context, members) => {
    expect(await leaks(context, members)).toContain(target);
  });

  it("the caller's own gate does not help: it says nothing of the next reader", async () => {
    expect(await leaks("", `operation go() requires ${HR} { rate := pay }`)).toEqual(["Emp.rate"]);
    expect(await leaks("", `operation go() { if ${HR} { rate := pay } }`)).toEqual(["Emp.rate"]);
  });

  it("a masked event field keeps its mask for whoever reads the event", async () => {
    const event = `event Paid { emp: Emp id  v: int ${MASK} }`;
    const emit = "operation go() { emit Paid { emp: id, v: pay } }";
    const fold = (mask: string) =>
      `${event} projection P key: emp { emp: Emp id  last: int ${mask}  on(p: Paid) { last := p.v } }`;
    expect(await leaks(event, emit)).toEqual([]);
    expect(
      await leaks(
        `${event} workflow R { on(p: Paid) { let m = Note.create(amount: p.v, kept: 0) } }`,
        emit,
      ),
    ).toEqual(["Note.amount"]);
    expect(await leaks(fold(""), emit)).toEqual(["P.last"]);
    expect(await leaks(fold(MASK), emit)).toEqual([]);
  });

  it("is reported once, where it is written", async () => {
    const hits = await diagnostics("", "operation go() { rate := pay }");
    expect(hits.map((d) => d.source)).toEqual(["Work/Emp.go"]);
  });
});

describe("a value whose mask follows it is admitted", () => {
  it.each([
    ["a field with the same mask", flow(`${LOAD} n.keep(e.pay)`), ""],
    [
      "a field with that mask and more",
      "",
      `sick: int ${MASK} and currentUser.role == staff  operation go() { sick := pay }`,
    ],
    ["an unmasked value", flow(`${LOAD} n.amend(e.rate)`), ""],
    ["the caller's own input", "", "operation go(v: int) { rate := v }"],
  ])("%s", async (_what, context, members) => {
    expect(await leaks(context, members)).toEqual([]);
  });
});

describe("`exposed(…)`", () => {
  const codes = async (context: string, members?: string) =>
    (await diagnostics(context, members)).map((d) => d.code);

  it.each([
    ["a stored field", "", "operation go() { rate := exposed(pay) }"],
    [
      "an event",
      "event Paid { emp: Emp id  v: int }",
      "operation go() { emit Paid { emp: id, v: exposed(pay) } }",
    ],
    ["a mailer", flow(`${LOAD} mail.send(exposed(e.badge), "hi", "x")`), ""],
    ["a port", flow(`${LOAD} let ok = Gate.notify(exposed(e.pay))`), ""],
    ["a command", flow(`${LOAD} send Work.Price { amount: exposed(e.pay) }`), ""],
    ["a `derived`", "", "derived band: bool = exposed(pay) > 100"],
  ])("accepts %s, and warns", async (_what, context, members) => {
    expect(await codes(context, members)).toEqual(["loom.mask-exposed"]);
  });

  it("accepts only the exit it is written at", async () => {
    expect(await leaks("", "operation go() { rate := exposed(pay)  tier := badge }")).toEqual([
      "Emp.tier",
    ]);
  });

  it("is refused where it accepts nothing", async () => {
    expect(await codes("", "operation go() { rate := exposed(rate) }")).toEqual([
      "loom.mask-exposed-nothing",
    ]);
  });
});

describe("an exit in another deployable, or on a broker", () => {
  const two = (value: string) => `system S {
  roles { hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Orders { context Orders has handlers { aggregate Order has crud { code: string } } }
  subdomain Shipping { context Shipping has handlers {
    aggregate Shipment has crud { note: string  secret: string ${MASK} }
    workflow Place { create(s: Shipment id) { let x = Shipment.get(s)  let o = orders.createOrder({ code: ${value} }) } }
  } }
  api OrdersApi has routes(of: Orders)
  api ShippingApi has routes(of: Shipping)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  resource shippingState { for: Shipping, kind: state, use: pg }
  resource orders { for: Shipping, kind: api, use: OrdersApi }
  deployable ordersSvc { platform: node contexts: [Orders] resources: [ordersState] serves: OrdersApi port: 4000 }
  deployable shippingSvc { platform: node contexts: [Shipping] resources: [shippingState, orders] serves: ShippingApi port: 4001 auth: required }
}`;
  const broker = (operation: string) => `system S {
  roles { hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    aggregate P has crud { name: string  ${operation} }
    event Pinged { p: P id  pin: string ${MASK} }
    channel Out { carries: Pinged  delivery: queue  retention: work }
  } }
  api A has routes(of: M)
  storage pg { type: postgres }
  storage bus { type: kafka }
  resource st { for: C, kind: state, use: pg }
  channelSource outBus { for: Out, use: bus }
  deployable api { platform: node contexts: [C] resources: [st] serves: A channels: [outBus] port: 8080 auth: required }
}`;
  const messages = async (src: string, code: string): Promise<string[]> => {
    const { model: ast, errors } = await parseString(src);
    expect(errors).toEqual([]);
    return validateLoomModel(toLoomModel(ast))
      .filter((d) => d.code === code)
      .map((d) => d.message);
  };

  it("a call to another deployable's api is refused unless `exposed(…)`", async () => {
    const [hit, ...more] = await messages(two("x.secret"), "loom.mask-flow");
    expect(hit).toContain("'Shipment.secret'");
    expect(more).toEqual([]);
    expect(await messages(two("exposed(x.secret)"), "loom.mask-flow")).toEqual([]);
    expect(await messages(two("x.note"), "loom.mask-flow")).toEqual([]);
  });

  it("a brokered event is accepted only when every `emit` accepts it", async () => {
    const code = "loom.field-mask-event-broker";
    const ping = (name: string, value: string) =>
      `operation ${name}(v: string) { emit Pinged { p: id, pin: ${value} } }`;
    expect(await messages(broker(ping("a", "exposed(v)")), code)).toEqual([]);
    expect(await messages(broker(ping("a", "exposed(v)") + ping("b", "v")), code)).toHaveLength(1);
  });

  it("an event no `emit` raises stays refused, and the message says how to raise it", async () => {
    const [hit] = await messages(broker(""), "loom.field-mask-event-broker");
    expect(hit).toContain("No `emit` raises the event");
  });
});

describe("a migration that copies a masked value", () => {
  const BOARD = `event Paid { emp: Emp id  amount: int ${MASK} }
    projection Overview key: emp { emp: Emp id  total: int  held: int ${MASK}
      on(p: Paid) { held := p.amount } }`;
  const run = async (step: string) => {
    const { model: ast, errors } = await parseString(
      model(BOARD, "note: int", "", `migration "add" { ${step} }`),
    );
    expect(errors).toEqual([]);
    return validateLoomModel(toLoomModel(ast))
      .filter((d) => d.code?.startsWith("loom.mask-") || d.code?.startsWith("loom.projection-fill"))
      .map((d) => [d.code, d.source, [...d.message.matchAll(/'([^']+)'/g)][2]?.[1]]);
  };
  const fill = (total: string, held: string, where = "") =>
    `Overview := from Emp as e ${where} select emp = e.id, total = ${total}, held = ${held}`;

  it.each([
    ["a backfill into a clear field", "Emp.note := pay", "Emp.note"],
    ["a backfill that compares it", "Emp.note := pay > 100 ? 1 : 0", "Emp.note"],
    ["a projection fill into a clear column", fill("e.pay", "e.pay"), "Overview.total"],
  ])("%s is refused", async (_, step, target) => {
    expect(await run(step)).toEqual([["loom.mask-flow", "migration/add", target]]);
  });

  it("a fill that picks its rows by the masked field tells it in every clear column", async () => {
    expect((await run(fill("e.rate", "e.pay", "where e.pay > 100"))).map((d) => d[2])).toEqual([
      "Overview.emp",
      "Overview.total",
    ]);
  });

  it("is accepted into a column with the mask, and where it is written `exposed(…)`", async () => {
    expect(await run(fill("e.rate", "e.pay"))).toEqual([]);
    expect(await run("Emp.note := rate")).toEqual([]);
    expect((await run("Emp.note := exposed(pay)")).map((d) => d[0])).toEqual(["loom.mask-exposed"]);
    expect((await run(fill("exposed(e.pay)", "e.pay"))).map((d) => d[0])).toEqual([
      "loom.mask-exposed",
    ]);
    expect((await run("Emp.note := exposed(rate)")).map((d) => d[0])).toEqual([
      "loom.mask-exposed-nothing",
    ]);
  });
});

describe("masked state from event fields", () => {
  const fold = (
    body: string,
    apply = "",
  ) => `event Moved { who: Acct id, pay: int, title: string, pays: int[], tallies: Tally[] }
    event Noted { who: Acct id }
    valueObject Tally { amount: int  plain: int }
    aggregate Acct persistedAs: eventLog {
      contains main: Part?
      contains parts: Part[]
      entity Part { cost: int ${MASK}  free: int }
      entity Draft { n: int }
      pay: int ${MASK}
      secret code: int
      money: Tally
      other: int
      note: string
      function twice(v: int): int = v * 2
      function part(v: int): Part = Part { cost: v, free: 0 }
      create open() { emit Noted { who: id } }
      apply(e: Noted) { ${apply} }
      apply(e: Moved) { ${body} }
    }`;

  /** `<field> <- <event field>` for each fold the validator refuses. */
  const filled = async (body: string, apply?: string) =>
    (await diagnostics(fold(body, apply)))
      .flatMap((d) => {
        const m = d.message.match(/^'Acct\.(\S+)' is .*?filled from '(\S+)',/);
        return m ? [`${m[1]} <- ${m[2]}`] : [];
      })
      .sort();

  const PAY = ["pay <- Moved.pay"];
  const COST = ["Part.cost <- Moved.pay"];
  it.each([
    ["directly", "pay := e.pay", PAY],
    ["through a let", "let v = e.pay  pay := v", PAY],
    ["through another field", "other := e.pay  pay := other", PAY],
    ["through another field written after", "pay := other  other := e.pay", PAY],
    ["through arithmetic and a function", "pay := twice(e.pay + 1)", PAY],
    ["by a branch on it", "if e.pay > 3 { pay := 1 }", PAY],
    ["by a choice on it", "pay := e.pay > 3 ? 1 : 0", PAY],
    ["into a part built here", "main := Part { cost: e.pay, free: 0 }", COST],
    ["into a part a function builds", "main := part(e.pay)", COST],
    ["into a part through a let", "let v = e.pay  main := Part { cost: v, free: 0 }", COST],
    [
      "through a value object",
      "money := Tally { amount: e.pay, plain: 0 }  pay := money.amount",
      PAY,
    ],

    ["into a secret field", "code := e.pay", ["code <- Moved.pay"]],
    ["by a loop over the event's list", "for p in e.pays { pay := p }", ["pay <- Moved.pays"]],
    ["by how often a loop runs", "for p in e.pays { pay := 1 }", ["pay <- Moved.pays"]],
    [
      "off an element of the event's list",
      "for t in e.tallies { parts += Part { cost: t.amount, free: 0 } }",
      ["Part.cost <- Moved.tallies"],
    ],
    ["into each part of a list", "for p in parts { p.cost := e.pay }", COST],
  ])("is refused: %s", async (_, body, expected) => {
    expect(await filled(body)).toEqual(expected);
  });

  it("is followed from one fold to another", async () => {
    expect(await filled("other := e.pay", "pay := other")).toEqual(PAY);
  });

  it.each([
    ["a field the rule does not hide", "other := e.pay"],
    ["a part's clear field", "main := Part { cost: 1, free: e.pay }"],
    ["a constant", "pay := 1"],
    ["a value of the row", "pay := other"],
    ["a loop into a clear field", "for p in e.pays { other := p }"],
    ["a loop over the row's own parts", "for p in parts { p.cost := 0 }"],
    ["accepted", "pay := exposed(e.pay)"],
    ["accepted on the way", "other := exposed(e.pay)  pay := other"],
  ])("is admitted: %s", async (_, body) => {
    expect(await filled(body)).toEqual([]);
  });

  it("`exposed(…)` counts only where a hidden field takes the value", async () => {
    const idle = async (body: string) =>
      (await diagnostics(fold(body))).filter((d) => d.code === "loom.mask-exposed-nothing").length;
    expect(await idle("other := exposed(e.pay)  pay := other")).toBe(0);
    expect(await idle("other := exposed(e.pay)")).toBe(1);
  });

  // The stream applies the event field's own mask, so that mask must hide at
  // least what the state field's does.
  const BOSS = `${HR} and currentUser.id == currentUser.id`;
  it.each([
    ["a stricter state field", HR, BOSS, ["pay <- Moved.pay"]],
    ["the same mask", HR, HR, []],
    ["a stricter event field", BOSS, BOSS, []],
  ])("%s", async (_, onEvent, onState, expected) => {
    const context = `event Moved { who: Acct id, pay: int mask unless ${onEvent} }
      aggregate Acct persistedAs: eventLog {
        pay: int mask unless ${onState}
        create open() { emit Moved { who: id, pay: 1 } }
        apply(e: Moved) { pay := e.pay }
      }`;
    const found = (await diagnostics(context)).flatMap((d) => {
      const m = d.message.match(/^'Acct\.(\S+)' is .*?filled from '(\S+)',/);
      return m ? [`${m[1]} <- ${m[2]}`] : [];
    });
    expect(found).toEqual(expected);
  });
});

describe("masked projection columns from event fields", () => {
  const view = (source: string, body: string) => `event Moved { who: Acct id, pay: int }
    ${source}
    projection View key: who {
      who: Acct id
      pay: int ${MASK}
      secret code: int
      other: int
      on(e: Moved) by e.who { ${body} }
    }`;
  const LOG = `aggregate Acct persistedAs: eventLog {
      n: int
      create open() { emit Moved { who: id, pay: 1 } }
      apply(e: Moved) { n := 1 }
    }`;
  const PLAIN = `aggregate Acct { n: int  operation go() { emit Moved { who: id, pay: 1 } } }`;
  const OPENED = "policy { read DeadLetter requires currentUser.role == staff }";
  const channel = (delivery: string, retention: string) =>
    `${PLAIN}\n    channel Moves { carries: Moved  delivery: ${delivery}  retention: ${retention} }`;

  it("is admitted for dead letters nothing opens", async () => {
    expect(await filled(channel("queue", "work"), "pay := e.pay")).toEqual([]);
  });

  // The browser stream leaves a masked event field out; a dead letter answers
  // it to whom the event's mask admits.
  it("counts a masked event field where the route answers it", async () => {
    const stricter = (source: string) =>
      view(source, "pay := e.pay")
        .replace("pay: int }", `pay: int ${MASK} }`)
        .replace(
          `pay: int ${MASK}\n      secret code`,
          `pay: int ${MASK} and currentUser.id == currentUser.id\n      secret code`,
        );
    const refused = async (source: string) =>
      (await diagnostics(stricter(source))).filter((d) => d.message.includes("filled from")).length;
    expect(await refused(channel("broadcast", "ephemeral"))).toBe(0);
    expect(await refused(`${channel("queue", "work")}\n    ${OPENED}`)).toBe(1);
  });

  const filled = async (source: string, body: string) =>
    (await diagnostics(view(source, body)))
      .flatMap((d) => {
        const m = d.message.match(/^'View\.(\S+)' is .*?filled from '(\S+)',/);
        return m ? [`${m[1]} <- ${m[2]}`] : [];
      })
      .sort();

  it.each([
    ["an event log", LOG],
    ["the browser stream", channel("broadcast", "ephemeral")],
    ["the dead letters", `${channel("queue", "work")}\n    ${OPENED}`],
  ])("is refused where %s answers the event", async (_, source) => {
    expect(await filled(source, "pay := e.pay")).toEqual(["pay <- Moved.pay"]);
  });

  it.each([
    ["through another column", "other := e.pay  pay := other", "pay <- Moved.pay"],
    ["by a branch", "if e.pay > 3 { pay := 1 }", "pay <- Moved.pay"],
    ["into a secret column", "code := e.pay", "code <- Moved.pay"],
  ])("is refused %s", async (_, body, expected) => {
    expect(await filled(LOG, body)).toEqual([expected]);
  });

  const CHANNEL = "channel Moves { carries: Moved  delivery: broadcast  retention: ephemeral }";
  const LOGGED = `aggregate Acct persistedAs: eventLog {
          n: int
          create open() { emit Moved { who: id, pay: 1 } }
          apply(e: Moved) { n := 1 }
        }`;
  const STORED = `aggregate Acct { n: int  operation go() { emit Moved { who: id, pay: 1 } } }`;
  it.each([
    ["an event log folds it", LOGGED, ""],
    ["an event log folds it and the browser stream carries it", LOGGED, CHANNEL],
    ["the browser stream carries it", STORED, CHANNEL],
  ])("is refused for another context's event where %s", async (_, aggregate, channel) => {
    const { model: ast, errors } = await parseString(`system S {
      roles { hr }
      user { id: guid  role: string }
      auth { provider: keycloak  enforcement: opt }
      subdomain Core { context Src has handlers {
        published event Moved { who: Acct id, pay: int }
        ${aggregate}
        ${channel}
      } context Views has handlers {
        projection View key: who {
          who: Src.Acct id
          pay: int mask unless currentUser.role == hr
          on(e: Src.Moved) by e.who { pay := e.pay }
        }
      } }
    }`);
    expect(errors).toEqual([]);
    const refused = validateLoomModel(toLoomModel(ast)).filter((d) => d.code === "loom.mask-flow");
    expect(refused.map((d) => d.source)).toEqual(["Views/View"]);
  });

  it("reading a field nobody is answered does not take the event's other labels", async () => {
    const found = await diagnostics(
      view(LOG, "pay := e.pay")
        .replace("pay: int }", "pay: int  secret code: int }")
        .replace("pay: 1 }", "pay: 1, code: 2 }")
        .replace("{ pay := e.pay }", "{ code := e.code }"),
    );
    expect(found).toEqual([]);
  });

  it("is admitted where no route answers the event, or with `exposed(…)`", async () => {
    expect(await filled(PLAIN, "pay := e.pay")).toEqual([]);
    expect(await filled(LOG, "pay := exposed(e.pay)")).toEqual([]);
  });
});

describe("a masked event field of another context", () => {
  const model = (reader: string) => `system S {
    roles { hr }
    user { id: guid  role: string }
    auth { provider: keycloak }
    subdomain Core { context Src has handlers {
      published event Moved { who: Acct id, pay: int ${MASK} }
      aggregate Acct { n: int  operation go() { emit Moved { who: id, pay: 1 } } }
      channel Moves { carries: Moved  delivery: broadcast  retention: ephemeral }
    } context Views has handlers {
      aggregate Log { n: int  operation note(x: int) { n := x } }
      ${reader}
    } }
    storage pg { type: postgres }
    storage smtp { type: smtp, config: { from: "a@b.test" } }
    resource mail { for: Views, kind: mailer, use: smtp }
    deployable d { platform: node contexts: [Src, Views] resources: [mail] serves: none port: 4000 auth: required }
  }`;

  const refused = async (reader: string) => {
    const { model: ast, errors } = await parseString(model(reader));
    expect(errors).toEqual([]);
    return validateLoomModel(toLoomModel(ast))
      .filter((d) => d.code === "loom.mask-flow")
      .map((d) => d.source);
  };

  it.each([
    [
      "a projection column",
      `projection View key: who { who: Src.Acct id  pay: int  on(e: Src.Moved) by e.who { pay := e.pay } }`,
    ],
    [
      "workflow state",
      `workflow Sink { who: Src.Acct id  kept: int
        create(e: Src.Moved) by e.who { kept := e.pay } }`,
    ],
    [
      "a mail",
      `workflow Sink { who: Src.Acct id
        create(e: Src.Moved) by e.who { mail.send("a@b.test", "s", "" + e.pay) } }`,
    ],
  ])("is refused into %s", async (_, reader) => {
    expect(await refused(reader)).toHaveLength(1);
  });
});

describe("two contexts declaring one event name", () => {
  // A fold names its event through its context, so that declaration's mask is
  // the one the column must carry, whatever the other declaration says: an event
  // is matched by its context and name wherever it is delivered.
  it.each([
    ["admitted into a column carrying the named one's mask", MASK, []],
    ["refused into a column carrying none, as the other has", "", ["Views/View.on(Src.Moved)"]],
  ])("is %s, across deployables", async (_, column, expected) => {
    const { model: ast, errors } = await parseString(`system S {
      roles { hr }
      user { id: guid  role: string }
      auth { provider: keycloak }
      subdomain Core {
        context Src has handlers {
          published event Moved { who: Acct id, pay: int ${MASK} }
          aggregate Acct { n: int  operation go() { emit Moved { who: id, pay: 1 } } }
          channel Moves { carries: Moved  delivery: broadcast  retention: ephemeral }
        }
        context Other has handlers {
          published event Moved { pay: int }
          channel Others { carries: Moved  delivery: broadcast  retention: ephemeral }
        }
        context Views has handlers {
          projection View key: who {
            who: Src.Acct id
            pay: int ${column}
            on(e: Src.Moved) by e.who { pay := e.pay }
          }
        }
      }
      deployable d { platform: node contexts: [Src, Views] serves: none port: 4000 auth: required }
      deployable o { platform: node contexts: [Other] serves: none port: 4001 auth: required }
    }`);
    expect(errors).toEqual([]);
    const refused = validateLoomModel(toLoomModel(ast)).filter((d) => d.code === "loom.mask-flow");
    expect(refused.map((d) => d.source)).toEqual(expected);
  });
});

describe("a namesake that a reader is answered", () => {
  // `Views` hides the column its fold fills from an open field.  That is a leak
  // only while somebody is answered the event the fold names; a namesake's stream
  // answers nothing of it.
  const LIVE = "channel Live { carries: Moved  delivery: broadcast  retention: ephemeral }";
  it.each([
    ["the event the fold names is streamed", LIVE, "", 1],
    ["only the namesake is streamed", "", LIVE, 0],
  ])("%s", async (_, own, namesake, count) => {
    const { model: ast, errors } = await parseString(`system S {
      roles { hr }
      user { id: guid  role: string }
      auth { provider: keycloak }
      subdomain Core {
        context Other has handlers { published event Moved { pay: int } ${namesake} }
        context Src has handlers {
          published event Moved { who: Acct id, pay: int }
          aggregate Acct { n: int  operation go() { emit Moved { who: id, pay: 1 } } }
          ${own}
        }
        context Views has handlers {
          projection View key: who {
            who: Src.Acct id
            pay: int ${MASK}
            on(e: Src.Moved) by e.who { pay := e.pay }
          }
        }
      }
      deployable d { platform: node contexts: [Src, Views] serves: none port: 4000 auth: required }
      deployable o { platform: node contexts: [Other] serves: none port: 4001 auth: required }
    }`);
    expect(errors).toEqual([]);
    const contexts = toLoomModel(ast)
      .systems.flatMap((x) => x.subdomains)
      .flatMap((x) => x.contexts);
    const views = contexts.find((c) => c.name === "Views")!;
    expect(maskedStateLoggedInClear(views, contexts).leaks).toHaveLength(count);
  });
});

describe("an event whose name another context declares too", () => {
  // The two are told apart by their context while the model is judged, so what a
  // rule finds or accepts about one is the same with and without the other.
  const judged = async (field: string, fill: string, namesake: string) => {
    const { model: ast, errors } = await parseString(`system S {
      roles { hr }
      user { id: guid  role: string }
      auth { provider: keycloak  enforcement: opt }
      subdomain Core {
        context Src has handlers {
          published event Moved { ref: Item id, note: string }
          aggregate Item persistedAs: eventLog {
            ${field}
            create open(note: string) { emit Moved { ref: id, note: note } }
            apply(e: Moved) { note := ${fill} }
          }
        }
        ${namesake}
      }
      api CoreApi has routes(of: Core)
      storage pg { type: postgres }
      resource log { for: Src, kind: eventLog, use: pg }
      deployable d { platform: node contexts: [Src] resources: [log] serves: CoreApi port: 4000 auth: required }
    }`);
    expect(errors).toEqual([]);
    return validateLoomModel(toLoomModel(ast))
      .filter((d) => d.severity === "error")
      .map((d) => `${d.code} ${d.message.replaceAll("Src.Moved", "Moved")}`);
  };
  it.each([
    ["a masked field filled from a clear one", `note: string ${MASK}`, "e.note", "'Moved.note'"],
    ["a secret one", "secret note: string", "e.note", "'Moved.note'"],
    ["a field filled by `exposed(…)`", `note: string ${MASK}`, "exposed(e.note)", undefined],
  ])("is judged alike: %s", async (_, field, fill, names) => {
    const alone = await judged(field, fill, "");
    expect(alone.map((m) => m.startsWith("loom.mask-flow ") && m.includes(names!))).toEqual(
      names === undefined ? [] : [true],
    );
    const other = "context Other { published event Moved { zz: int } }";
    expect(await judged(field, fill, other)).toEqual(alone);
  });
});

describe("one event name declared twice with different masks", () => {
  // The fold names `Src`'s, so the column must carry that one's mask, whichever
  // declaration comes first.
  const STAFF = "mask unless currentUser.role == staff";
  it.each([
    ["the other declaration first", true],
    ["the named declaration first", false],
  ])("is refused into a column carrying only the other's: %s", async (_, otherFirst) => {
    const src = `context Src has handlers {
        published event Moved { who: Acct id, pay: int ${MASK} }
        aggregate Acct { n: int  operation go() { emit Moved { who: id, pay: 1 } } }
      }`;
    const other = `context Other has handlers {
        published event Moved { pay: int ${STAFF} }
      }`;
    const { model: ast, errors } = await parseString(`system S {
      roles { hr staff }
      user { id: guid  role: string }
      auth { provider: keycloak }
      subdomain Core {
        ${otherFirst ? `${other}\n${src}` : `${src}\n${other}`}
        context Views has handlers {
          projection View key: who {
            who: Src.Acct id
            pay: int ${STAFF}
            on(e: Src.Moved) by e.who { pay := e.pay }
          }
        }
      }
      deployable d { platform: node contexts: [Src, Views] serves: none port: 4000 auth: required }
      deployable o { platform: node contexts: [Other] serves: none port: 4001 auth: required }
    }`);
    expect(errors).toEqual([]);
    const refused = validateLoomModel(toLoomModel(ast)).filter((d) => d.code === "loom.mask-flow");
    expect(refused.map((d) => d.source)).toEqual(["Views/View.on(Src.Moved)"]);
  });
});

describe("the answer of a sent query", () => {
  // A row the query answers keeps its masks for whoever asked: written where
  // somebody else reads it, the value is in clear.
  const PRODUCT = `aggregate Product {
      title: string
      cost: int ${MASK}
      contains lines: Line[]
      entity Line { n: int ${MASK}  z: int }
      derived twice: int = cost * 2
      create(title: string, cost: int) { title := title  cost := cost }
    }
    published query Info { product: Product id }
    queryHandler InfoHandler(q: Info): ProductResponse { let p = Product.get(q.product)  return p }
    published query Row { product: Product id }
    queryHandler RowHandler(q: Row): Product { let p = Product.get(q.product)  return p }
    published response Summary { title: string  c: int }
    published query Cost { product: Product id }
    queryHandler CostHandler(q: Cost): int requires currentUser.role == hr {
      let p = Product.get(q.product)
      return p.cost
    }
    published query Sum { product: Product id }
    queryHandler SumHandler(q: Sum): Summary requires currentUser.role == hr {
      let p = Product.get(q.product)
      return Summary { title: p.title, c: p.cost }
    }
    published query Relay { product: Product id }
    queryHandler RelayHandler(q: Relay): int requires currentUser.role == hr {
      let c = send Cost { product: q.product }
      return c
    }
    published query Echo { product: Product id  n: int }
    queryHandler EchoHandler(q: Echo): int { return q.n }
    published command Bump { product: Product id }
    commandHandler BumpHandler(cmd: Bump): int requires currentUser.role == hr {
      let p = Product.get(cmd.product)
      return p.cost
    }`;
  const takes = (at: string, body: string, answers = "") => `event Noted { n: int }
    error Bad { n: int }
    command Copy { product: ${at}Product id }
    commandHandler CopyHandler(cmd: Copy)${answers} { ${body} }`;
  const refusedIn = async (src: string, views: string): Promise<string[]> => {
    const { model: ast, errors } = await parseString(`system S {
      roles { hr }
      user { id: guid  role: string }
      user Clerk { role: hr }
      auth { provider: keycloak }
      subdomain Core {
        context Src has handlers { ${src} }
        context Views has handlers { ${views} }
      }
      deployable d { platform: node contexts: [Src, Views] serves: none port: 4000 auth: required }
    }`);
    expect(errors).toEqual([]);
    return validateLoomModel(toLoomModel(ast))
      .filter((d) => d.code === "loom.mask-flow")
      .map((d) => `${d.source}: ${/field '([\w.]+)'/.exec(d.message)?.[1]}`);
  };
  const views = (body: string, answers?: string) =>
    refusedIn(PRODUCT, takes("Src.", body, answers));
  const read = "let p = send Src.Info { product: cmd.product }";

  it.each([
    ["a response record", `${read}  emit Noted { n: p.cost }`, "Product.cost"],
    [
      "a row",
      "let p = send Src.Row { product: cmd.product }  emit Noted { n: p.cost }",
      "Product.cost",
    ],
    ["a derived", `${read}  emit Noted { n: p.twice }`, "Product.cost"],
    ["a branch on it", `${read}  if p.cost > 5 { emit Noted { n: 1 } }`, "Product.cost"],
    ["a part", `${read}  for l in p.lines { emit Noted { n: l.n } }`, "Line.n"],
    [
      "a value a gated query answers",
      "let c = send Src.Cost { product: cmd.product }  emit Noted { n: c }",
      "Product.cost",
    ],
    [
      "a record a gated query makes",
      "let s = send Src.Sum { product: cmd.product }  emit Noted { n: s.c }",
      "Product.cost",
    ],
    [
      "a query that sends another",
      "let c = send Src.Relay { product: cmd.product }  emit Noted { n: c }",
      "Product.cost",
    ],
    [
      "a query given it",
      `${read}  let c = send Src.Echo { product: cmd.product, n: p.cost }  emit Noted { n: c }`,
      "Product.cost",
    ],
  ])("is refused in an event when it is the masked field behind %s", async (_, body, via) => {
    expect([...new Set(await views(body))]).toEqual([`Views/CopyHandler: ${via}`]);
  });

  it("is refused the same within one context", async () => {
    const own = "let p = send Info { product: cmd.product }  emit Noted { n: p.cost }";
    expect(await refusedIn(`${PRODUCT} ${takes("", own)}`, "event Other { n: int }")).toEqual([
      "Src/CopyHandler: Product.cost",
    ]);
  });

  it("is refused where a workflow passes on what a command answers", async () => {
    const body = "let c = send Src.Bump { product: product }  emit Noted { n: c }";
    const flow = `event Noted { n: int }  workflow Copy { create(product: Src.Product id) { ${body} } }`;
    expect(await refusedIn(PRODUCT, flow)).toEqual(["Views/Copy.create(): Product.cost"]);
  });

  it("leaves the clear field of a record, and a value that was sent clear", async () => {
    const sum = "let s = send Src.Sum { product: cmd.product }";
    expect(await views(`${sum}  emit Noted { n: s.title.length }`)).toEqual([]);
    const echo = "let c = send Src.Echo { product: cmd.product, n: 1 }";
    expect(await views(`${echo}  emit Noted { n: c }`)).toEqual([]);
  });

  it("leaves a clear field, and one written `exposed(…)`", async () => {
    expect(await views(`${read}  for l in p.lines { emit Noted { n: l.z } }`)).toEqual([]);
    expect(await views(`${read}  emit Noted { n: exposed(p.cost) }`)).toEqual([]);
  });

  // A deployable hosts one context per name, so a second declaration is another
  // deployable's; the bare name in the IR does not say which one is meant.
  const PLAIN =
    "aggregate Product { title: string  cost: int  contains lines: Line[]  entity Line { n: int  z: int } }";
  const twoDeclare = async (
    first: boolean,
    body: string,
    answers = "",
    swapped = false,
  ): Promise<string[]> => {
    const [mine, theirs] = swapped
      ? [PRODUCT.replaceAll(MASK, ""), PLAIN.replaceAll(": int", `: int ${MASK}`)]
      : [PRODUCT, PLAIN];
    const src = `context Src has handlers { ${mine} }`;
    const other = `context Other has handlers { ${theirs} }`;
    const { model: ast, errors } = await parseString(`system S {
      roles { hr }
      user { id: guid  role: string }
      user Clerk { role: hr }
      auth { provider: keycloak }
      subdomain Core {
        ${first ? `${other} ${src}` : `${src} ${other}`}
        context Views has handlers { ${takes("Src.", body, answers)} }
      }
      deployable d { platform: node contexts: [Src, Views] serves: none port: 4000 auth: required }
      deployable o { platform: node contexts: [Other] serves: none port: 4001 auth: required }
    }`);
    expect(errors).toEqual([]);
    const found = validateLoomModel(toLoomModel(ast));
    expect(found.filter((d) => /name/.test(d.code ?? ""))).toEqual([]);
    return found
      .filter((d) => d.code === "loom.mask-flow")
      .map((d) => `${d.source}: ${/field '([\w.]+)'/.exec(d.message)?.[1]}`);
  };
  it.each([
    ["the other declaration first", true],
    ["the named declaration first", false],
  ])("keeps its mask where another deployable's context declares the name too: %s", async (_, first) => {
    for (const [body, via] of [
      [`${read}  emit Noted { n: p.cost }`, "Product.cost"],
      ["let p = send Src.Row { product: cmd.product }  emit Noted { n: p.cost }", "Product.cost"],
      [`${read}  for l in p.lines { emit Noted { n: l.n } }`, "Line.n"],
    ] as const) {
      expect(await twoDeclare(first, body), body).toEqual([`Views/CopyHandler: ${via}`]);
    }
    const fails = `with currentUser = Clerk { ${read}  if p.title == "x" { fail Bad { n: p.cost } } }  return 1`;
    expect(await twoDeclare(first, fails, ": int or Bad")).toEqual([
      "Views/CopyHandler: Product.cost",
    ]);
  });

  it.each([
    true,
    false,
  ])("is judged by the context it was sent to alone (first: %s)", async (first) => {
    const mine = (await twoDeclare(first, `${read}  emit Noted { n: p.cost }`, "", true)).join();
    expect(mine).toBe("");
  });

  it("cannot be of a name the body's own context declares: one deployable hosts both", async () => {
    const { model: ast } = await parseString(`system S {
      user { id: guid  role: string }
      subdomain Core {
        context Src has handlers { ${PRODUCT.replaceAll(MASK, "")} }
        context Views has handlers { ${PLAIN.replace("Line[]", "Row[]").replace("entity Line", "entity Row")}  ${takes("Src.", `${read}  emit Noted { n: p.cost }`)} }
      }
      deployable d { platform: node contexts: [Src, Views] serves: none port: 4000 }
    }`);
    const codes = validateLoomModel(toLoomModel(ast)).map((d) => d.code);
    expect(codes).toContain("loom.hosted-type-name-collision");
  });

  it("is masked for the caller already, but not when a service principal asked", async () => {
    const fails = `${read}  if p.title == "x" { fail Bad { n: p.cost } }`;
    expect(await views(`${fails}  return 1`, ": int or Bad")).toEqual([]);
    expect(await views(`with currentUser = Clerk { ${fails} }  return 1`, ": int or Bad")).toEqual([
      "Views/CopyHandler: Product.cost",
    ]);
  });
});

describe("a provenanced write through a function", () => {
  const written = (functions: string, value: string) =>
    leaks(
      "",
      `total: int provenanced
      ${functions}
      operation order(q: int) { total := ${value} }`,
    );

  it.each([
    ["a masked field the function reads", "function calc(q: int): int = q * pay", "calc(q)"],
    [
      "one read through a second function",
      "function calc(q: int): int = q + base()  function base(): int = pay",
      "calc(q)",
    ],
    ["one read behind `this`", "function calc(q: int): int = q * this.pay", "this.calc(q)"],
  ])("is refused: %s", async (_, functions, call) => {
    expect(await written(functions, `exposed(${call})`)).toEqual(["Emp.pay"]);
  });

  // A lineage records a list of parts whole, so every field of them is listed.
  it.each([
    ["masked", `cost: int ${MASK}`],
    ["internal", "internal cost: int = 0"],
  ])("is refused where the parts a function reads hold a %s field", async (_, cost) => {
    const refused = await diagnostics(
      "",
      `total: int provenanced
      contains rows: Row[]
      entity Row { n: int  ${cost} }
      function sum(): int = rows.sum(r => r.n)
      operation order() { total := sum() }`,
    );
    expect(refused.map((d) => d.code)).toEqual(["loom.mask-flow"]);
  });

  it("is admitted where the function reads nothing hidden, or through a `let`", async () => {
    expect(await written("function calc(q: int): int = q * rate", "calc(q)")).toEqual([]);
    expect(
      await leaks(
        "",
        `total: int provenanced
      function calc(q: int): int = q * pay
      operation order(q: int) { let v = exposed(calc(q))  total := v }`,
      ),
    ).toEqual([]);
  });
});
