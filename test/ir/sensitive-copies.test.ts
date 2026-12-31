// Gate for D-SENSITIVE-INSPECT-ONLY (docs/decisions).
//
// `loom.sensitive-copy-untagged` — the tag follows a copied value: a field that
// takes a `sensitive(…)` value, or one computed from it, declares the tag
// (docs/language-reference/03-domain-modeling.md, "A value computed from a
// sensitive field").

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.sensitive-copy-untagged";

interface Model {
  members?: string;
  ctx?: string;
  other?: string;
  route?: string;
  after?: string;
}

const src = ({ members, ctx, other, route, after }: Model): string => `
system S {
  roles { hr }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    sensitivity { pii, phi }
    context C has handlers {
      published valueObject Plain { t: string }
      published valueObject Tagged { t: string sensitive(pii)  derived short: string = t }
      aggregate P is optimisticallyConcurrent has crud {
        name: string
        internal ssn: string? sensitive(pii)
        ${members ?? ""}
      }
      aggregate O is optimisticallyConcurrent has crud {
        label: string
        p: P id?
        operation put(v: string) { label := v }
      }
      ${ctx ?? ""}
    }
    context Far has handlers {
      aggregate Copy is optimisticallyConcurrent has crud { label: string }
      ${other ?? ""}
    }
  }
  api A has routes(of: D) { ${route ?? ""} }
  storage pg { type: postgres }
  resource c { for: C, kind: state, use: pg }
  resource f { for: Far, kind: state, use: pg }
  deployable d { platform: node, contexts: [C, Far], resources: [c, f], serves: A, port: 3000, auth: required }
}
language Domain {
  term P { plural: Ps }  term O { plural: Os }  term T { plural: Ts }  term W { plural: Ws }
  term Copy { plural: Copies }
}
${after ?? ""}`;

async function judged(m: Model) {
  const { model, errors } = await parseString(src(m));
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}
const copies = async (m: Model): Promise<string[]> =>
  (await judged(m)).filter((d) => d.code === CODE).map((d) => d.message);

/** An operation that stores `value` in a field `n` of type `type`. */
const store = (value: string, type = "string?", more = ""): Model => ({
  members: `internal n: ${type}${type.endsWith("?") ? "" : type === "bool" ? " = false" : ' = "a"'}
        ${more}
        operation cp() { n := ${value} }`,
});
const PEEK = "domainService Peek { operation take(x: P): string? { return x.ssn } }";
const POST = { route: 'route POST "/g" send C.G' };

/** An operation that stores `value`, asked of the parts `lines` and the list `codes`. */
const ofLines = (value: string, type = "int"): Model => ({
  members: `contains lines: Line[]
        entity Line { t: string  k: int  internal s: string? sensitive(pii) }
        codes: string[]
        internal n: ${type}?
        operation cp() { n := ${value} }`,
});
const PICKED = 'lines.where(l => l.s == "a")';

/** A command the workflow of an event sends on, whose handler stores `value` of it. */
const relayed = (fields: string, value: string, given: string): Model => ({
  members: 'operation cp() { emit E { p: id, v: ssn ?? "", u: name } }',
  ctx: `event E { p: P id  u: string  internal v: string sensitive(pii) }
      workflow W { p: P id  create(e: E) by e.p { send Far.Put { ${given} } } }`,
  other: `published command Put { ${fields} }
      commandHandler Put(c: Put): Copy id { let o = Copy.create(label: ${value})  return o.id }`,
});

/** An operation that stores `value`, of type `type`, made of the parts `lines`. */
const wrapped = (type: string, value: string): string => `contains lines: Line[]
        entity Line { t: string  internal s: string? sensitive(pii) }
        internal n: ${type}
        operation cp() { n := ${value} }`;
const inWrap = { ctx: "valueObject Wrap { xs: string[]  z: string }" };

/** A handler of `Far` that stores `value` of a command sent beside a tagged value. */
const nested = (value: string): Model => ({
  members: 'operation cp() { emit E { p: id, v: ssn ?? "", u: name } }',
  ctx: `event E { p: P id  u: string  internal v: string sensitive(pii) }
      published valueObject Two { a: string  b: string }
      workflow W { p: P id  create(e: E) by e.p { send Far.Put { t: Two { a: e.v, b: e.u } } } }`,
  other: `published command Put { t: C.Two }
      commandHandler Put(c: Put): Copy id { let o = Copy.create(label: ${value})  return o.id }`,
});

/** A handler that sends on what it picked by a tagged value, to one that stores `value`. */
const sentList = (value: string): Model => ({
  members: "contains lines: Line[]\n entity Line { t: string  internal s: string? sensitive(pii) }",
  ctx: `command G { p: P id  v: string sensitive(pii) }
      commandHandler G(c: G) { let x = P.get(c.p)
        send Far.Put { xs: x.lines.where(l => l.s == c.v).map(l => l.t), n: x.name } }`,
  other: `published command Put { xs: string[]  n: string }
      commandHandler Put(c: Put): Copy id { let o = Copy.create(label: ${value})  return o.id }`,
  ...POST,
});

/** A handler that reads rows into `r` and stores `value` in the field `n` of an `O`. */
const found = (read: string, value: string, type = "int", ctx = ""): Model => ({
  ctx: `criterion Of(s: string) of P = this.ssn == s
      criterion Mia() of P = this.ssn == "mia"
      criterion Named(s: string) of P = this.name == s
      aggregate T is optimisticallyConcurrent has crud { internal n: ${type}?  operation set(v: ${type}) { n := v } }
      projection Hits { name: string  from P as p  where p.ssn == "x"  select name = p.name }
      projection Taken { ssn: string? sensitive(pii)  from P as p  select ssn = p.ssn }
      ${ctx}
      command G { o: T id  v: string sensitive(pii)  w: string }
      commandHandler G(c: G) { ${read}  let o = T.get(c.o)  o.set(${value}) }`,
  ...POST,
});
const TALLY = `projection Tally(s: string) {
        name: string  n: int  from P as p  where p.name == s  group by p.name  select name = p.name, n = count()
      }`;
const HIT = "'T.n'";

describe(CODE, () => {
  it.each<[string, Model, string]>([
    ["an assignment", store("ssn"), "Add `sensitive(pii)` to 'P.n'."],
    ["a comparison", store('ssn == "x"', "bool"), "Add `sensitive(pii)` to 'P.n'."],
    ["a choice it decides", store('ssn == "x" ? "a" : "b"', "string"), "'P.n'"],
    [
      "a domain service that answers by it",
      {
        ...store("Peek.of(this)", "string"),
        ctx: `domainService Peek { operation of(x: P): string { if x.ssn == "x" { return "a" }  return "b" } }`,
      },
      "'P.n'",
    ],
    [
      "a `let` and a function",
      {
        members: `internal n: string?
        function f(x: string): string = x + "a"
        operation cp() { let a = ssn ?? ""  n := f(a) }`,
      },
      "'P.n'",
    ],
    [
      "the parameter of a private operation",
      {
        members: `internal n: string?
        private operation put(v: string) { n := v }
        operation cp() { put(ssn ?? "") }`,
      },
      "'P.n'",
    ],
    ["another kind of tag", store("ssn", "string? sensitive(phi)"), "sensitive(phi, pii)"],
    [
      "a list",
      { members: 'internal xs: string[] = []\n operation cp() { xs += ssn ?? "" }' },
      "'P.xs'",
    ],
    [
      "a contained part",
      {
        members: `contains lines: Line[]
        entity Line { t: string }
        operation cp() { lines += Line { t: ssn ?? "" } }`,
      },
      "Add `sensitive(pii)` to '",
    ],
    ["a value object without the tag", store('Plain { t: ssn ?? "" }', "Plain?"), "'P.n'"],
    [
      "a field read out of a value object",
      store("c.short", "string?", 'internal c: Tagged = Tagged { t: "a" }'),
      "'Tagged.t'",
    ],
    [
      "an event field",
      { members: 'operation cp() { emit E { v: ssn ?? "" } }', ctx: "event E { v: string }" },
      "'E.v'",
    ],
    [
      "a folded projection",
      {
        members: 'operation cp() { emit E { p: id, v: ssn ?? "" } }',
        ctx: `event E { p: P id  internal v: string sensitive(pii) }
      projection T key: p { p: P id  internal s: string?  on(e: E) by e.p { s := e.v } }`,
      },
      "from the `sensitive` field 'E.v' in 'T.s'",
    ],
    [
      "workflow state",
      {
        members: 'operation cp() { emit E { p: id, v: ssn ?? "" } }',
        ctx: `event E { p: P id  internal v: string sensitive(pii) }
      workflow W { p: P id  internal s: string?  create(e: E) by e.p { s := e.v } }`,
      },
      "'W.s'",
    ],
    ["a stamp", { members: "internal n: string?\n stamp onUpdate { n := ssn }" }, "'P.n'"],
    [
      "a projection column",
      { ctx: "projection V { s: string?  from P as p  select s = p.ssn }" },
      "from the `sensitive` field 'P.ssn' in 'V.s'",
    ],
    [
      "a projection column read through a join",
      { ctx: "projection V { s: string?  from O as o join P as p on o.p select s = p.ssn }" },
      "from the `sensitive` field 'P.ssn' in 'V.s'",
    ],
    ...["(p).ssn", "(1 > 2 ? p : p).ssn", "[p].map(x => x.ssn).first()", "Peek.take(p)"].flatMap(
      (value) =>
        [
          ["the source", "from P as p"],
          ["a join", "from O as o join P as p on o.p"],
        ].map(
          ([row, rows]) =>
            [
              `a projection column that reads ${row} as \`${value}\``,
              {
                ctx: `${PEEK}
      projection V { s: string?  ${rows}  select s = ${value} }`,
              },
              "from the `sensitive` field 'P.ssn' in 'V.s'",
            ] as [string, Model, string],
        ),
    ),
    ["a value a domain service reads", { ...store("Peek.take(this)"), ctx: PEEK }, "'P.n'"],
    [
      "a new row",
      {
        ctx: `command G { p: P id }
      commandHandler G(q: G): O id { let p = P.get(q.p)  let o = O.create(label: p.ssn ?? "")  return o.id }`,
        ...POST,
      },
      "'O.label'",
    ],
    [
      "a command's own tagged field",
      {
        ctx: `command G { o: O id  v: string sensitive(pii) }
      commandHandler G(c: G) { let o = O.get(c.o)  o.put(c.v) }`,
        ...POST,
      },
      "'G.v'",
    ],
    [
      "a command another context handles, two sends away",
      {
        members: 'operation cp() { emit E { p: id, v: ssn ?? "" } }',
        ctx: `event E { p: P id  internal v: string sensitive(pii) }
      workflow W { p: P id  create(e: E) by e.p { send Far.Put { v: e.v } } }`,
        other: `published command Put { v: string }
      commandHandler Put(c: Put): Copy id { let o = Copy.create(label: c.v)  return o.id }`,
      },
      "'Copy.label'",
    ],
    [
      "a command's field beside a clean one",
      relayed("v: string  u: string", "c.v", "v: e.v, u: e.u"),
      "'Copy.label'",
    ],
    ["how many parts a test of one picks", ofLines(`${PICKED}.count`), "'P.n'"],
    ["whether it picks any", ofLines(`${PICKED}.count > 0`, "bool"), "'P.n'"],
    ["whether there is a first", ofLines(`${PICKED}.firstOrNull() != null`, "bool"), "'P.n'"],
    ["a sum over them", ofLines(`${PICKED}.sum(l => 1)`), "'P.n'"],
    ["how many are left after another step", ofLines(`${PICKED}.take(3).count`), "'P.n'"],
    ["how many are left once mapped", ofLines(`${PICKED}.map(l => l.k).count`), "'P.n'"],
    [
      "how many parts a `let` holds",
      {
        members: `contains lines: Line[]
        entity Line { t: string  internal s: string? sensitive(pii) }
        internal n: int = 0
        operation cp() { let l = lines.where(l => l.s == ssn)  n := l.count }`,
      },
      "'P.n'",
    ],
    ["a field beside a clean one in a sent value object", nested("c.t.a"), "'Copy.label'"],
    ["how many a list sent on holds", sentList('c.xs.count > 0 ? "some" : "none"'), "'Copy.label'"],
    [
      "a list picked by one, stored whole",
      {
        members: `contains lines: Line[]
        entity Line { t: string  internal s: string? sensitive(pii) }
        internal n: string[]
        operation cp() { n := lines.where(l => l.s == ssn).map(l => l.t) }`,
      },
      "'P.n'",
    ],
    ["an item computed from one", ofLines('lines.map(l => l.s ?? "").first()', "string"), "'P.n'"],
    [
      "a sum over a projection",
      {
        members: "internal pay: int sensitive(pii) = 0",
        ctx: "projection V { n: int  from P as p  select n = sum(p.pay) }",
      },
      "'V.n'",
    ],
    ...[
      'lines.sortBy(l => l.s ?? "").count',
      'lines.map(l => l.s ?? "").count',
      'lines.map(l => l.s ?? "").distinct().count()',
      'lines.map(l => l.s ?? "").distinct.count',
      "lines.map(l => lines.where(x => x.s == ssn)).first().count",
      "lines.map(l => lines.where(x => x.s == ssn)).map(q => q.count).sum()",
      'lines.sortBy(l => l.s ?? "").take(1).where(l => l.t == name).count',
    ].map((value): [string, Model, string] => [`\`${value}\``, ofLines(value), "'P.n'"]),
    ...[
      "lines.map(l => lines.where(x => x.s == ssn).firstOrNull()).first() == null",
      'lines.sortBy(l => l.s ?? "").take(1).any(l => l.t == name)',
      'lines.sortBy(l => l.s ?? "").skip(1).any(l => l.t == name)',
    ].map((value): [string, Model, string] => [`\`${value}\``, ofLines(value, "bool"), "'P.n'"]),
    ...[
      'lines.sortBy(l => l.s ?? "").map(l => l.t)',
      "Wrap { xs: lines.where(l => l.s == ssn).map(l => l.t), z: name }.xs",
    ].map((value): [string, Model, string] => [
      `the list \`${value}\``,
      { ...inWrap, members: wrapped("string[]", value) },
      "'P.n'",
    ]),
    [
      "a picked list inside a value object",
      {
        ...inWrap,
        members: wrapped(
          "Wrap?",
          "Wrap { xs: lines.where(l => l.s == ssn).map(l => l.t), z: name }",
        ),
      },
      "'P.n'",
    ],
    [
      "a picked list inside a value object an event carries",
      {
        members: `contains lines: Line[]
        entity Line { t: string  internal s: string? sensitive(pii) }
        operation cp() { emit E { p: id, w: Wrap { xs: lines.where(l => l.s == ssn).map(l => l.t), z: name } } }`,
        ctx: `${inWrap.ctx}  event E { p: P id  internal w: Wrap }`,
      },
      "'E.w'",
    ],
    [
      "a field of one of two lists of value objects",
      {
        ctx: "valueObject Pair { a: string  b: string }",
        members: `contains lines: Line[]
        entity Line { t: string  internal two: Pair sensitive(pii) }
        internal n: string = "a"
        operation cp() { n := (name == "a" ? lines.map(l => Pair { a: l.t, b: l.t }) : lines.map(l => l.two)).first().a }`,
      },
      "'P.n'",
    ],
    ["how many items equal it", ofLines("codes.where(c => c == ssn).count"), "'P.n'"],
    [
      "a projection column that counts them",
      {
        members: "contains lines: Line[]\n entity Line { internal s: string? sensitive(pii) }",
        ctx: `projection V { n: int  from P as p  select n = p.${PICKED}.count }`,
      },
      "'V.n'",
    ],
    ["how many rows a read finds by one", found("let r = P.all(Of(c.v))", "r.count"), HIT],
    [
      "how many a read finds by one and a known value",
      found("let r = P.all(Mia())", "r.count"),
      HIT,
    ],
    ["whether it finds any", found("let r = P.all(Of(c.v))", "r.any(x => true)", "bool"), HIT],
    ["a sum over them", found("let r = P.all(Of(c.v))", "r.sum(x => 1)"), HIT],
    ["whether there is a row", found("let r = P.find(Of(c.v))", "r != null", "bool"), HIT],
    ["how many rows a filtered projection has", found("let r = Hits.all()", "r.count"), HIT],
    [
      "what a projection counts over the rows it finds by one",
      found("let r = Tally(c.v).all()", "r.first().n", "int", TALLY),
      HIT,
    ],
    ["whether a row exists", found("", "exists P as x where x.ssn == c.w", "bool"), HIT],
    [
      "a projection that counts what a test of one picks",
      { ctx: 'projection V { n: int  from P as p  where p.ssn == "x"  select n = count() }' },
      "'V.n'",
    ],
    [
      "an item that equals it",
      ofLines("codes.where(c => c == ssn).firstOrNull()", "string"),
      "'P.n'",
    ],
    [
      "a migration",
      { members: "internal n: string?", after: 'migration "m" { C.P.n := ssn }' },
      "'migration/m' stores",
    ],
  ])("refuses %s", async (_name, model, says) => {
    expect((await copies(model)).join("\n")).toContain(says);
  });

  it.each<[string, Model]>([
    ["a target with the tag", store("ssn", "string? sensitive(pii)")],
    ["a value object whose field has the tag", store('Tagged { t: ssn ?? "" }', "Tagged?")],
    ["a value object copied whole", store("c", "Tagged?", "internal c: Tagged?")],
    ["a value it was not computed from", store("name")],
    [
      "a write that a comparison with one decides",
      { members: 'internal n: bool = false\n operation cp() { if ssn == "x" { n := true } }' },
    ],
    [
      "what stands beside it in a row found by it",
      {
        ctx: `criterion Of(s: string) of P = this.ssn == s
      command G { o: O id  v: string sensitive(pii) }
      commandHandler G(c: G) { let p = P.find(Of(c.v))  let o = O.get(c.o)  if let q = p { o.put(q.name) } }`,
        ...POST,
      },
    ],
    [
      "what stands beside it in a part found by it",
      {
        members: `contains lines: Line[]
        entity Line { t: string  internal s: string? sensitive(pii) }
        internal n: string = "a"
        operation cp() { n := lines.where(l => l.s == ssn).first().t }`,
      },
    ],
    [
      "a command's field beside a tagged one",
      relayed("v: string sensitive(pii)  u: string", "c.u", "v: e.v, u: e.u"),
    ],
    [
      "a command's field left out beside a tagged one",
      relayed("v: string sensitive(pii)  u: string?", 'c.u ?? ""', "v: e.v"),
    ],
    [
      "a field of a picked part that a `let` holds",
      {
        members: `contains lines: Line[]
        entity Line { t: string  internal s: string? sensitive(pii) }
        internal n: string = "a"
        operation cp() { let l = lines.where(l => l.s == ssn).first()  n := l.t }`,
      },
    ],
    [
      "whether a clean test inside finds one",
      ofLines(
        "lines.map(l => lines.where(x => x.t == name).firstOrNull()).first() == null",
        "bool",
      ),
    ],
    ["how many parts a clean test picks", ofLines('lines.where(l => l.t == "a").count')],
    ["how many rows a clean read finds", found("let r = P.all(Named(c.w))", "r.count")],
    ["how many rows hold one", found("let r = Taken.all()", "r.count")],
    [
      "a field of a row a read finds by one",
      found("let r = P.all(Of(c.v))", "r.first().name", "string"),
    ],
    [
      "a column of a projection that filters by one",
      {
        ctx: 'projection V { name: string  from P as p  where p.ssn == "x"  select name = p.name }',
      },
    ],
    ["a clean field beside a list sent on", sentList("c.n")],
    ["the first of them, of a clean field", ofLines(`${PICKED}.map(l => l.t).first()`, "string")],
    ["what a client sends", { members: "operation reg(v: string) { ssn := v  name := v }" }],
    [
      "a count of parts that hold one",
      {
        members: `contains lines: Line[]
        entity Line { internal t: string? sensitive(pii) }
        internal n: int = 0
        operation cp() { n := lines.count }`,
      },
    ],
    [
      "the audit trail, which holds the row as it was",
      { ctx: "aggregate T is changeAudited has crud { internal s: string? sensitive(pii) }" },
    ],
  ])("accepts %s", async (_name, model) => {
    expect(await copies(model)).toEqual([]);
  });

  it("accepts one store written `exposed(…)`, with a warning", async () => {
    const ds = await judged(store("exposed(ssn)"));
    expect(ds.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
    expect(ds.map((d) => d.code)).toContain("loom.mask-exposed");
  });

  it("accepts a sum written `sum(exposed(…))`, with a warning", async () => {
    const ds = await judged({
      members: "internal pay: int sensitive(pii) = 0",
      ctx: "projection V { n: int  from P as p  select n = sum(exposed(p.pay)) }",
    });
    expect(ds.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
    expect(ds.map((d) => d.code)).toContain("loom.mask-exposed");
  });

  it("names the `where` for a column counted over what it picks", async () => {
    const counted = (field: string) =>
      judged({
        ctx: `projection V { n: int  from P as p  where ${field} == "x"  select n = count() }`,
      });
    const [refused] = (await counted("p.ssn")).filter((d) => d.code === CODE);
    expect(refused?.message).toContain("`exposed(…)` around the field in the `where`");
    const accepted = await counted("exposed(p.ssn)");
    expect(accepted.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  });

  it("tells of one store once, whatever the value carries", async () => {
    const m = relayed("v: string sensitive(phi)  u: string", "c.v", "v: exposed(e.v), u: e.u");
    expect(await copies(m)).toHaveLength(1);
    expect((await copies(relayed("v: string sensitive(pii)", "c.v", "v: e.v"))).length).toBe(1);
  });

  it("names who reads the target too, where a read serves it", async () => {
    const served = (type: string) =>
      copies({ members: `n: ${type}\n operation cp() { n := ssn }` });
    const both = "Add `sensitive(pii)` to 'P.n' and, since a read serves it, `mask unless";
    expect((await served("string?")).join()).toContain(both);
    const masked = (await served("string? mask unless currentUser.role == hr")).join();
    expect(masked).toContain("Add `sensitive(pii)` to 'P.n'.");
    const [column] = await copies({
      ctx: "projection V { n: string?  from P as p  select n = p.ssn }",
    });
    expect(column).toContain("to 'P.ssn', which the column follows");
  });

  it("names both ways out: the tag on the target, and `exposed(…)`", async () => {
    const [message] = await copies(store("ssn"));
    expect(message).toContain("Add `sensitive(pii)` to 'P.n'.");
    expect(message).toContain("`exposed(…)`");
  });

  it.each<[string, Model, string]>([
    ["an `exposed(…)` that accepts nothing", store("exposed(name)"), "loom.mask-exposed-nothing"],
    [
      "a served `provenanced` field, whose lineage lists the input",
      {
        members: `n: string? provenanced
        operation cp() { n := exposed(ssn) }`,
      },
      "loom.mask-flow",
    ],
  ])("still refuses %s", async (_name, model, code) => {
    const errors = (await judged(model)).filter((d) => d.severity === "error");
    expect(errors.map((d) => d.code)).toContain(code);
  });

  it("a target with the tag falls under the served rules", async () => {
    const codes = (
      await judged({ members: "n: string? sensitive(pii)\n operation cp() { n := ssn }" })
    )
      .filter((d) => d.severity === "error")
      .map((d) => d.code);
    expect(codes).toEqual(["loom.sensitive-served-unmasked"]);
  });

  it("a tagged column of a masked source field is redacted, and accepted", async () => {
    const ds = await judged({
      members: "dob: string? sensitive(pii) mask unless currentUser.role == hr",
      ctx: "projection V { s: string? sensitive(pii)  from P as p  select s = p.dob }",
    });
    expect(ds.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  });
});
