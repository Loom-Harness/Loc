// Ruling 241: `loom.sensitive-served-unmasked` — a `sensitive(…)` field a read
// serves must declare `mask unless`, `internal` or `secret`.  The tag alone
// redacts only the synthesized `inspect`, so a served tagged field with none of
// the three would reach every reader in cleartext; the model is refused
// (D-SENSITIVE-INSPECT-ONLY: the tag is inspect-only redaction, not a read mask).
// Each of the three protections is pinned as the thing that satisfies the rule.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.sensitive-served-unmasked";

const sys = (fields: string) => `
system Payroll {
  roles { hr }
  user { role: string }
  subdomain HR {
    context People {
      aggregate Person has crud {
${fields}
      }
    }
  }
}`;

async function diags(fields: string) {
  const { model, errors } = await parseString(sys(fields));
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}

const hits = (ds: Awaited<ReturnType<typeof diags>>) => ds.filter((d) => d.code === CODE);

describe("loom.sensitive-served-unmasked", () => {
  it("refuses a sensitive field a read serves unprotected", async () => {
    const ds = await diags(`        name: string
        ssn: string sensitive(pii)`);
    const found = hits(ds);
    expect(found.length, JSON.stringify(ds, null, 1)).toBe(1);
    expect(found[0]!.severity).toBe("error");
    expect(found[0]!.source).toBe("Payroll/People/Person.ssn");
  });

  it("names the three ways to satisfy it", async () => {
    const [d] = hits(await diags(`        ssn: string sensitive(pii)`));
    expect(d!.message).toMatch(/mask unless/);
    expect(d!.message).toMatch(/internal/);
    expect(d!.message).toMatch(/secret/);
  });

  it("says nothing about an untagged field", async () => {
    expect(hits(await diags(`        name: string`))).toEqual([]);
  });

  it("is satisfied by `mask unless`, which redacts the field on a read", async () => {
    const ds = await diags(
      `        salary: money sensitive(pii) mask unless currentUser.role == hr`,
    );
    expect(hits(ds), JSON.stringify(ds, null, 1)).toEqual([]);
  });

  it("is satisfied by `secret` — write-only, never disclosed in any read", async () => {
    const ds = await diags(`        secret apiKey: string sensitive(credential)`);
    expect(hits(ds), JSON.stringify(ds, null, 1)).toEqual([]);
  });

  it("is satisfied by `internal` — never exposed via the API", async () => {
    const ds = await diags(`        internal riskScore: int sensitive(pii)`);
    expect(hits(ds), JSON.stringify(ds, null, 1)).toEqual([]);
  });

  it("reports each exposed sensitive field once, in declaration order", async () => {
    const ds = await diags(`        ssn: string sensitive(pii)
        email: string sensitive(pii, contact)
        salary: money sensitive(pii) mask unless currentUser.role == hr`);
    expect(hits(ds).map((d) => d.source)).toEqual([
      "Payroll/People/Person.ssn",
      "Payroll/People/Person.email",
    ]);
  });

  it("names every declared tag, so a multi-tag field is not reported as one", async () => {
    const [d] = hits(await diags(`        email: string sensitive(pii, contact)`));
    expect(d!.message).toMatch(/sensitive\(contact, pii\)|sensitive\(pii, contact\)/);
  });
});

describe("loom.sensitive-served-unmasked below the top of the aggregate", () => {
  const nested = async (person: string, decls = "") => {
    const src = sys(person).replace("      aggregate Person", `${decls}\n      aggregate Person`);
    const { model, errors } = await parseString(src);
    if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
    return hits(validateLoomModel(enrichLoomModel(lowerModel(model))));
  };
  const VO = `
      valueObject Home { zip: string  street: string sensitive(pii) }
      valueObject Contact { city: string  phone: string sensitive(pii)  home: Home }`;

  it("refuses each tagged member a served value object holds, by its path", async () => {
    const found = await nested(`        contact: Contact\n        others: Contact[]`, VO);
    expect(found.map((d) => d.source)).toEqual([
      "Payroll/People/Person.contact.phone",
      "Payroll/People/Person.contact.home.street",
      "Payroll/People/Person.others.phone",
      "Payroll/People/Person.others.home.street",
    ]);
    expect(found[1]!.message).toContain("value object 'Home'");
    expect(found[1]!.message).toContain("to 'contact'");
  });

  it.each([
    "mask unless currentUser.role == hr",
    "internal",
    "secret",
  ])("is satisfied by `%s` on the field that holds the value object", async (how) => {
    const [mod, mask] = how.startsWith("mask") ? ["", how] : [how, ""];
    expect(await nested(`        ${mod} contact: Contact ${mask}`, VO)).toEqual([]);
  });

  it.each([
    "internal",
    "secret",
  ])("is satisfied by `%s` on the value object's own field", async (mod) => {
    const decl = `\n      valueObject Contact { ${mod} phone: string sensitive(pii) }`;
    expect(await nested(`        contact: Contact`, decl)).toEqual([]);
  });

  it("refuses a part's field, and takes any of the three on the part's field", async () => {
    const part = (mod: string, mask: string) =>
      `        entity Note { ${mod} body: string sensitive(pii) ${mask} }\n        contains notes: Note[]`;
    const [d] = await nested(part("", ""));
    expect(d!.source).toBe("Payroll/People/Person.notes.body");
    expect(await nested(part("internal", ""))).toEqual([]);
    expect(await nested(part("", "mask unless currentUser.role == hr"))).toEqual([]);
  });
});

describe("the shapes a field may have, and a tagged value behind each", () => {
  /** The errors of a model whose aggregate and event each hold `type`. */
  const errorsOf = async (type: string) => {
    const src = sys(`        x: ${type}`)
      .replace(
        "      aggregate Person",
        `      valueObject Home { zip: string  street: string sensitive(pii) }
      payload Card { street: string sensitive(pii) }
      payload Shop { zip: string }
      payload Place = Card or Shop
      event Moved { person: Person id  x: ${type} }
      aggregate Person`,
      )
      .replace(
        "    context People",
        `    context Maps { published valueObject Door { nr: int  code: string sensitive(pii) } }
    context People`,
      );
    const { model, errors } = await parseString(src);
    if (errors.length > 0) return errors;
    return hits(validateLoomModel(enrichLoomModel(lowerModel(model)))).map((d) => d.source ?? "");
  };

  it.each([
    ["Home", "x.street"],
    ["Home[]", "x.street"],
    ["Home?", "x.street"],
    ["Home provenanced", "x.street"],
    ["Maps.Door", "x.code"],
    ["Maps.Door[]", "x.code"],
  ])("a value object, as `%s`, is looked into", async (type, path) => {
    expect(await errorsOf(type)).toEqual([`Payroll/People/Person.${path}`]);
  });

  // No field holds one of these, so no tagged value hides behind one.  A shape
  // that becomes legal here needs an arm in `heldValueObject`.
  it.each([
    ["Card", /'Card' is a payload, a transport record/],
    ["Card[]", /'Card' is a payload, a transport record/],
    ["Place", /'Place' is a named union/],
    ["Place[]", /'Place' is a named union/],
    ["Home or Money", /An inline 'or' union is a transport shape/],
    ["Home paged", /A generic carrier \('paged'\) is a transport shape/],
  ])("`%s` is no type of an aggregate's or an event's field", async (type, why) => {
    const errors = await errorsOf(type);
    expect(
      errors.filter((e) => why.test(e)),
      errors.join("\n"),
    ).toHaveLength(2);
    expect(errors.some((e) => e.startsWith("Payroll/"))).toBe(false);
  });
});

describe("loom.sensitive-served-unmasked on a projection row and a workflow's state", () => {
  const rows = async (projection: string, workflow: string) => {
    const src = sys("        name: string").replace(
      "      aggregate Person",
      `      valueObject Home { zip: string  street: string sensitive(pii) }
      event Moved { person: Person id, to: Home }
      projection Homes key: person { person: Person id  ${projection} on(e: Moved) by e.person { home := e.to } }
      workflow Move { person: Person id  ${workflow} create(e: Moved) by e.person { home := e.to } }
      aggregate Person`,
    );
    const { model, errors } = await parseString(src);
    if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
    return hits(validateLoomModel(enrichLoomModel(lowerModel(model))));
  };

  it("refuses a tagged field and one that holds a tagged value", async () => {
    const found = await rows(
      "home: Home?  code: string? sensitive(pii)",
      "home: Home?  code: string? sensitive(pii)",
    );
    expect(found.map((d) => d.source)).toEqual([
      "Payroll/People/Homes.home.street",
      "Payroll/People/Homes.code",
      "Payroll/People/Move.home.street",
      "Payroll/People/Move.code",
    ]);
    // A workflow's reads apply no mask, so its message offers none on the field.
    expect(found[2]!.message).toContain("Mark 'home' `internal` or `secret`");
  });

  it.each(["internal", "secret"])("is satisfied by `%s` on both", async (mod) => {
    expect(await rows(`${mod} home: Home? `, `${mod} home: Home? `)).toEqual([]);
  });

  it("is satisfied by a mask on a projection's field", async () => {
    const found = await rows(
      "home: Home? mask unless currentUser.role == hr ",
      "internal home: Home? ",
    );
    expect(found).toEqual([]);
  });
});

/** The refused paths of a context's members (a tag is `sensitive(pii)`). */
const servedIn = async (members: string, system = "") => {
  const src = sys("        name: string")
    .replace("context People {", "context People { response PersonResponse { name: string }")
    .replace("      aggregate Person", `${members}\n      aggregate Person`)
    .replace("  subdomain HR", `${system}  subdomain HR`);
  const { model, errors } = await parseString(src);
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return hits(validateLoomModel(enrichLoomModel(lowerModel(model))));
};
const sourcesIn = async (members: string, system?: string) =>
  (await servedIn(members, system)).map((d) => d.source);

describe("loom.sensitive-served-unmasked on an event", () => {
  const EVENT = (mod = "") =>
    mod.startsWith("mask")
      ? `event Moved { person: Person id  street: string sensitive(pii) ${mod} }`
      : `event Moved { person: Person id  ${mod} street: string sensitive(pii) }`;
  const PUSHED = "channel C { carries: Moved  delivery: broadcast  retention: ephemeral }";
  const DURABLE = "channel C { carries: Moved  delivery: queue  retention: work }";
  // Dead letters exist where a live backend hosts the context.
  const HOST = `
  storage pg { type: postgres }
  resource st { for: People, kind: state, use: pg }
  deployable d { platform: node  contexts: [People]  resources: [st]  serves: none  port: 4000 }
`;
  const LETTERS = "policy { read DeadLetter requires currentUser.role == hr }";
  const STREAM = `
      aggregate Tour persistedAs: eventLog {
        internal street: string sensitive(pii)
        create start(street: string) { emit Started { tour: id, street: street } }
        apply(e: Started) { street := e.street }
      }
      event Started { tour: Tour id  street: string sensitive(pii) }`;
  const READ = `
      query TourSteps { id: Tour id }
      queryHandler steps(q: TourSteps): TourEvent paged { let e = Tour.events(q.id)  return e }`;
  const MOVED = ["Payroll/People/Moved.street"];

  it("refuses a tagged field of one a browser is pushed", async () => {
    const found = await servedIn(`${EVENT()}\n${PUSHED}`);
    expect(found.map((d) => d.source)).toEqual(MOVED);
    expect(found[0]!.message).toContain("Mark 'street' `internal`: folds, reactions");
  });

  it("refuses it in a dead letter, once a policy opens them", async () => {
    expect(await sourcesIn(`${EVENT()}\n${DURABLE}\n${LETTERS}`, HOST)).toEqual(MOVED);
    expect(await sourcesIn(`${EVENT()}\n${DURABLE}`, HOST)).toEqual([]);
  });

  it("counts an event a listener takes as delivered durably, and not one a lossy channel carries", async () => {
    const heard = `projection Seen key: person { person: Person id  n: int
        on(e: Moved) by e.person { n := 1 } }`;
    const lossy = "channel C { carries: Moved  delivery: queue  retention: ephemeral }";
    const other = `event Rung { at: int }\n${DURABLE.replace("Moved", "Rung").replace("C {", "D {")}`;
    expect(await sourcesIn(`${EVENT()}\n${heard}\n${other}\n${LETTERS}`, HOST)).toEqual(MOVED);
    expect(await sourcesIn(`${EVENT()}\n${heard}\n${other}\n${lossy}\n${LETTERS}`, HOST)).toEqual(
      [],
    );
  });

  it("refuses it in a stream a query answers with", async () => {
    expect(await sourcesIn(`${STREAM}${READ}`)).toEqual(["Payroll/People/Started.street"]);
    expect(await sourcesIn(STREAM)).toEqual([]);
  });

  it("says nothing about an event no caller is shown", async () => {
    expect(await sourcesIn(EVENT())).toEqual([]);
    // Other deployables take it off a queue; no browser does.
    expect(await sourcesIn(`${EVENT()}\n${DURABLE}`)).toEqual([]);
    // Open dead letters hold only what is delivered durably.
    const other = `event Rung { at: int }\n${DURABLE.replace("Moved", "Rung")}`;
    expect(await sourcesIn(`${EVENT()}\n${other}\n${LETTERS}`, HOST)).toEqual([]);
  });

  it.each([
    "internal",
    "secret",
    "mask unless currentUser.role == hr",
  ])("is satisfied by `%s`", async (mod) => {
    expect(await sourcesIn(`${EVENT(mod)}\n${PUSHED}`)).toEqual([]);
  });
});

describe("loom.sensitive-served-unmasked on what a body answers", () => {
  const TAGGED = "nick: string sensitive(pii)";
  const answers = (returns: string, decls: string) => `
      ${decls}
      query Ask { person: Person id }
      queryHandler ask(q: Ask): ${returns} extern;`;

  it("refuses a tagged field of a record, whatever fills it", async () => {
    const found = await servedIn(answers("Card", `response Card { name: string  ${TAGGED} }`));
    expect(found.map((d) => d.source)).toEqual(["Payroll/People/Card.nick"]);
    expect(found[0]!.message).toContain("Leave the field out");
  });

  it.each([
    ["Card[]", `response Card { ${TAGGED} }`, "Card.nick"],
    ["Card?", `response Card { ${TAGGED} }`, "Card.nick"],
    [
      "Both or Late",
      `error Late { }  response Card { ${TAGGED} }  error Gone { }  payload Both = Card or Gone`,
      "Card.nick",
    ],
    ["Outer", `valueObject Home { ${TAGGED} }  response Outer { home: Home }`, "Outer.home.nick"],
    ["Home", `valueObject Home { ${TAGGED} }`, "Home.nick"],
    ["Card or Gone", `response Card { name: string }  error Gone { ${TAGGED} }`, "Gone.nick"],
  ])("looks into `%s`", async (returns, decls, path) => {
    expect(await sourcesIn(answers(returns, decls))).toEqual([`Payroll/People/${path}`]);
  });

  it.each([
    [
      "a workflow's create",
      'error Late { }  workflow W { create(person: Person id): Card or Late { return Card { nick: "x" } } }',
    ],
    ["a command", "command Do { person: Person id }\n commandHandler doIt(c: Do): Card extern;"],
    [
      "an operation",
      'aggregate Pay { n: int  operation show(): Home { return Home { nick: "x" } } }',
    ],
  ])("looks into the answer of %s", async (_, body) => {
    const decls = `valueObject Home { ${TAGGED} }\n payload Card { ${TAGGED} }`;
    const path = body.includes("Home") ? "Home.nick" : "Card.nick";
    expect(await sourcesIn(`${decls}\n${body}`)).toEqual([`Payroll/People/${path}`]);
  });

  it("says nothing about a record no body answers with", async () => {
    expect(await sourcesIn(`response Card { ${TAGGED} }`)).toEqual([]);
  });

  // A record inside a record would need an arm in `answeredRecords`.
  it("a record's field holds no other record", async () => {
    const nested = `response Card { ${TAGGED} }  response Outer { cards: Card[] }`;
    await expect(servedIn(answers("Outer", nested))).rejects.toThrow(/not as a payload field/);
  });

  it("refuses a tag an aggregate's own record adds, unless the aggregate masks the field", async () => {
    const own = (mask: string) =>
      `aggregate Pay { salary: int ${mask} }\n response PayResponse { salary: int sensitive(pii) }`;
    expect(await sourcesIn(own(""))).toEqual(["Payroll/People/PayResponse.salary"]);
    expect(await sourcesIn(own("mask unless currentUser.role == hr"))).toEqual([]);
  });

  const column = (salary: string) => `
      aggregate Pay { person: Person id  salary: int ${salary} }
      projection Rows { name: string  salary: int? sensitive(pii)
        from Payslip as s join Pay as p on s.pay select name = s.name, salary = p.salary }
      aggregate Payslip { pay: Pay id  name: string }`;

  it("refuses a query projection's tagged column, unless a join masks what it reads", async () => {
    expect(await sourcesIn(column(""))).toEqual(["Payroll/People/Rows.salary"]);
    expect(await sourcesIn(column("mask unless currentUser.role == hr"))).toEqual([]);
  });
});

describe("a command result carrying a sensitive field", () => {
  const src = (returns: string) => `
system S {
  subdomain D {
    sensitivity { pii }
    context C has handlers {
      aggregate P has crud { name: string  ssn: string sensitive(pii) mask unless currentUser.role == admin }
      command Look { p: P id }
      commandHandler look(cmd: Look): ${returns}
    }
  }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  roles { admin }
  api A has routes(of: D)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node, contexts: [C], resources: [st], serves: A, port: 3000, auth: required }
}`;
  const codes = async (returns: string) => {
    const { model } = await parseString(src(returns), { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code);
  };

  it("is refused, through the aggregate or its response record", async () => {
    for (const returns of [
      "P { let x = P.getById(cmd.p)  return x }",
      "PResponse { let x = P.getById(cmd.p)  return x }",
    ]) {
      expect(await codes(returns), returns).toContain("loom.command-sensitive-result");
    }
  });

  it("an id result is allowed", async () => {
    expect(await codes("P id { let x = P.getById(cmd.p)  return x.id }")).not.toContain(
      "loom.command-sensitive-result",
    );
  });
});

describe("loom.sensitive-served-unmasked on a value computed from an internal field", () => {
  const src = (
    p: { access?: string; members?: string; ctx?: string; route?: string } = {},
  ): string => `
system S {
  roles { hr }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    sensitivity { pii }
    context C has handlers {
      valueObject Addr { zip: string sensitive(pii)  derived short: string = zip }
      aggregate P is optimisticallyConcurrent has crud {
        name: string
        ${p.access ?? "internal ssn: string? sensitive(pii)"}
        ${p.members ?? ""}
      }
      ${p.ctx ?? ""}
    }
  }
  api A has routes(of: D) { ${p.route ?? ""} }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], resources: [st], serves: A, port: 3000, auth: required }
}
language Domain { term P { plural: Ps } term T { plural: Ts } }`;

  const errorsOf = async (p: Parameters<typeof src>[0]) => {
    const { model, errors } = await parseString(src(p));
    if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
    return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.severity === "error" && /sensitive|mask/.test(d.code ?? ""),
    );
  };
  const G = { route: 'route GET "/g" send C.G' };
  const answer = (type: string, value: string) => ({
    ...G,
    ctx: `response R { v: string }
      query G { p: P id }
      queryHandler G(q: G): ${type} { let p = P.get(q.p)  return ${value} }`,
  });

  it.each<[string, Parameters<typeof src>[0], RegExp]>([
    ["a derived", { members: 'derived t: string = ssn ?? "x"' }, /`derived` 'P.t' is served/],
    ["a comparison", { members: 'derived t: bool = ssn == "x"' }, /'P.t' is served/],
    [
      "a derived through a function",
      { members: 'function f(): string = ssn ?? "x"\n derived t: string = f()' },
      /'P.t' is served/,
    ],
    [
      "a derived over the inside of an internal value object",
      { members: 'internal home: Addr = Addr { zip: "1" }\n derived t: string = home.zip' },
      /'P.t' is served.*'Addr.zip'/,
    ],
    ["an answer", answer("string", 'p.ssn ?? "x"'), /'G' answers a value/],
    ["a record in an answer", answer("R", 'R { v: p.ssn ?? "x" }'), /'G' answers a value/],
    [
      "a projection column",
      { ctx: 'projection V { b: bool  from P as p  select b = p.ssn == "x" }' },
      /projection 'V' selects a value/,
    ],
    [
      "a copy in a served field",
      { members: "note: string?\n operation cp() { note := ssn }" },
      /to 'P.note', which a read serves/,
    ],
    [
      "a fold of an event that carries it",
      {
        members: 'operation cp() { emit E { p: id, v: ssn ?? "x" } }',
        ctx: `event E { p: P id  internal v: string sensitive(pii) }
      projection T key: p { p: P id  s: string?  on(e: E) by e.p { s := e.v } }`,
      },
      /'E.v' to 'T.s'/,
    ],
  ])("refuses %s", async (_name, model, message) => {
    const found = await errorsOf(model);
    expect(found.map((d) => d.code)).toContain(CODE);
    expect(found.map((d) => d.message).join("\n")).toMatch(message);
  });

  it.each<[string, Parameters<typeof src>[0]]>([
    ["a function no read serves", { members: 'function f(): string = ssn ?? "x"' }],
    [
      "a copy in a field that is not served",
      { members: "internal n: string?\n operation cp() { n := ssn }" },
    ],
    [
      "a copy in a masked field",
      { members: "n: string? mask unless currentUser.role == hr\n operation cp() { n := ssn }" },
    ],
    [
      "an event nobody is shown",
      { members: 'operation cp() { emit E { v: ssn ?? "x" } }', ctx: "event E { v: string }" },
    ],
    [
      "a filter",
      { ctx: 'projection V { n: string  from P as p  where p.ssn == "x"  select n = p.name }' },
    ],
    ["the row itself", answer("P", "p")],
    ["a value written `exposed(…)`", { members: 'derived t: string = exposed(ssn ?? "x")' }],
    [
      "a derived of a masked field, which follows the mask",
      {
        access: "ssn: string? sensitive(pii) mask unless currentUser.role == hr",
        members: 'derived t: string = ssn ?? "x"',
      },
    ],
    [
      "a derived of an untagged internal field",
      { access: "internal ssn: string?", members: 'derived t: string = ssn ?? "x"' },
    ],
  ])("accepts %s", async (_name, model) => {
    expect((await errorsOf(model)).map((d) => d.message)).toEqual([]);
  });
});
