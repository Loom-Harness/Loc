// A rule's `snapshotId` is stored with every value it computed, so it may not
// survive a change of the rule.  The rule is the assigned expression and every
// formula it reaches by name, to the end (`src/language/rule-closure.ts`): each
// row changes one of those formulas and nothing else, and the id has to move.

import { describe, expect, it } from "vitest";
import { captureSnapshots, type LoomSnapDoc } from "../../src/system/loomsnap.js";
import { buildLoomModel } from "../_helpers/index.js";

interface Parts {
  /** Statements before the write. */
  before?: string;
  /** The assigned expression. */
  rule: string;
  /** Members of the aggregate, of its context, of the system. */
  member?: string;
  context?: string;
  system?: string;
}

const model = ({ before = "", rule, member = "", context = "", system = "" }: Parts): string =>
  `
system S {
  subdomain M {
    context C has handlers {
      valueObject Deal {
        amount: int
        derived tripled: int = amount * 3
        function twice(): int = amount * 2
      }
      error TooMuch { limit: int }
      abstract aggregate Base { rate: int  derived doubled: int = rate * 2 }
      aggregate Order extends Base {
        price: int
        deal: Deal
        contains lines: Line[]
        entity Line { qty: int  derived cost: int = qty * 5 }
        score: int provenanced = 0
        operation write(q: int) { ${before}  score := ${rule} }
        ${member}
      }
      ${context}
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] resources: [st] serves: none port: 4000 }
  ${system}
}
language Domain {
  term Order { plural: Orders }
  term Line { plural: Lines }
}
`;

/** The one rule of `source`: its id and what it lists. */
async function ruleOf(source: string) {
  const [file] = captureSnapshots(await buildLoomModel(source)).values();
  const entries = Object.entries((JSON.parse(file!) as LoomSnapDoc).snapshots);
  expect(entries.length).toBe(1);
  const [id, entry] = entries[0]!;
  return { id, uses: (entry.uses ?? []).map((u) => `${u.kind} ${u.name}`), entry };
}

const change = (source: string, [from, to]: readonly [string, string]): string => {
  expect(source).toContain(from);
  return source.replace(from, to);
};

const REACHED: readonly {
  what: string;
  parts: Parts;
  edit: readonly [string, string];
  uses: readonly string[];
}[] = [
  {
    what: "a let",
    parts: { before: "let net = q * price", rule: "net" },
    edit: ["q * price", "q * price * 9"],
    uses: ["let net"],
  },
  {
    what: "a let behind a let",
    parts: { before: "let a = q * price  let b = a + 1", rule: "b" },
    edit: ["q * price", "q * price * 9"],
    uses: ["let b", "let a"],
  },
  {
    what: "the value a match names",
    parts: {
      before: "let r = attempt(q)",
      rule: "match r { TooMuch t => t.limit, else => 0 }",
      member: "operation attempt(q: int): int or TooMuch { return q * 4 }",
    },
    edit: ["q * 4", "q * 5"],
    uses: ["let r", "operation Order.attempt"],
  },
  {
    what: "a function",
    parts: { rule: "calc(q)", member: "function calc(q: int): int = q * price" },
    edit: ["= q * price", "= q * price * 2"],
    uses: ["function Order.calc"],
  },
  {
    what: "a function behind a function",
    parts: {
      rule: "calc(q)",
      member: "function calc(q: int): int = deep(q) + 1  function deep(q: int): int = q * 7",
    },
    edit: ["q * 7", "q * 8"],
    uses: ["function Order.calc", "function Order.deep"],
  },
  {
    what: "a function with a block",
    parts: {
      rule: "calc(q)",
      member: "function calc(q: int): int { if q > 1 { return q * 7 } return q }",
    },
    edit: ["q > 1", "q > 2"],
    uses: ["function Order.calc"],
  },
  {
    what: "two functions that call each other",
    parts: {
      rule: "even(q)",
      member:
        "function even(q: int): int = q > 0 ? odd(q - 1) : 1  function odd(q: int): int = q > 0 ? even(q - 1) : 0",
    },
    edit: [": 0", ": 2"],
    uses: ["function Order.even", "function Order.odd"],
  },
  {
    what: "a derived field, and the one behind it",
    parts: {
      rule: "gross",
      member: "derived gross: int = net + 1  derived net: int = price * 3",
    },
    edit: ["price * 3", "price * 4"],
    uses: ["derived Order.gross", "derived Order.net"],
  },
  {
    what: "a derived field of a base",
    parts: { rule: "doubled" },
    edit: ["rate * 2", "rate * 3"],
    uses: ["derived Base.doubled"],
  },
  {
    what: "a derived field of a part, inside a lambda",
    parts: { rule: "lines.sum(l => l.cost)" },
    edit: ["qty * 5", "qty * 6"],
    uses: ["derived Line.cost"],
  },
  {
    what: "a value object's function",
    parts: { rule: "deal.twice()" },
    edit: ["amount * 2", "amount * 9"],
    uses: ["function Deal.twice"],
  },
  {
    what: "a value object's derived field",
    parts: { rule: "deal.tripled" },
    edit: ["amount * 3", "amount * 9"],
    uses: ["derived Deal.tripled"],
  },
  {
    what: "a criterion",
    parts: { rule: "Big() ? 1 : 2", context: "criterion Big of Order = price > 100" },
    edit: ["price > 100", "price > 200"],
    uses: ["criterion Big"],
  },
  {
    what: "a named policy",
    parts: { rule: "Cheap(q) ? 1 : 2", context: "policy Cheap(n: int): bool = n > 3" },
    edit: ["n > 3", "n > 4"],
    uses: ["policy Cheap"],
  },
  {
    what: "the result of a private operation",
    parts: {
      before: "let r = reserve(q)",
      rule: "r",
      member: "private operation reserve(q: int): int { return q * 8 }",
    },
    edit: ["q * 8", "q * 9"],
    uses: ["let r", "operation Order.reserve"],
  },
  {
    what: "a domain service",
    parts: {
      rule: "Rates.pick(q)",
      context: "domainService Rates { operation pick(q: int): int { return q * 9 } }",
    },
    edit: ["q * 9", "q * 10"],
    uses: ["service Rates.pick"],
  },
  {
    what: "a function of the system",
    parts: { rule: "top(q)", system: "function top(q: int): int = q * 77" },
    edit: ["q * 77", "q * 78"],
    uses: ["function top"],
  },
];

describe("what a provenanced rule covers", () => {
  it.each(REACHED)("a change of $what moves the id", async ({ parts, edit, uses }) => {
    const source = model(parts);
    const before = await ruleOf(source);
    const after = await ruleOf(change(source, edit));
    expect(before.uses).toEqual(uses);
    expect(after.uses).toEqual(uses);
    expect(after.id).not.toBe(before.id);
    // The rule's own text is the same: the capture shows what changed.
    expect(after.entry.expression.text).toBe(before.entry.expression.text);
    expect(JSON.stringify(after.entry.uses)).toContain(edit[1].replace(/^[=:] /, ""));
  });

  // How a rule is written, in its own text or in a formula behind it, moves no id.
  it.each([
    ["spacing", "(q + price) * 2 - q", "(q+price)*2   -  q"],
    ["a line break and a comment", "q * price", "q\n  // today's price\n  * price"],
    ["parentheses around the whole", "q * price", "((q * price))"],
    ["parentheses that repeat the precedence", "q + price * 2 - 1", "(q + (price * 2)) - 1"],
    [
      "parentheses in a chain of one logical operator",
      "q > 1 and price > 1 and q < 9 ? 1 : 2",
      "(q > 1 and (price > 1 and (q < 9))) ? 1 : 2",
    ],
  ])("%s moves no id", async (_what, one, other) => {
    expect((await ruleOf(model({ rule: one }))).id).toBe((await ruleOf(model({ rule: other }))).id);
    const behind = (body: string) =>
      model({ rule: "calc(q)", member: `function calc(q: int): int = ${body}` });
    expect((await ruleOf(behind(one))).id).toBe((await ruleOf(behind(other))).id);
  });

  it.each([
    ["an operand", "q * price", "price * q"],
    ["an operator", "q + price", "q - price"],
    ["a literal", "q * 2", "q * 3"],
    ["parentheses that group", "q * price + 1", "q * (price + 1)"],
    ["parentheses of a difference", "q - price - 1", "q - (price - 1)"],
    ["a logical operator", "q > 1 and price > 1 ? 1 : 2", "q > 1 or price > 1 ? 1 : 2"],
    ["a negation", "q > 1 ? 1 : 2", "not (q > 1) ? 1 : 2"],
  ])("%s moves the id", async (_what, one, other) => {
    expect((await ruleOf(model({ rule: one }))).id).not.toBe(
      (await ruleOf(model({ rule: other }))).id,
    );
  });

  it("a formula nothing reaches moves no id", async () => {
    const member = "function calc(q: int): int = q * price";
    const { id } = await ruleOf(model({ rule: "calc(q)", member }));
    const more = `${member}  function other(q: int): int = q * 3`;
    expect((await ruleOf(model({ rule: "calc(q)", member: more }))).id).toBe(id);
  });

  it("a binding of a statement `match` covers what is matched", async () => {
    const source = model({
      before: "let r = attempt(q)  match r { TooMuch t => { score := t.limit } else => { } }",
      rule: "1",
      member: "operation attempt(q: int): int or TooMuch { return q * 4 }",
    });
    const [file] = captureSnapshots(await buildLoomModel(source)).values();
    const entries = Object.values((JSON.parse(file!) as LoomSnapDoc).snapshots);
    const bound = entries.find((e) => e.expression.text === "t.limit");
    expect(bound?.uses?.map((u) => `${u.kind} ${u.name}`)).toEqual([
      "binding t",
      "let r",
      "operation Order.attempt",
    ]);
  });

  it("adding and removing the same value are two rules", async () => {
    const source = model({
      before: 'tags += "x"  tags -= "x"',
      rule: "1",
      member: "tags: string[] provenanced",
    });
    const [file] = captureSnapshots(await buildLoomModel(source)).values();
    const entries = Object.values((JSON.parse(file!) as LoomSnapDoc).snapshots);
    expect(entries.filter((e) => e.target.field === "tags").map((e) => e.op)).toEqual(["+=", "-="]);
  });

  it("`n += v` is the rule `n := n + v`", async () => {
    const source = model({
      before: "score += twice(q)  score := score + twice(q)  score -= twice(q)  score += q",
      rule: "1",
      member: "function twice(q: int): int = q * 2",
    });
    const [file] = captureSnapshots(await buildLoomModel(source)).values();
    const { snapshots } = JSON.parse(file!) as LoomSnapDoc;
    const entries = Object.values(snapshots).filter((e) => e.expression.text !== "1");
    // The written-out sum is no rule of its own.
    expect(entries.map((e) => `${e.op} ${e.expression.text}`).sort()).toEqual([
      ":= score + q",
      ":= score + twice(q)",
      ":= score - twice(q)",
    ]);
    expect(entries.find((e) => e.expression.text === "score + twice(q)")?.uses).toHaveLength(1);
  });

  it("a name bound again means the binding in scope", async () => {
    const source = model({
      before: "let x = q * 2  let price = x + 1",
      rule: "price",
      member: "function x(q: int): int = q",
    });
    expect((await ruleOf(source)).uses).toEqual(["let price", "let x"]);
  });

  it("a rule that reaches no formula lists none; its id is pinned", async () => {
    const { id, entry } = await ruleOf(model({ rule: "q * price" }));
    expect(entry).not.toHaveProperty("uses");
    // Rows store the id, so how it is computed may not change.
    expect(id).toBe("eb251c42");
  });
});
