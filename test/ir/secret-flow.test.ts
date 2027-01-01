// Where a value computed from a `secret` field may go (`src/ir/plan/mask-*.ts`).
// A refused model emits nothing, so no booted tier can carry the refusals;
// `secret-flow` boots the ways out.

import { describe, expect, it } from "vitest";
import { diagMessage } from "../../src/diagnostics/messages.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const model = (context: string, members = "", beside = "") => `system S {
  roles { hr staff }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context Work has handlers {
    valueObject Key { label: string  secret raw: string }
    aggregate Acct has crud {
      name: string
      tries: int
      secret hash: string
      secret old: string
      internal seed: int = 0
      key: Key
      contains pins: Pin[]
      entity Pin { secret code: string  no: int }
      function same(p: string): bool = hash == p
      ${members}
      unique (hash)
    }
    aggregate Note has crud { text: string }
    port Gate { effect notify(v: string): bool  effect hand(k: Key): bool }
    ${context}
  } }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  adapter TestGate for Work.Gate
  deployable d { platform: node contexts: [Work] resources: [state] adapters: [TestGate] serves: WorkApi port: 4000 auth: required }
}
language L { term Acct { plural: Accts } term Note { plural: Notes } term Pin { plural: Pins } term Slip { plural: Slips } term Pact { plural: Pacts } term Link { plural: Links } term Chain { plural: Chains } term Leaf { plural: Leaves } term Tag { plural: Tags } }
${beside}`;

async function diagnostics(context: string, members?: string, beside?: string) {
  const { model: ast, errors } = await parseString(model(context, members, beside));
  expect(errors).toEqual([]);
  return validateLoomModel(toLoomModel(ast)).filter(
    (d) => d.code?.startsWith("loom.mask-") || d.severity === "error",
  );
}

const codes = async (context: string, members?: string) =>
  (await diagnostics(context, members)).map((d) => d.code);

const Q = (body: string, type: string) =>
  `query Q { a: Acct id  p: string }  queryHandler Q(q: Q): ${type} { let e = Acct.get(q.a)  ${body} }`;
const READ = (read: string, type = "Acct?") =>
  `query Q { h: string }  queryHandler Q(q: Q): ${type} { let r = ${read}  return r }`;

/** Each exit, once in clear and once accepted. */
const EXITS: [string, string, string, string, string][] = [
  [
    "a served `derived`",
    "derived",
    "",
    "derived d: string = hash",
    "derived d: string = exposed(hash)",
  ],
  [
    "a `derived` comparison",
    "derived",
    "",
    "derived d: bool = hash == name",
    "derived d: bool = exposed(hash == name)",
  ],
  [
    "an operation's answer",
    "answers",
    "",
    "operation go(): string { return hash }",
    "operation go(): string { return exposed(hash) }",
  ],
  [
    "a guess answered",
    "answers",
    "",
    "operation go(p: string): bool { return same(p) }",
    "operation go(p: string): bool { return exposed(same(p)) }",
  ],
  [
    "a stored copy",
    "passes",
    "",
    "operation go() { name := hash }",
    "operation go() { name := exposed(hash) }",
  ],
  [
    "a write decided by it",
    "passes",
    "",
    "operation go(p: string) { if hash == p { tries := 0 } }",
    "operation go(p: string) { if exposed(hash == p) { tries := 0 } }",
  ],
  [
    "an `internal` copy",
    "passes",
    "",
    "operation go() { seed := hash.length }",
    "operation go() { seed := exposed(hash.length) }",
  ],
  ["the log text", "passes", "", "derived inspect: string = `Acct {hash}`", ""],
];

describe("a value computed from a `secret` is refused where somebody reads it", () => {
  it.each(EXITS)("%s", async (_, verb, context, refused, accepted) => {
    const hits = await diagnostics(context, refused);
    const [hit] = hits;
    // An operation that answers is refused with the handler that routes it.
    expect(new Set(hits.map((d) => d.code))).toEqual(new Set(["loom.mask-flow"]));
    expect(hit?.message).toContain("`secret` field 'Acct.hash'");
    if (verb !== "derived") expect(hit?.message).toContain(verb);
    if (accepted) {
      expect(new Set(await codes(context, accepted))).toEqual(new Set(["loom.mask-exposed"]));
    }
  });

  it.each([
    ["a query handler", Q("return e.hash", "string"), Q("return exposed(e.hash)", "string")],
    [
      "a value object's field",
      Q("return e.key.raw", "string"),
      Q("return exposed(e.key.raw)", "string"),
    ],
    [
      "a part's field",
      Q("return e.pins.first().code", "string"),
      Q("return exposed(e.pins.first().code)", "string"),
    ],
    ["a guess", Q("return e.hash == q.p", "bool"), Q("return exposed(e.hash == q.p)", "bool")],
    [
      "a branch on it",
      Q(`return e.hash == q.p ? "a" : "b"`, "string"),
      Q(`return exposed(e.hash == q.p) ? "a" : "b"`, "string"),
    ],
    [
      "a port",
      "workflow W transactional: default { create(a: Acct id) { let e = Acct.get(a)  let ok = Gate.notify(e.hash) } }",
      "workflow W transactional: default { create(a: Acct id) { let e = Acct.get(a)  let ok = Gate.notify(exposed(e.hash)) } }",
    ],
    [
      "a value object handed to a port",
      "workflow W transactional: default { create(a: Acct id) { let e = Acct.get(a)  let ok = Gate.hand(e.key) } }",
      "workflow W transactional: default { create(a: Acct id) { let e = Acct.get(a)  let ok = Gate.hand(exposed(e.key)) } }",
    ],
    [
      "a projection's column",
      "projection R { h: string  from Acct as a  select h = a.hash }",
      "projection R { h: string  from Acct as a  select h = exposed(a.hash) }",
    ],
    [
      "a projection's filter",
      `projection R { h: string  from Acct as a where a.hash == "x"  select h = a.name }`,
      `projection R { h: string  from Acct as a where exposed(a.hash == "x")  select h = a.name }`,
    ],
    [
      "a filter",
      "criterion C(h: string) of Acct = hash == h",
      "criterion C(h: string) of Acct = exposed(hash == h)",
    ],
    [
      "a retrieval",
      "retrieval C(h: string) of Acct { where hash == h }",
      "retrieval C(h: string) of Acct { where exposed(hash == h) }",
    ],
    ["a key read", READ("Acct.findBy(hash: q.h)"), READ("Acct.findBy(hash: exposed(q.h))")],
  ])("%s", async (_, refused, accepted) => {
    const hits = await diagnostics(refused);
    expect(hits.map((d) => d.code)).toEqual(["loom.mask-flow"]);
    expect(hits[0]!.message).toContain("`secret`");
    expect(new Set(await codes(accepted))).toEqual(new Set(["loom.mask-exposed"]));
  });

  const LINK = `aggregate Link has crud { owner: Acct id  backup: Acct id? }
    aggregate Chain has crud { link: Link id }
    abstract aggregate Base { title: string  secret mark: string }
    aggregate Leaf extends Base has crud { size: int }
    aggregate Tag has crud { leaf: Leaf id  base: Base id }`;
  const MEMBERS = `function read(): string = hash
      secret next: Acct id?`;
  const OWNER = "from Link as l  join Acct as a on l.owner";
  it.each([
    ["a field", "string", OWNER, "a.hash"],
    [
      "one behind an optional key",
      "string?",
      "from Link as l  join Acct as a on l.backup",
      "a.hash",
    ],
    ["a comparison", "bool", OWNER, 'a.hash == "x"'],
    ["a choice", "string", OWNER, 'a.hash == "x" ? "y" : "n"'],
    ["a `function`", "string", OWNER, "a.read()"],
    ["the inside of a value object", "string", OWNER, "a.key.raw"],
    ["a part's field", "int", OWNER, 'a.pins.where(p => p.code == "x").count'],
    [
      "a second join",
      "string",
      "from Chain as c  join Link as l on c.link  join Acct as a on l.owner",
      "a.hash",
    ],
    ["a subtype", "string", "from Tag as t  join Leaf as a on t.leaf", "a.mark"],
    ["an abstract base", "string", "from Tag as t  join Base as a on t.base", "a.mark"],
    ["a key that is one", "string?", `${OWNER}  join Acct as n on a.next`, "n.name"],
  ])("a projection's column that reads %s off a joined row", async (_, type, rows, value) => {
    const reads = (v: string) => `${LINK}  projection R { h: ${type}  ${rows}  select h = ${v} }`;
    const hits = await diagnostics(reads(value), MEMBERS);
    expect(new Set(hits.map((d) => d.code))).toEqual(new Set(["loom.mask-flow"]));
    expect(hits[0]!.message).toContain("projection 'R' reads the `secret`");
  });

  it("a joined column written `exposed(…)` is accepted, and one that reads none needs nothing", async () => {
    const column = (v: string) => `${LINK}  projection R { h: string  ${OWNER}  select h = ${v} }`;
    expect(await codes(column("exposed(a.hash)"))).toEqual(["loom.mask-exposed"]);
    expect(await codes(column("a.name"))).toEqual([]);
  });

  it("an event, a workflow's state and a projection's column keep one only as `secret`", async () => {
    const event = (kept: string) => `event Reset { a: Acct id  ${kept} h: string }`;
    const emit = "operation go() { emit Reset { a: id, h: hash } }";
    expect(await codes(event(""), emit)).toEqual(["loom.mask-flow"]);
    expect(await codes(event("internal"), emit)).toEqual(["loom.mask-flow"]);
    expect(await codes(event("secret"), emit)).toEqual([]);

    const go = "operation go() { emit Go { a: id } }";
    const state = (
      kept: string,
    ) => `event Go { a: Acct id } workflow W { a: Acct id  ${kept} seen: string = ""
      create(g: Go) by g.a { let e = Acct.get(g.a)  seen := e.hash } }`;
    expect(await codes(state(""), go)).toEqual(["loom.mask-flow"]);
    expect(await codes(state("secret"), go)).toEqual([]);

    const board = (kept: string) => `event Go { a: Acct id }
      projection B key: a { a: Acct id  ${kept} seen: string  on(g: Go) { seen := "" } }`;
    const fill = `migration "add" { B := from Acct as e select a = e.id, seen = e.hash }`;
    expect((await diagnostics(board(""), go, fill)).map((d) => d.code)).toEqual(["loom.mask-flow"]);
    expect(await diagnostics(board("secret"), go, fill)).toEqual([]);
  });

  it("a secret read back off any of the three is still one", async () => {
    const event = "event Reset { a: Acct id  secret h: string }";
    const emit = "operation go() { emit Reset { a: id, h: hash } }";
    const board = (last: string, more = "") => `${event}
      projection B key: a { a: Acct id  ${last} last: string  on(r: Reset) { last := r.h } } ${more}`;
    expect(await codes(board(""), emit)).toEqual(["loom.mask-flow"]);
    expect(await codes(board("secret"), emit)).toEqual([]);
    const off =
      "query Q { a: Acct id }  queryHandler Q(q: Q): string { let b = B.get(q.a)  return b.last }";
    expect(await codes(board("secret", off), emit)).toEqual(["loom.mask-flow"]);
    const over = "projection R { h: string  from B as b  select h = b.last }";
    expect(await codes(board("secret", over), emit)).toEqual(["loom.mask-flow"]);
    const flow = (
      more: string,
    ) => `${event} workflow W { a: Acct id  secret seen: string = ""  n: int = 0
      create(r: Reset) by r.a { seen := r.h } } ${more}`;
    expect(await codes(flow(""), emit)).toEqual([]);
    const rows = "projection R { h: string  from W as w  select h = w.seen }";
    expect(await codes(flow(rows), emit)).toEqual(["loom.mask-flow"]);
  });

  it.each([
    [
      "a part's `derived`",
      "entity Slip { secret pin: string  derived d: int = pin.length }",
      "Slip.d",
    ],
    ["a value object's `derived`", "", "Lock.d"],
  ])("%s is served with its owner", async (_, part, named) => {
    const [hit] = await diagnostics(
      part ? "" : "valueObject Lock { secret pin: string  derived d: int = pin.length }",
      part && `contains slips: Slip[]  ${part}`,
    );
    expect(hit?.message).toContain(`'${named}' is served`);
  });

  it("a rule of a called operation that names its argument", async () => {
    const op = `operation use(p: string) { precondition fits: p != name }`;
    const hits = await diagnostics(
      "command Go { a: Acct id }  commandHandler Go(cmd: Go) { let e = Acct.get(cmd.a)  e.use(e.hash) }",
      op,
    );
    expect(hits.map((d) => d.message)).toEqual([
      diagMessage("loom.mask-flow#secret-echoed", { unit: "Go", via: "Acct.hash" }),
    ]);
  });

  it("an event-sourced secret filled from an event its stream answers", async () => {
    const pact = (value: string, kept = "") => `event Signed { pact: Pact id  ${kept} code: string }
      aggregate Pact persistedAs: eventLog {
        secret code: string
        create(code: string) { emit Signed { pact: id, code: code } }
        apply(e: Signed) { code := ${value} }
      }`;
    const hits = await diagnostics(pact("e.code"));
    expect(hits.map((d) => d.code)).toContain("loom.mask-flow");
    expect(hits.some((d) => d.message.includes("filled from 'Signed.code'"))).toBe(true);
    const accepted = await codes(pact("exposed(e.code)"));
    expect(accepted).toContain("loom.mask-exposed");
    expect(accepted).not.toContain("loom.mask-flow");
    expect(await codes(pact("e.code", "secret"))).not.toContain("loom.mask-flow");
  });

  it("a migration that copies one, unless into another secret", async () => {
    const copy = (to: string) => `migration "add" { Acct.${to} := hash }`;
    const [hit] = await diagnostics("", "", copy("name"));
    expect(hit?.message).toContain("'migration/add' passes a value computed from the `secret`");
    expect(await diagnostics("", "", copy("old"))).toEqual([]);
  });

  it("a sort has no way out", async () => {
    const [hit] = await diagnostics(
      `retrieval C(n: string) of Acct { where name == n  sort: [hash asc] }`,
    );
    expect(hit?.message).toContain("sorts rows by the `secret` field 'Acct.hash'");
  });

  it("no `requires` clears one", async () => {
    const op = "operation go(): string requires currentUser.role == hr { return hash }";
    expect(await codes("", op)).toContain("loom.mask-flow");
  });
});

describe("what a `secret` may be used for without a word", () => {
  it.each([
    ["another secret field", "", "operation go() { old := hash }"],
    ["a rule", "", "operation go(p: string) { precondition matches: hash == p  tries := 0 }"],
    [
      "the choice of a declared error",
      "error Wrong { why: string } " +
        Q(`if e.hash != q.p { fail Wrong { why: "no" } }  return e.name`, "string or Wrong"),
      "",
    ],
    ["an invariant", "", "invariant longEnough: hash.length > 3"],
    ["a function no read serves", "", "function size(): int = hash.length"],
    ["the caller's own input", "", "operation go(p: string) { hash := p }"],
    ["an `internal` field, computed from and served", "", "derived rank: int = seed * 2"],
    [
      "a value object's secret, filled and kept",
      "",
      "operation go() { key := Key { label: name, raw: hash } }",
    ],
    ["the row itself", Q("return e", "Acct"), ""],
    ["a filter on another field", "criterion C(n: string) of Acct = name == n", ""],
  ])("%s", async (_, context, members) => {
    expect(await codes(context, members)).toEqual([]);
  });

  it("a value object built from a secret does not launder it", async () => {
    const op = "operation go(): string { let k = Key { label: name, raw: hash }  return k.raw }";
    const [hit] = await diagnostics("", op);
    expect(hit?.message).toContain("'Key.raw'");
  });
});
