// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md).
// A member of a row counts the same in every spelling and off every row a
// projection gathers (`projectionReads`, `src/ir/enrich/projection-read-masks.ts`).
// Each spelling is tried on each kind of member and each row.  The refusals emit
// nothing, so no booted tier can carry them; the corpus fixture
// `projection-source-mask` boots the answers.

import { describe, expect, it } from "vitest";
import { declaredResponseFor } from "../../src/ir/util/declared-response.js";
import { type RowRead, rowReads } from "../../src/ir/util/join-read.js";
import { fieldMask } from "../../src/ir/util/mask-of.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const MASK = "mask unless currentUser.role == hr";

/** What is read, with its type, and what it is to the reader. */
const MEMBERS = {
  "a plain field": ["int", (r: string) => `${r}.size`, "clear"],
  "a masked field": ["int", (r: string) => `${r}.pay`, "masked"],
  "a `derived` over one": ["int", (r: string) => `${r}.twice`, "masked"],
  "a `function` over one": ["int", (r: string) => `${r}.fee()`, "masked"],
  "a part's masked field": ["int", (r: string) => `${r}.slips.sum(s => s.cost)`, "masked"],
  "a `secret`": ["int", (r: string) => `${r}.code`, "secret"],
  "a `function` over one of those": ["int", (r: string) => `${r}.next()`, "secret"],
  "a `secret` in a value object": ["int", (r: string) => `${r}.key.raw`, "secret"],
} as const;
type Member = (typeof MEMBERS)[keyof typeof MEMBERS];

/** Each way to reach the member of the row `r`; the service operation `op` it goes
 *  through reads it off its own parameter. */
const SPELLINGS: Record<
  string,
  (r: string, read: Member[1], op: string) => { value: string; take?: string; inner?: string }
> = {
  "its name": (r, read) => ({ value: read(r) }),
  parentheses: (r, read) => ({ value: read(`(${r})`) }),
  "two pairs of them": (r, read) => ({ value: read(`((${r}))`) }),
  "a choice": (r, read) => ({ value: read(`(1 > 2 ? ${r} : ${r})`) }),
  "a `match`": (r, read) => ({ value: read(`(match { 1 > 2 => ${r} else => ${r} })`) }),
  "a list": (r, read) => ({ value: `[${r}].map(x => ${read("x")}).first()` }),
  "a domain service": (r, read, op) => ({ value: `Peek.${op}(${r})`, take: `return ${read("x")}` }),
  "a `let` of one": (r, read, op) => ({
    value: `Peek.${op}(${r})`,
    take: `let y = x  return ${read("y")}`,
  }),
  "a branch of one": (r, read, op) => ({
    value: `Peek.${op}(${r})`,
    take: `if ${read("x")} > 1 { return 1 }  return 0`,
  }),
  "a rule of one": (r, read, op) => ({
    value: `Peek.${op}(${r})`,
    take: `precondition ${read("x")} > 1  return 1`,
  }),
  "a service that calls it": (r, read, op) => ({
    value: `Peek.${op}((${r}))`,
    take: `return Peek.${op}In(x)`,
    inner: `return ${read("(x)")}`,
  }),
};

/** Each row a projection of `Desk` gathers, by the name it is read by. */
const ROWS = {
  "the source": ["from Acct as a", "a"],
  "a join": ["from Link as l  join Acct as a on l.owner", "a"],
  "a join through an optional key": ["from Link as l  join Acct as a on l.backup", "a"],
  "a second join": ["from Chain as c  join Link as l on c.link  join Acct as a on l.owner", "a"],
  "one of two joins of it": [
    "from Link as l  join Acct as a on l.owner  join Acct as b on l.backup",
    "b",
  ],
  "a join beside a source of it": ["from Acct as b  join Acct as a on b.boss", "a"],
} as const;

const model = (projection: string, members = "", service = "", beside = "") => `system S {
  roles { hr staff }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    context C has handlers {
      valueObject Key { label: string  secret raw: int }
      aggregate Acct has crud {
        name: string
        size: int
        pay: int ${MASK}
        secret code: int
        key: Key
        boss: Acct id
        contains slips: Slip[]
        entity Slip { label: string  cost: int ${MASK} }
        derived twice: int = pay * 2
        function fee(): int = pay + 1
        function next(): int = code + 1
        ${members}
      }
      aggregate Link has crud {
        owner: Acct id
        backup: Acct id?
        contains lines: Line[]
        entity Line { pay: int  code: int  size: int }
      }
      aggregate Chain has crud { link: Link id }
      domainService Peek {
        operation size(x: Acct): int { return x.size }
        ${service}
      }
      ${projection}
    }
    ${beside}
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node, contexts: [C], resources: [st], port: 8080, auth: required, serves: none }
}`;

/** The codes of the mask diagnostics and errors, and the fields `R` nulls. */
async function read(source: string): Promise<{ codes: string[]; nulled: string[] }> {
  const { model: ast, errors } = await parseString(source);
  expect(errors).toEqual([]);
  const loom = toLoomModel(ast);
  const found = validateLoomModel(loom).filter(
    (d) => d.code?.startsWith("loom.mask-") || d.severity === "error",
  );
  const contexts = loom.systems[0]!.subdomains.flatMap((s) => s.contexts);
  const r = contexts.flatMap((c) => c.projections).find((p) => p.name === "R");
  return {
    codes: [...new Set(found.map((d) => d.code!))],
    nulled: (r?.query?.rowMasks ?? []).map((m) => m.field),
  };
}

const CLEAR = { codes: [], nulled: [] };
const ANSWERS = {
  masked: { codes: [], nulled: ["h"] },
  secret: { codes: ["loom.mask-flow"], nulled: [] },
};
const ACCEPTED = { codes: ["loom.mask-exposed"], nulled: [] };

const projection = (rows: string, type: string, value: string): string =>
  `projection R { h: ${type}?  ${rows}  select h = ${value} }`;

/** Every member reached off `row` by one spelling: the value, and the service
 *  operations it calls. */
const spelled = (spell: (typeof SPELLINGS)[string], row: string) =>
  Object.values(MEMBERS).map(([type, member, is], i) => {
    const { value, take, inner } = spell(row, member, `take${i}`);
    const op = (name: string, body?: string) =>
      body ? `operation ${name}(x: Acct): int { ${body} } ` : "";
    return { type, is, value, service: op(`take${i}`, take) + op(`take${i}In`, inner) };
  });

describe.each(Object.entries(ROWS))("a column read off %s", (_, [rows, row]) => {
  it.each(Object.entries(SPELLINGS))("through %s", async (_spelling, spell) => {
    const all = spelled(spell, row);
    const service = all.map((c) => c.service).join("");
    /** One column per value. */
    const columns = (values: readonly { name: string; type: string; value: string }[]) =>
      read(
        model(
          `projection R { ${values.map((c) => `${c.name}: ${c.type}?`).join("  ")}
            ${rows}  select ${values.map((c) => `${c.name} = ${c.value}`).join(", ")} }`,
          "",
          service,
        ),
      );
    const named = all.map((c, i) => ({ ...c, name: `h${i}` }));
    const open = named.filter((c) => c.is !== "secret");
    const nulled = open.filter((c) => c.is === "masked").map((c) => c.name);
    expect(await columns(open)).toEqual({ codes: [], nulled });
    const accepted = named
      .filter((c) => c.is !== "clear")
      .map((c) => ({ ...c, value: `exposed(${c.value})` }));
    expect(await columns(accepted)).toEqual(ACCEPTED);
    for (const c of named.filter((x) => x.is === "secret"))
      expect(await columns([c]), c.value).toEqual(ANSWERS.secret);
  });
});

describe("what a column does not read", () => {
  const JOIN = ROWS["a join"][0];

  it.each(["pay", "code", "size"])("is a joined row a lambda's `a` hides (%s)", async (member) => {
    const value = `l.lines.map(a => a.${member}).firstOrNull()`;
    expect(await read(model(projection(JOIN, "int", value)))).toEqual(CLEAR);
  });

  it("is a source row a lambda's parameter hides", async () => {
    const value = "a.lines.map(a => a.pay).firstOrNull()";
    expect(await read(model(projection("from Link as a", "int", value)))).toEqual(CLEAR);
  });

  it("is what a service leaves alone in the row it is given", async () => {
    expect(await read(model(projection(JOIN, "int", "Peek.size(a)")))).toEqual(CLEAR);
  });
});

// What a column's row and member are to the loads, the records and the serializers.
describe("the reads of the gathered rows a column makes", () => {
  const CHOSEN = "from Link as l  join Acct as a on l.owner  join Acct as b on l.backup";
  const whole = (alias: string) => ({ alias, call: false });
  const member = (alias: string, name: string, call = false) => ({ alias, member: name, call });
  it.each<[string, Omit<RowRead, "expr">[]]>([
    ["a.size", [member("a", "size")]],
    ["(a).size", [member("a", "size")]],
    ["((a)).fee()", [member("a", "fee", true)]],
    ["(a.size > 1 ? a : b).pay", [member("a", "pay"), member("b", "pay"), member("a", "size")]],
    ["(match { 1 > 2 => a else => b }).pay", [member("a", "pay"), member("b", "pay")]],
    ["Peek.size(a)", [whole("a")]],
    ["[a].map(x => x.size).first()", [whole("a")]],
    ["l.lines.map(a => a.size).firstOrNull()", [{ member: "lines", call: false }]],
    ["l.lines.map(a => (a).size).firstOrNull()", [{ member: "lines", call: false }]],
  ])("%s", async (value, expected) => {
    const { model: ast, errors } = await parseString(model(projection(CHOSEN, "int", value)));
    expect(errors).toEqual([]);
    const { projections } = toLoomModel(ast).systems[0]!.subdomains[0]!.contexts[0]!;
    const { joins, selects } = projections.find((p) => p.name === "R")!.query!;
    const reads = rowReads(selects![0]!.expr, new Set(joins.map((j) => j.alias)));
    expect(reads.map(({ expr: _, ...r }) => r)).toEqual(expected);
  });
});

describe("a `derived` value reads its own row", () => {
  it.each(Object.entries(SPELLINGS))("through %s", async (_spelling, spell) => {
    const all = spelled(spell, "this");
    const members = all.map((c, i) => `derived h${i}: ${c.type} = ${c.value}`).join("  ");
    const service = all.map((c) => c.service).join("");
    const { model: ast, errors } = await parseString(model("", members, service));
    expect(errors).toEqual([]);
    const loom = toLoomModel(ast);
    const { payloads, aggregates } = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const row = declaredResponseFor(payloads, aggregates.find((a) => a.name === "Acct")!)!;
    const refused = validateLoomModel(loom)
      .filter((d) => d.code === "loom.mask-flow")
      .map((d) => d.message);
    for (const [i, { is, value }] of all.entries()) {
      const field = row.fields.find((f) => f.name === `h${i}`)!;
      expect(fieldMask(field) !== undefined, value).toBe(is === "masked");
      expect(
        refused.some((m) => m.includes(`Acct.h${i}'`)),
        value,
      ).toBe(is === "secret");
    }
  });

  it("that a concrete inherits", async () => {
    const base = `abstract aggregate Base { rate: int ${MASK}  derived h: int = (this).rate }
      aggregate Leaf extends Base has crud { title: string }`;
    const { model: ast, errors } = await parseString(model(base));
    expect(errors).toEqual([]);
    const { aggregates, payloads } = toLoomModel(ast).systems[0]!.subdomains[0]!.contexts[0]!;
    const leaf = declaredResponseFor(payloads, aggregates.find((a) => a.name === "Leaf")!)!;
    expect(leaf.fields.filter((f) => fieldMask(f)).map((f) => f.name)).toEqual(["rate", "h"]);
  });
});

describe("a row of another context", () => {
  const beside = (rows: string, value: string) => `context D has handlers {
    aggregate Seat has crud { who: C.Acct id }
    projection R { h: int?  ${rows}  select h = ${value} }
  }`;
  const rows = {
    "the source": "from C.Acct as a",
    "a join": "from Seat as s  join C.Acct as a on s.who",
  };
  const spellings = ["a.F", "(a).F", "(1 > 2 ? a : a).F", "[a].map(x => x.F).first()"];
  it.each(Object.entries(rows))("%s", async (_, from) => {
    for (const s of spellings) {
      const at = (member: string) => read(model("", "", "", beside(from, s.replace("F", member))));
      expect(await at("size"), s).toEqual(CLEAR);
      expect(await at("pay"), s).toEqual(ANSWERS.masked);
      expect(await at("code"), s).toEqual(ANSWERS.secret);
    }
  });
});
