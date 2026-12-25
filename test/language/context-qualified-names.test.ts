// `Context.Name` names a declaration of another context in a type, an `X id`,
// a projection's `from` and `join`, and an event subscription.  It resolves to
// the same declaration as the bare name does, so the model lowers to the same
// IR either way.  Inside a context, the bare name of another context's
// declaration is refused.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { parseString, parseValid } from "../_helpers/parse.js";

const model = (q: (ctx: string) => string) => `
system S {
  subdomain Sales {
    context Customers has handlers {
      aggregate Customer is optimisticallyConcurrent, has crud { name: string  tier: Tier }
      published enum Tier { Gold, Silver }
      published valueObject Addr { city: string }
      published event CustomerJoined { customer: Customer id }
    }
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        customer: ${q("Customers")}Customer id
        tier: ${q("Customers")}Tier
        shipTo: ${q("Customers")}Addr
        total: int
      }
      projection OrdersWithName {
        total: int
        name: string
        from Order as o
        join ${q("Customers")}Customer as c on o.customer
        select total = o.total, name = c.name
      }
      projection Joins keyed by customer {
        customer: ${q("Customers")}Customer id
        n: int
        on(e: ${q("Customers")}CustomerJoined) { customer := e.customer  n := n + 1 }
      }
      workflow welcome {
        on(e: ${q("Customers")}CustomerJoined) { }
      }
    }
    context Reports has handlers {
      projection Names {
        n: int
        from ${q("Customers")}Customer as c
        select n = count()
      }
    }
  }
  storage pg { type: postgres }
  resource cs { for: Customers, kind: state, use: pg }
  resource os { for: Orders, kind: state, use: pg }
  deployable d { platform: node, contexts: [Customers, Orders, Reports], dataSources: [cs, os], port: 4000, serves: none
}
}`;

const BARE = model(() => "");
const QUALIFIED = model((c) => `${c}.`);

/** The lowered IR with source positions dropped.  The bare spelling is
 *  refused (`loom.foreign-name-unqualified`) but still links, so it lowers
 *  unvalidated. */
async function ir(src: string, validate = true): Promise<unknown> {
  const m = validate ? await parseValid(src) : (await parseString(src, { validate: false })).model;
  const lowered = enrichLoomModel(lowerModel(m));
  return JSON.parse(
    JSON.stringify(lowered, (k, v) =>
      k === "origin" || k === "span" || k === "loc" ? undefined : v,
    ),
  );
}

describe("context-qualified names", () => {
  it("parses and links in every qualifiable position", async () => {
    const { errors } = await parseString(QUALIFIED);
    expect(errors).toEqual([]);
  });

  it("lowers to the same IR as the bare spelling", async () => {
    expect(await ir(QUALIFIED)).toEqual(await ir(BARE, false));
  });

  it("prints back as written", async () => {
    const { model: m } = await parseString(QUALIFIED, { validate: false });
    const printed = printStructural(m.members[0]!);
    for (const spelling of [
      "customer: Customers.Customer id",
      "tier: Customers.Tier",
      "join Customers.Customer as c",
      "from Customers.Customer as c",
      "on(e: Customers.CustomerJoined)",
    ])
      expect(printed).toContain(spelling);
  });

  it("refuses a qualifier naming a context that does not declare the name", async () => {
    const { errors } = await parseString(
      BARE.replace(
        "customer: Customer id\n        tier",
        "customer: Orders.Customer id\n        tier",
      ),
    );
    expect(errors.join("\n")).toContain("Orders.Customer");
  });
});

describe("loom.foreign-name-unqualified", () => {
  const codes = async (src: string) =>
    (await parseString(src)).diagnostics
      .filter((d) => d.code === "loom.foreign-name-unqualified")
      .map((d) => `${d.range.start.line + 1}:${d.range.start.character + 1} ${d.message}`);

  it("refuses a bare foreign name in every qualifiable position", async () => {
    const found = await codes(BARE);
    // field type, enum, value object, join, fold, workflow subscription, fold key type, from
    expect(found).toHaveLength(8);
    expect(found[0]).toContain(
      "'Customer' is declared in context 'Customers', not in 'Orders'. Name it 'Customers.Customer'.",
    );
  });

  it("admits the qualified spelling, the enclosing context, the shared kernel and system level", async () => {
    expect(await codes(QUALIFIED)).toEqual([]);
    const kernel = QUALIFIED.replace(
      "system S {",
      "valueObject Kernel { v: int }\nsystem S {",
    ).replace("total: int\n      }", "total: int\n        k: Kernel\n      }");
    expect(await codes(kernel)).toEqual([]);
  });
});

describe("loom.foreign-name-clash", () => {
  const clashes = async (local: string, kind = "valueObject Kind { n: int }") =>
    (
      await parseString(`system S { subdomain D {
        context A { ${kind.startsWith("aggregate") ? "" : "published "}${kind} }
        context B { published enum Kind { x } }
        context C { ${local} }
      } }`)
    ).diagnostics
      .filter((d) => d.code === "loom.foreign-name-clash")
      .map((d) => String(d.message));

  it.each([
    ["value object", "valueObject Kind { s: string }"],
    ["enum", "enum Kind { a }"],
    ["event", "event Kind { n: int }"],
    ["aggregate", "aggregate Kind { n: int }"],
    ["payload", "payload Kind { n: int }"],
    ["workflow", "workflow Kind { create(n: int) { let x = n } }"],
    ["entity part", "aggregate Host { contains ks: Kind[]  entity Kind { n: int } }"],
  ])("refuses a foreign type beside a local %s of its name", async (_, decl) => {
    const found = await clashes(`${decl}  aggregate Use { k: A.Kind }`);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(
      "Context 'C' declares its own 'Kind' and also uses the type 'A.Kind'",
    );
  });

  it("refuses two foreign types of one name", async () => {
    const found = await clashes("aggregate Use { k: A.Kind  l: B.Kind }");
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("uses both the type 'A.Kind' and the type 'B.Kind'");
  });

  it("refuses a foreign id beside a local aggregate of its name", async () => {
    const found = await clashes("aggregate Kind { u: A.Kind id }", "aggregate Kind { n: int }");
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("also refers to 'A.Kind id'");
    expect(
      await clashes("enum Kind { a }  aggregate Use { u: A.Kind id }", "aggregate Kind { n: int }"),
    ).toEqual([]);
  });

  it("admits one foreign type used twice, and a local name that is no type", async () => {
    expect(
      await clashes(`aggregate Use { k: A.Kind  l: A.Kind  n: int }
        criterion Kind of Use = n > 0`),
    ).toEqual([]);
  });
});

// A bare name means the declaration of the enclosing context, whatever another
// context declares under the same name: each case is a context that validates
// alone, placed after a sibling that declares `Thing` as something else.  It
// must still validate, and lower to the same IR.
describe("an unqualified name means the local declaration first", () => {
  const sibling: Record<string, string> = {
    enum: "enum Thing { sm }",
    valueObject: "valueObject Thing { sm: int }",
    event: "event Thing { sm: int }",
    aggregate: "aggregate Thing has crud { sm: int }",
    workflow: "workflow Thing { create(sm: int) { } }",
    projection: `event Ev { k: Src id }
      aggregate Src has crud { n: int }
      projection Thing keyed by k { k: Src id  sm: int  on(e: Ev) { sm := 1 } }`,
    criterion: `aggregate Held { h: int }
      criterion Thing(x: int) of Held = this.h > x`,
    domainService: "domainService Thing { operation sm(x: int): int { return x } }",
  };

  const cases: [string, string, string[]][] = [
    [
      "a value object constructor and factory",
      `valueObject Thing { lm: int }
       aggregate Use has crud { n: int
         operation op() { let t = Thing.create(lm: 1)  let u = Thing { lm: 2 }  n := t.lm + u.lm } }`,
      ["enum", "aggregate", "criterion", "domainService", "projection"],
    ],
    [
      "an aggregate factory, list read, id type and projection source",
      `aggregate Thing has crud { lm: int }
       aggregate Use has crud { ref: Thing id }
       projection Pr { total: int  from Thing  select total = sum(lm) }
       workflow Wf { create(k: int) {
         let t = Thing.create(lm: k)  let z: int = t.lm
         for x in Thing.all() { let y: int = x.lm } } }`,
      ["valueObject", "enum", "workflow", "projection", "criterion"],
    ],
    [
      "an event in a subscription, a starter and an emit",
      `event Thing { lm: int }
       aggregate Use has crud { n: int  operation op() { emit Thing { lm: n } } }
       workflow Wf { k: int  create(e: Thing) by e.lm { let z: int = e.lm }
         on(e: Thing) by e.lm { let z: int = e.lm } }`,
      ["event", "valueObject", "enum", "aggregate", "projection"],
    ],
    [
      "an enum value",
      `enum Thing { lm }
       aggregate Use has crud { f: Thing  operation op() { precondition f == Thing.lm } }`,
      ["valueObject", "criterion", "projection"],
    ],
    [
      "a projection read",
      `event Seen { k: Feed id }
       aggregate Feed has crud { n: int }
       projection Thing keyed by k { k: Feed id  lm: int  on(e: Seen) { lm := 1 } }
       query L1 { }
       queryHandler L1(q: L1): Thing[] { let r = Thing.all()  return r }`,
      ["aggregate", "workflow"],
    ],
    [
      "a domain service call",
      `domainService Thing { operation lm(x: int): int { return x } }
       aggregate Use has crud { n: int  operation op() { n := Thing.lm(1) } }`,
      ["valueObject", "enum", "criterion"],
    ],
  ];

  const system = (...contexts: string[]) => `system S { subdomain D { ${contexts.join("\n")} } }`;

  const localIr = async (src: string): Promise<unknown> => {
    const { model: m, errors } = await parseString(src);
    expect(errors).toEqual([]);
    const lowered = enrichLoomModel(lowerModel(m));
    const local = lowered.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === "L")!;
    return JSON.parse(
      JSON.stringify(local, (k, v) =>
        // the sibling's published surface travels on the context by design
        k === "origin" || k === "span" || k === "loc" || k.startsWith("sibling") ? undefined : v,
      ),
    );
  };

  for (const [label, local, siblings] of cases) {
    it(label, async () => {
      const L = `context L { ${local} }`;
      const alone = await localIr(system(L));
      for (const kind of siblings) {
        const P = `context P { ${sibling[kind]} }`;
        expect(await localIr(system(P, L)), `sibling ${kind}`).toEqual(alone);
      }
    });
  }

  it("a local event as a field type is refused as an event, not resolved elsewhere", async () => {
    const { errors } = await parseString(
      system(
        `context P { ${sibling.valueObject} }`,
        `context L { event Thing { lm: int }  aggregate Use { f: Thing } }`,
      ),
    );
    expect(errors.join("\n")).toContain("'Thing' is an event, a transport record");
  });

  // The qualified spelling links to the foreign event, past the local one (its
  // field `sm` types), and the subscription is then refused for the shared name.
  it("`Context.Event` reaches another context's event past a local one of that name", async () => {
    const { diagnostics } = await parseString(
      system(
        "context P { published event Thing { sm: int } }",
        `context L { event Thing { lm: int }
           workflow Wf { k: int  create(e: P.Thing) by e.sm { let z: int = e.sm } } }`,
      ),
    );
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => d.code)).toEqual([
      "loom.foreign-name-clash",
    ]);
  });
});

// The rule is one predicate (`src/language/local-decl.ts`).  A by-name lookup
// in lowering that reaches past the body's own context must ask it first.
describe("by-name lookups that leave the context", () => {
  it("each asks what the context declares", () => {
    const src = readFileSync(new URL("../../src/ir/lower/lower-types.ts", import.meta.url), "utf8");
    const lookups = src
      .split(/\n(?=export function )/)
      .filter((f) => /^export function find\w+ByName\(env: Env/.test(f))
      .map((f) => f.slice(0, f.indexOf("\n}\n")));
    const leaving = lookups.filter((f) =>
      /ambientDeclIndex\.|findRootNode|streamAllContents|systemEvents\(/.test(f),
    );
    expect(leaving.length).toBeGreaterThanOrEqual(6);
    for (const f of leaving) {
      expect(f, f.split("(")[0]).toContain("declaresLocally(env, name)");
    }
  });
});

// A subscription is matched by the event's bare name, so one subscriber cannot
// hold two events of a name.
describe("loom.foreign-name-clash on a subscription", () => {
  const event = "published event Accepted { n: int }";
  const clashes = async (body: string, ui = "") =>
    (
      await parseString(`system S { subdomain D {
        context P { ${event} }
        context F { ${event} }
        context W { ${body} }
      } ${ui} }`)
    ).diagnostics
      .filter((d) => d.code === "loom.foreign-name-clash")
      .map((d) => String(d.message));
  const create = (ev: string) => `workflow C { k: int  create(e: ${ev}) by e.n { } }`;
  const on = (ev: string) => `workflow R { k: int  on(e: ${ev}) by e.n { } }`;
  const fold = (ev: string) =>
    `aggregate Log has crud { } projection V keyed by ref { ref: Log id  on(e: ${ev}) { } }`;
  const forms = [
    ["on(e: …)", on],
    ["an event-triggered create", create],
    ["a projection fold", fold],
  ] as const;

  it.each(forms)("refuses a foreign event beside a local one of its name: %s", async (_, sub) => {
    const found = await clashes(`event Accepted { n: int }  ${sub("P.Accepted")}`);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(
      "Context 'W' declares its own event 'Accepted' and also subscribes to 'P.Accepted'",
    );
  });

  it.each(forms)("refuses two contexts' events of one name: %s", async (_, sub) => {
    const found = await clashes(`${on("P.Accepted").replace("R", "First")}  ${sub("F.Accepted")}`);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("subscribes to both 'P.Accepted' and 'F.Accepted'");
  });

  it("admits one event subscribed many times, and a local one subscribed", async () => {
    expect(await clashes(`${on("P.Accepted")} ${create("P.Accepted")}`)).toEqual([]);
    expect(await clashes(`event Accepted { n: int }  ${on("Accepted")}`)).toEqual([]);
    expect(await clashes("event Accepted { n: int }")).toEqual([]);
  });

  it("refuses a ui that listens to two events of one name", async () => {
    const listen = (...evs: string[]) =>
      `ui U { ${evs.map((e) => `on ${e}(e) { toast("x") }`).join("  ")} }`;
    const found = await clashes("", listen("P.Accepted", "F.Accepted"));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("ui 'U' listens to both 'P.Accepted' and 'F.Accepted'");
    expect(await clashes("", listen("P.Accepted", "P.Accepted"))).toEqual([]);
  });
});

// A deployable has one dispatcher over everything it hosts.
describe("loom.foreign-name-clash across the contexts a deployable hosts", () => {
  const event = "published event Accepted { n: int }";
  const sub = (ev: string) => `workflow R { k: int  on(e: ${ev}) by e.n { } }`;
  const clashes = async (v: string, w: string, x = "", hosts = "V, W, X") =>
    (
      await parseString(`system S { subdomain D {
        context P { ${event} }
        context F { ${event} }
        context V { ${v} }
        context W { ${w} }
        context X { ${x} }
      }
      storage pg { type: postgres }
      deployable d { platform: node, contexts: [${hosts}], port: 3000 } }`)
    ).diagnostics
      .filter((d) => d.code === "loom.foreign-name-clash")
      .map((d) => String(d.message));

  it("refuses a hosted context's own event of the listened name", async () => {
    const found = await clashes("event Accepted { n: int }", sub("P.Accepted"));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("hosts 'W', which listens to 'P.Accepted'");
    expect(found[0]).toContain("'V.Accepted'");
  });

  it("refuses two hosted contexts listening to two events of one name", async () => {
    const found = await clashes(sub("P.Accepted"), sub("F.Accepted"));
    expect(found).toHaveLength(1);
  });

  it("admits the two apart on separate deployables, and one event listened twice", async () => {
    expect(await clashes("event Accepted { n: int }", sub("P.Accepted"), "", "W")).toEqual([]);
    expect(await clashes(sub("P.Accepted"), sub("P.Accepted"))).toEqual([]);
    expect(await clashes("event Accepted { n: int }", "")).toEqual([]);
  });
});
