// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md).
// What a query-time projection may read of a `mask unless` member
// (`src/ir/plan/projection-mask-reads.ts`).  A refused model emits nothing, so
// no booted tier can carry the refusals; the redaction of a join is asserted by
// the corpus fixture `sibling-read-policy`.

import { describe, expect, it } from "vitest";
import { gatheredRead } from "../../src/ir/plan/gathered-read.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const MASK = "mask unless currentUser.role == hr";

const model = (projection: string, members: string) => `system S {
  roles { hr staff }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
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
      projection Board keyed by who {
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

describe("the `from` source", () => {
  it.each([
    ["a function that reads a masked field", from("e.fee()"), "pay Emp"],
    ["a choice made on one", from('e.pay > 9 ? "a" : "b"', "string"), "pay Emp"],
    ["a contained part's masked field", from("e.slips.sum(s => s.cost)"), "Slip.cost Emp"],
    [
      "its own field beside a join of itself",
      from("e.pay", "int", "join Emp as m on e.mentor"),
      "pay Emp",
    ],
  ])("is refused when the projection reads %s", async (_, projection, named) => {
    expect((await hits(projection)).map((h) => h.split(" ").slice(0, 3).join(" "))).toEqual([
      `loom.mask-flow ${named}`,
    ]);
  });

  it("is admitted when a contained part's mask is not read", async () => {
    expect(await hits(from("e.name", "string"))).toEqual([]);
  });

  it("is refused when it is a folded projection's masked column", async () => {
    const start = "projection R { a: int  from Board as b  select a = b.start }";
    expect((await hits(start))[0]).toContain("loom.mask-flow start Board");
    expect(await hits("projection R { a: Emp id  from Board as b  select a = b.who }")).toEqual([]);
  });
});

describe("a joined aggregate", () => {
  it("is admitted when its own masked members are read: the join redacts them", async () => {
    for (const select of ["e.pay", "e.twice", "e.fee()", "e.costs()"]) {
      expect(await hits(join(select))).toEqual([]);
    }
  });

  it("is refused when a contained part's masked field is read", async () => {
    expect((await hits(join("e.slips.sum(s => s.cost)")))[0]).toContain("loom.mask-flow Slip.cost");
    expect(await hits(join("e.name", "string"))).toEqual([]);
  });

  it("is refused when its capability filter compares a masked field", async () => {
    const members = "filter this.pay > 10";
    expect((await hits(join("e.name", "string"), { members }))[0]).toContain("loom.mask-flow pay");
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
