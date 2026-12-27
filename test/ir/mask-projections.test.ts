// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md).
// What a query-time projection may read of a `mask unless` member
// (`src/ir/plan/projection-mask-reads.ts`).  A refused model emits nothing, so
// no booted tier can carry the refusals; the answers are asserted by the corpus
// fixtures `projection-source-mask` and `sibling-read-policy`.

import { describe, expect, it } from "vitest";
import { gatheredRead } from "../../src/ir/plan/gathered-read.js";
import { loweredProjectionQuery } from "../../src/ir/types/lowered.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const MASK = "mask unless currentUser.role == hr";

const model = (projection: string, members: string) => `system S {
  roles { hr staff }
  user { id: string  role: string }
  subdomain M {
    context C has handlers {
      aggregate Desk has crud { name: string  boss: Emp id }
      aggregate Emp has crud {
        name: string
        pay: int ${MASK}
        mentor: Emp id
        contains slips: Slip[]
        entity Slip { label: string  cost: int ${MASK} }
        derived twice: int = pay * 2
        function initials(): string = name
        function fee(): int = pay + 1
        function costs(): int = slips.sum(s => s.cost)
        ${members}
      }
      event Hired { who: Emp id  start: int ${MASK} }
      projection Overview keyed by who {
        who: Emp id
        start: int ${MASK}
        on(h: Hired) { start := h.start }
      }
      ${projection}
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 8080, auth: required, serves: none }
}`;

async function read(projection: string, opts: { members?: string } = {}) {
  const src = model(projection, opts.members ?? "");
  const { model: ast, errors } = await parseString(src);
  expect(errors).toEqual([]);
  const loom = toLoomModel(ast);
  return {
    loom,
    found: validateLoomModel(loom).filter((d) => d.code?.startsWith("loom.mask-")),
  };
}

/** The code of every mask diagnostic, with the members it names. */
async function hits(projection: string, opts?: Parameters<typeof read>[1]): Promise<string[]> {
  return (await read(projection, opts)).found.map((d) => {
    const quoted = [...d.message.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    return `${d.code} ${d.code === "loom.mask-flow" ? quoted.slice(1, -1).join(" ") : quoted.join(" ")}`;
  });
}

const from = (select: string, type = "int", rest = "") =>
  `projection R { a: ${type}  from Emp as e ${rest}  select a = ${select} }`;
const join = (select: string, type = "int?") =>
  `projection R { a: ${type}  from Desk as d  join Emp as e on d.boss  select a = ${select} }`;

/** The row fields of `R` a mask nulls, and whether a mask gates its read. */
async function row(projection: string): Promise<{ nulled: string[]; gated: boolean }> {
  const { loom, found } = await read(projection);
  expect(found).toEqual([]);
  const r = loom.systems[0]!.subdomains[0]!.contexts[0]!.projections.find((p) => p.name === "R")!;
  return {
    nulled: (r.query?.rowMasks ?? []).map((m) => m.field),
    gated: r.query !== undefined && loweredProjectionQuery(r.query).requires !== undefined,
  };
}

const NULLED = { nulled: ["a"], gated: false };
const CLEAR = { nulled: [], gated: false };

describe("the `from` source", () => {
  it.each([
    ["a masked field", from("e.pay")],
    ["a derived over one", from("e.twice")],
    ["a function that reads one", from("e.fee()")],
    ["a choice made on one", from('e.pay > 9 ? "a" : "b"', "string")],
    ["an aggregation of one", from("sum(e.pay)")],
    ["a contained part's masked field", from("e.slips.sum(s => s.cost)")],
    ["its own field beside a join of itself", from("e.pay", "int", "join Emp as m on e.mentor")],
    [
      "a folded projection's masked column",
      "projection R { a: int  from Overview as b  select a = b.start }",
    ],
  ])("nulls a `select` of %s", async (_, projection) => {
    expect(await row(projection)).toEqual(NULLED);
  });

  it.each([
    ["an unmasked field", from("e.name", "string")],
    [
      "a folded projection's key",
      "projection R { a: Emp id  from Overview as b  select a = b.who }",
    ],
  ])("answers %s to everyone", async (_, projection) => {
    expect(await row(projection)).toEqual(CLEAR);
  });

  it("is gated by the mask when a `where` or a `group by` reads one", async () => {
    const gated = { nulled: [], gated: true };
    expect(await row(from("e.name", "string", "where e.pay > 9"))).toEqual(gated);
    // Whoever passes the gate sees the key.
    expect(await row(from("e.pay", "int", "group by e.pay"))).toEqual(gated);
  });

  it("nulls what is read through a join keyed by a masked field", async () => {
    const members = `boss: Emp id ${MASK}`;
    const { loom } = await read(from("m.name", "string", "join Emp as m on e.boss"), { members });
    const r = loom.systems[0]!.subdomains[0]!.contexts[0]!.projections.find((p) => p.name === "R")!;
    expect(r.query?.rowMasks?.map((m) => m.field)).toEqual(["a"]);
  });

  it("is refused where the rows are the source's own, or its filter compares the field", async () => {
    expect((await hits("projection R { name: string  from Emp as e }"))[0]).toMatch(
      /^loom\.mask-flow .*pay/,
    );
    const members = "filter this.pay > 10";
    expect((await hits(from("e.name", "string"), { members }))[0]).toMatch(
      /^loom\.mask-flow .*pay/,
    );
  });
});

describe("a query handler that reads a nulled field", () => {
  const total = (type: string) => `projection R { a: ${type}  from Emp as e  select a = sum(e.pay) }
    response Out { v: int? }
    query Q { }
    queryHandler Q(q: Q): Out { let t = R.get() return Out { v: t.a } }`;
  const refusals = async (type: string) => {
    const { loom } = await read(total(type));
    return validateLoomModel(loom).filter((d) => d.code === "loom.projection-select-optional");
  };

  it("must see it as optional", async () => {
    expect(await refusals("int")).toHaveLength(1);
    expect(await refusals("int?")).toEqual([]);
  });
});

describe("a row read as another principal", () => {
  // Nulled for the principal the block runs as, so its value still tells the
  // caller what the mask hides from them.
  const PAY = `select top = max(e.pay), n = count() }`;
  const system = (own: string, sibling: string) => `system S {
    roles { hr staff }
    user { id: string  role: string }
    user Payroll { role: hr }
    subdomain M {
      context C has handlers {
        aggregate Emp has crud { name: string  pay: int ${MASK} }
        projection T { top: int?  n: int  from Emp as e ${PAY}
        response Out { v: int? }
        error Denied { v: int? }
        ${own}
      }
      context D has handlers {
        projection T { top: int?  n: int  from C.Emp as e ${PAY}
        response SiblingOut { v: int? }
        error SiblingDenied { v: int? }
        ${sibling}
      }
    }
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    deployable api { platform: node, contexts: [C, D], dataSources: [st], port: 8080, auth: required, serves: none }
  }`;
  const handler = (field: string, out: string, denied: string, gate = "") =>
    `query Q { }  queryHandler Q(q: Q): ${out} or ${denied} ${gate} {
      let t = T.get()
      with currentUser = Payroll { let u = T.get()  if u.n > 0 { fail ${denied} { v: u.${field} } } }
      return ${out} { v: t.top }
    }`;
  const refused = async (src: string) => {
    const { model: ast, errors } = await parseString(src);
    expect(errors).toEqual([]);
    return validateLoomModel(toLoomModel(ast))
      .filter((d) => d.code === "loom.mask-flow")
      .map((d) => d.source);
  };
  const own = (field: string, gate?: string) => system(handler(field, "Out", "Denied", gate), "");

  it("keeps its mask on the way to the caller", async () => {
    expect(await refused(own("top"))).toEqual(["C/Q"]);
  });

  it("keeps it where the masked aggregate is a sibling context's", async () => {
    const sibling = system("", handler("top", "SiblingOut", "SiblingDenied"));
    expect(await refused(sibling)).toEqual(["D/Q"]);
  });

  // Another rule refuses the read here too (`loom.projection-read-unpaged`), so
  // this holds the mask flow on its own.
  it("keeps the mask of a field read through a join", async () => {
    const joined = (field: string) =>
      system(
        `aggregate Desk has crud { name: string  boss: Emp id }
        projection J { n: string  pay: int?  from Desk as d  join Emp as e on d.boss  select n = d.name, pay = e.pay }
        query Q { }
        queryHandler Q(q: Q): Out or Denied {
          with currentUser = Payroll { let rs = J.all()  for r in rs { if r.n == "" { fail Denied { v: r.${field} } } } }
          return Out { v: 1 }
        }`,
        "",
      );
    expect(await refused(joined("pay"))).toEqual(["C/Q"]);
    expect(await refused(joined("n.length"))).toEqual([]);
  });

  it("is never a projection another context declares: a handler cannot name one", async () => {
    const src = system("", handler("top", "SiblingOut", "SiblingDenied")).replace(
      /projection T \{ top: int\? {2}n: int {2}from C\.Emp.*\}/,
      "",
    );
    const { model: ast } = await parseString(src);
    const codes = validateLoomModel(toLoomModel(ast)).map((d) => d.code);
    expect(codes).toContain("loom.handler-unknown-name");
  });

  it("answers its unmasked fields, and a masked one to a caller held to the mask", async () => {
    expect(await refused(own("n"))).toEqual([]);
    expect(await refused(own("top", "requires currentUser.role == hr"))).toEqual([]);
  });
});

describe("a joined aggregate", () => {
  it("is admitted when its own masked members are read: the join redacts them", async () => {
    for (const select of ["e.pay", "e.twice", "e.fee()", "e.costs()"]) {
      expect(await hits(join(select))).toEqual([]);
    }
  });

  it("nulls a `select` of a contained part's masked field", async () => {
    expect(await row(join("e.slips.sum(s => s.cost)"))).toEqual(NULLED);
    expect(await row(join("e.name", "string"))).toEqual(CLEAR);
  });

  it("is refused when its capability filter compares a masked field", async () => {
    const members = "filter this.pay > 10";
    expect((await hits(join("e.name", "string"), { members }))[0]).toMatch(
      /^loom\.mask-flow .*pay/,
    );
  });

  it("masks the functions that read a masked member, and no other", async () => {
    const { loom } = await read(join("e.pay"));
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const r = ctx.projections.find((p) => p.name === "R")!;
    const emp = gatheredRead(r, ctx, { contexts: [ctx] }).find((s) => s.role === "join")!;
    expect(emp.masks.map((m) => `${m.name}${m.call ? "()" : ""}`).sort()).toEqual([
      "costs()",
      "fee()",
      "pay",
      "twice",
    ]);
  });
});

describe("`exposed(…)` in a projection", () => {
  it.each([
    ["a select", from("exposed(e.pay)")],
    ["an aggregation argument", from("sum(exposed(e.pay))")],
    ["a part read through a join", join("exposed(e.slips.sum(s => s.cost))")],
  ])("accepts %s, with a warning", async (_, projection) => {
    const found = await hits(projection);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^loom\.mask-exposed (pay|Slip\.cost)$/);
  });

  it.each([
    ["nothing masked is inside", from("exposed(e.name)", "string")],
    ["the join redacts the value already", join("exposed(e.pay)")],
  ])("is refused where %s", async (_, projection) => {
    expect((await hits(projection)).map((h) => h.trim())).toEqual(["loom.mask-exposed-nothing"]);
  });
});
