// The small spellings of the node emitters.  A wrong one changes what the generated code
// does (precedence, escaping), so each case evaluates the spelled text.

import { describe, expect, it } from "vitest";
import { ref } from "../../../src/generator/_imports/symbol.js";
import { tsNamed } from "../../../src/generator/_imports/ts.js";
import {
  gateStatements,
  settleGates,
  tsAndOperand,
  tsBare,
  tsEntry,
  tsNot,
  tsPlain,
  tsTemplate,
} from "../../../src/generator/typescript/ts-syntax.js";
import type { ExprIR } from "../../../src/ir/types/loom-ir.js";

const STRING = { kind: "primitive", name: "string" } as const;
const lit = (value: string): ExprIR => ({ kind: "literal", lit: "string", value });
const x: ExprIR = { kind: "ref", name: "x", refKind: "param", type: STRING };
const join = (left: ExprIR, right: ExprIR) =>
  ({ kind: "binary", op: "+", left, right, leftType: STRING, resultType: STRING }) as const;

const render = (e: ExprIR): string => {
  if (e.kind === "literal") return JSON.stringify(e.value);
  if (e.kind !== "binary") return "x";
  const [left, right] = [render(e.left), render(e.right)];
  return tsTemplate(left, right, e) ?? `${left} + ${right}`;
};
const run = (text: string, value: unknown): unknown => new Function("x", `return ${text};`)(value);

describe("tsNot", () => {
  it.each([
    ["x", "!x"],
    ["this.isMutable()", "!this.isMutable()"],
    ['a.b.gt(new Decimal("0"))', '!a.b.gt(new Decimal("0"))'],
    ["(a || b)", "!(a || b)"],
    ["a || b", "!(a || b)"],
    ["(a) || (b)", "!((a) || (b))"],
    ["a === b", "a !== b"],
    ["a !== null", "a === null"],
    ["a === b && c", "!(a === b && c)"],
    ["a === b === c", "!(a === b === c)"],
    ["a ? b : c === d", "!(a ? b : c === d)"],
    ["a > b", "!(a > b)"],
    ["await f()", "!(await f())"],
    ["f(a === b)", "!f(a === b)"],
  ])("negates %s as %s", (text, negated) => {
    expect(tsNot(text)).toBe(negated);
  });
});

describe("tsAndOperand, tsBare, tsEntry", () => {
  it("keeps the parentheses an operand of && needs", () => {
    const eq: ExprIR = { kind: "binary", op: "==", left: x, right: x };
    expect(tsAndOperand("a === b", eq)).toBe("a === b");
    expect(tsAndOperand("a ?? b === c", eq)).toBe("(a ?? b === c)");
    expect(tsAndOperand("a || b", x)).toBe("(a || b)");
  });

  it("drops only parentheses around the whole text", () => {
    expect(tsBare("(a && b(c))")).toBe("a && b(c)");
    expect(tsBare("(a) && (b)")).toBe("(a) && (b)");
    expect(tsBare("(a).b")).toBe("(a).b");
  });

  it("writes shorthand, plain and quoted entries", () => {
    expect([tsEntry("a", "a"), tsEntry("a", "b"), tsEntry("a-b", "b")]).toEqual([
      "a",
      "a: b",
      '"a-b": b',
    ]);
  });
});

describe("tsTemplate", () => {
  it.each([
    ["plain", join(join(lit("Order "), x), lit("!")), "Order v!"],
    ["backtick, backslash and quotes", join(lit("`\\\"'\n"), x), "`\\\"'\nv"],
    ["a hole written as text", join(lit("${x}"), x), "${x}v"],
    ["a dollar before a brace of the next text", join(join(lit("$"), lit("{x}")), x), "${x}v"],
    ["a dollar before a hole", join(lit("$"), x), "$v"],
  ])("%s", (_name, e, expected) => {
    const text = render(e);
    expect(text.startsWith("`")).toBe(true);
    expect(run(text, "v")).toBe(expected);
  });

  it("leaves a sum of numbers and a join without a text of the model alone", () => {
    expect(render(join(x, x))).toBe("x + x");
  });
});

describe("tsPlain", () => {
  it.each([
    ['(!u.isSystem) && (u.role === "a")', '!u.isSystem && u.role === "a"'],
    [
      "((await new R(open(work)).find(id)) !== null)",
      "(await new R(open(work)).find(id)) !== null",
    ],
    ['(u.permissions).includes("a.b")', 'u.permissions.includes("a.b")'],
    ["(a || b) && ((c === 1) || d)", "(a || b) && (c === 1 || d)"],
    ["(a && b) || c", "(a && b) || c"],
    ["((a && b)) && (c && d)", "a && b && c && d"],
    ["!(a === b)", "!(a === b)"],
    ["!((a && b))", "!(a && b)"],
    ["(c && ((a || b)))", "c && (a || b)"],
    ["(a ?? (b && c)) === d", "(a ?? (b && c)) === d"],
    ["(a?.b).c", "(a?.b).c"],
    ["f((a === b), (c))", "f(a === b, c)"],
    ['(xs).some((x) => (x === "("))', 'xs.some((x) => (x === "("))'],
    ["(input.at ?? null) !== null", "(input.at ?? null) !== null"],
    ["(1).toFixed()", "(1).toFixed()"],
    ["(false)", "false"],
    // A slash may open a regex, whose brackets and quotes group nothing.
    [
      "(a || xs.some((t) => /^\\)/.test(t))) && (c === 1)",
      "(a || xs.some((t) => /^\\)/.test(t))) && (c === 1)",
    ],
  ])("spells %s as %s", (text, plain) => {
    expect(tsPlain(text)).toBe(plain);
  });

  it("means the same, for every small condition", () => {
    const atoms = ["(a)", "(!b)", "!(a)", "(a === c)", "(x > 1)"];
    const pairs = (l: readonly string[], r: readonly string[]) =>
      l.flatMap((p) => r.flatMap((q) => [`(${p} && ${q})`, `(${p} || ${q})`, `(${p} === ${q})`]));
    const twos = pairs(atoms, atoms);
    // A parenthesis of the model stands around the one an operator is written in.
    const all = [...twos, ...pairs(twos, atoms), ...pairs(atoms, twos)].flatMap((t) => [
      t,
      `!${t}`,
      `!(${t})`,
    ]);
    const table = (text: string) =>
      new Function(
        `return [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15].map((n) => { const a = !!(n & 1), b = !!(n & 2), c = !!(n & 4), x = n & 8 ? 2 : 0; return ${text}; });`,
      )();
    const wrong = all.filter((t) => String(table(tsPlain(t))) !== String(table(t)));
    expect(wrong).toEqual([]);
  });
});

// Any nesting of what the emitters write, regexes and strings that hold brackets and
// quotes included.
describe("a condition of any shape", () => {
  const PLAIN = [
    ...["a", "(b)", "u.c", "(u.v?.w ?? null)", "(await p(a))", '" || "', "'('"],
    ...["xs.some((t) => (t === b))", "((l, r) => (l && (r || l)))(a, b)"],
  ];
  const REGEX = [
    '/^\\)/.test("(")',
    'xs.some((t) => /"/.test(t))',
    "xs.some((t) => /[(]/.test(t))",
  ];
  // A fixed sequence, so a failure repeats.
  let seed = 7;
  const next = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
  const make = (depth: number, atoms: readonly string[]): string => {
    if (depth === 0 || next(6) === 0) return atoms[next(atoms.length)]!;
    const [l, r, third] = [1, 2, 3].map(() => make(depth - 1, atoms));
    const text = [
      `(${l} && ${r})`,
      `(${l} || ${r})`,
      `(${l} === ${r})`,
      `!(${l})`,
      `(${l} ?? ${r})`,
      `(${l} ? ${r} : ${third})`,
    ][next(6)]!;
    return next(3) === 0 ? `(${text})` : text;
  };
  const AsyncFunction = (async () => {}).constructor as new (
    ...source: string[]
  ) => (...given: unknown[]) => Promise<unknown>;
  const VALUES = [null, undefined, 0, 1, "", "(", '"', true, false];
  const rows = Array.from({ length: 6 }, () => [next(9), next(9), next(9), next(9)]);
  const outcome = (body: string): Promise<unknown[]> => {
    const run = new AsyncFunction("a", "b", "u", "xs", "p", body);
    return Promise.all(
      rows.map(([a, b, c, w]) =>
        run(
          VALUES[a!],
          VALUES[b!],
          { c: VALUES[c!], v: w! % 2 === 0 ? null : { w: VALUES[w!] } },
          [VALUES[b!], "("],
          async (v: unknown) => v,
        ),
      ),
    );
  };

  it("keeps its value, its opposite, and who a gate refuses", async () => {
    const wrong: string[] = [];
    for (let i = 0; i < 1500; i++) {
      const text = make(4, i % 2 === 0 ? PLAIN : [...PLAIN, ...REGEX, "`t${a}`"]);
      const holds = await outcome(`return ${text};`);
      const gate = gateStatements([{ holds: text, refuse: "throw new Error();" }]).join("\n");
      const settled = settleGates(gate)
        .replace(" as boolean", "")
        .replace("throw new Error();", "return false;");
      const same =
        String(await outcome(`return ${tsPlain(text)};`)) === String(holds) &&
        String(await outcome(`return ${tsNot(tsPlain(text))};`)) === String(holds.map((h) => !h)) &&
        String(await outcome(`${settled}\nreturn true;`)) === String(holds.map(Boolean));
      if (!same) wrong.push(text);
    }
    expect(wrong).toEqual([]);
  });
});

// The compiler rejects a second comparison of a claim the first one narrowed, and code
// that never runs is absent: neither shows in a booted tier.
describe("settleGates", () => {
  const FORBIDDEN = ref(tsNamed("~/kernel/errors", "ForbiddenError"));
  const refuse = `throw new ${FORBIDDEN}("no");`;
  /** The body of a function that asks `gates`, then does `act`. */
  const body = (gates: readonly { holds: string; when?: string[] }[], act = "act();") => {
    const lines = [...gateStatements(gates.map((g) => ({ ...g, refuse }))), act];
    const module = ["export async function run(u: User) {", ...lines.map((l) => `  ${l}`), "}"];
    return settleGates(module.join("\n"))
      .replaceAll(refuse, "no();")
      .split("\n")
      .slice(1, -1)
      .map((l) => l.trim());
  };

  it.each([
    ['(!u.sys) && (u.role === "a")', 'u.sys || u.role !== "a"'],
    [
      '(u.sys === true) || (u.has).includes("a && b")',
      'u.sys !== true && !u.has.includes("a && b")',
    ],
    ["(u.sys) && (u.n > 1)", "!(u.sys && u.n > 1)"],
    ["(u.a || u.b) && u.c", "!((u.a || u.b) && u.c)"],
    [
      "((await new R(open(work)).find(id)) !== null)",
      "(await new R(open(work)).find(id)) === null",
    ],
  ])("refuses where %s does not hold: %s", (holds, refuses) => {
    expect(body([{ holds }])).toEqual([`if (${refuses}) no();`, "act();"]);
  });

  it("widens a gate where a later gate, or the act, compares the same claim", () => {
    const [a, b] = ["a", "b"].map((r) => ({ holds: `(u.role === "${r}")` }));
    expect(body([a!, b!])).toEqual([
      'if (!((u.role === "a") as boolean)) no();',
      'if (u.role !== "b") no();',
      "act();",
    ]);
    expect(body([a!], 'return u.role === "b";')[0]).toBe(
      'if (!((u.role === "a") as boolean)) no();',
    );
    const turned = { holds: '("b" === u.role)' };
    expect(body([a!, turned])[0]).toBe('if (!((u.role === "a") as boolean)) no();');
    expect(body([turned, a!])[0]).toBe('if (!(("b" === u.role) as boolean)) no();');
    expect(body([{ holds: "(u.roles)" }, b!])[0]).toBe("if (!u.roles) no();");
  });

  it("keeps what a test for null tells the code behind it", () => {
    expect(body([{ holds: "u.agent !== null" }], "return u.agent === row.agent;")[0]).toBe(
      "if (u.agent === null) no();",
    );
  });

  it("asks a gate that has a condition of its own only where that holds", () => {
    const gate = { when: ["sent"], holds: '!u.sys && u.role === "a"' };
    expect(body([gate])[0]).toBe('if (sent && (u.sys || u.role !== "a")) no();');
    expect(body([{ ...gate, holds: "(false)" }])).toEqual(["if (sent) no();", "act();"]);
  });

  it("asks nothing of a gate that always holds, and ends the code at one that never does", () => {
    expect(body([{ holds: "(true)" }, { holds: "(false)" }])).toEqual(["no();"]);
  });

  it("says that a function left without its answer has none", () => {
    const read = `export async function read(id: string) {
  const rows = open();
  ${refuse}
  const row = await rows.find(id);

  return row;
}

export const next = 1;
`;
    expect(settleGates(read)).toBe(`export async function read(id: string): Promise<never> {
  const rows = open();
  ${refuse}
}

export const next = 1;
`);
  });
});
