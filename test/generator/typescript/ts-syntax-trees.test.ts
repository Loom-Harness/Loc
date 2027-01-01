// The spellings that choose the parentheses of a condition, held to the syntax tree of what
// they were given: each may drop a parenthesis and turn an equality round, and nothing else.
// Over random conditions, and over every call the emitters make for a sample of the corpus.
// Which parentheses a condition keeps shows in no booted tier unless a test sends the one
// request it decides on.

import { readFileSync } from "node:fs";
import ts from "typescript";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { CLOSE, OPEN } from "../../../src/generator/_imports/symbol.js";
import * as syntax from "../../../src/generator/typescript/ts-syntax.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const calls = vi.hoisted(() => ({
  tsNot: new Map<string, string>(),
  tsBare: new Map<string, string>(),
  tsPlain: new Map<string, string>(),
}));

vi.mock("../../../src/generator/typescript/ts-syntax.js", async (original) => {
  const real = await original<typeof syntax>();
  const kept =
    (name: keyof typeof calls) =>
    (text: string): string => {
      const out = real[name](text);
      calls[name].set(text, out);
      return out;
    };
  return {
    ...real,
    tsNot: kept("tsNot"),
    tsBare: kept("tsBare"),
    tsPlain: kept("tsPlain"),
    // Which reads each condition with `tsPlain` itself.
    gateStatements: (gates: Parameters<typeof real.gateStatements>[0]) => {
      for (const { holds } of gates) calls.tsPlain.set(holds, real.tsPlain(holds));
      return real.gateStatements(gates);
    },
  };
});

const PATTERNS = `system S {
  subdomain M {
    context C has handlers {
      aggregate Doc has crud {
        labels: string[]
        open: bool
        hot: bool
        operation go() {
          precondition (labels.any(t => t.matches("\\"")) or open) and (labels.any(t => t.matches("\\"")) or hot)
          open := false
        }
      }
    }
  }
  api A has routes(of: M)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], resources: [st], serves: A, port: 3000 }
}
language Domain { term Doc { plural: Docs } }`;

const REFERENCE = new RegExp(`${OPEN}[^${CLOSE}]*${CLOSE}`, "g");

/** The expression `text`, with a name for each reference to an import. */
function parsed(text: string): ts.Expression {
  const source = `async () => (${text.replace(REFERENCE, "ref_")}\n)`;
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.Latest, true);
  const { parseDiagnostics } = file as unknown as { parseDiagnostics: readonly unknown[] };
  if (parseDiagnostics.length > 0) throw new Error(`does not parse: ${text}`);
  const statement = file.statements[0] as ts.ExpressionStatement;
  return (statement.expression as ts.ArrowFunction).body as ts.Expression;
}

const bare = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) ? bare(e.expression) : e;

/** What a chain of one `&&` or `||` joins, however it is grouped: its value is the same. */
function operands(node: ts.Expression, operator: ts.SyntaxKind): unknown[] {
  const e = bare(node);
  return ts.isBinaryExpression(e) && e.operatorToken.kind === operator
    ? [...operands(e.left, operator), ...operands(e.right, operator)]
    : [tree(e)];
}

/** The tree of `node` without its parentheses. */
function tree(node: ts.Node): unknown {
  if (ts.isParenthesizedExpression(node)) return tree(node.expression);
  if (ts.isBinaryExpression(node) && /^(?:&&|\|\|)$/.test(node.operatorToken.getText()))
    return [node.operatorToken.getText(), ...operands(node, node.operatorToken.kind)];
  const children: unknown[] = [];
  node.forEachChild((c) => void children.push(tree(c)));
  const own = [
    node.kind,
    ts.isPrefixUnaryExpression(node) ? node.operator : 0,
    // `(a?.b).c` fails where `a?.b.c` does not.
    ts.isOptionalChain(node),
  ];
  return [...own, ...(children.length > 0 ? children : [node.getText()])];
}

const shape = (text: string): string => JSON.stringify(tree(parsed(text)));

/** The shapes the negation of `text` may have. */
function negations(text: string): string[] {
  const e = bare(parsed(text));
  const out = [shape(`!(${text})`)];
  const turned = { "===": "!==", "!==": "===" };
  if (ts.isBinaryExpression(e)) {
    const other = turned[e.operatorToken.getText() as "==="];
    if (other) out.push(shape(`(${e.left.getText()}) ${other} (${e.right.getText()})`));
  }
  return out;
}

const PLAIN = [
  ...["a", "(b)", "u.c", "(u.v?.w ?? null)", "(await p(a))", '" === "', "'('"],
  ...["xs.some((t) => (t === b))", "((l, r) => (l && (r || l)))(a, b)"],
];
/** With what an emitter does not read: a regex, a template, a division. */
const ALL = [
  ...PLAIN,
  ...['/^\\)/.test("(")', 'xs.some((t) => /"/.test(t))', "xs.some((t) => /[(]/.test(t))"],
  ...["x / 2", "`t${a}`"],
];
// A fixed sequence, so a failure repeats.
let seed = 11;
const next = (n: number): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return (seed >> 8) % n;
};
function condition(depth: number, atoms: readonly string[]): string {
  if (depth === 0 || next(6) === 0) return atoms[next(atoms.length)]!;
  const [l, r, other] = [1, 2, 3].map(() => condition(depth - 1, atoms));
  const text = [
    `(${l} && ${r})`,
    `(${l} || ${r})`,
    `(${l} === ${r})`,
    `(${l} !== ${r})`,
    `(${l} > ${r})`,
    `!(${l})`,
    `(${l} ?? ${r})`,
    `(${l} ? ${r} : ${other})`,
  ][next(8)]!;
  return next(3) === 0 ? `(${text})` : text;
}
/** One without the pair around the whole of it, as an emitter may hand it on. */
const unwrapped = (text: string): string =>
  bare(parsed(text)).getText() === text.slice(1, -1) ? text.slice(1, -1) : text;

describe("the parentheses of a condition", () => {
  it("group what they did, in random conditions", () => {
    const wrong: string[] = [];
    for (let i = 0; i < 3000; i++) {
      const given = condition(4, i % 4 < 2 ? PLAIN : ALL);
      const text = i % 2 === 0 ? given : unwrapped(given);
      if (!negations(text).includes(shape(syntax.tsNot(text)))) wrong.push(`not ${text}`);
      if (shape(syntax.tsBare(text)) !== shape(text)) wrong.push(`bare ${text}`);
      if (shape(syntax.tsPlain(text)) !== shape(text)) wrong.push(`plain ${text}`);
    }
    expect(wrong).toEqual([]);
  });

  describe("in a sample of the corpus", () => {
    const SAMPLE = [
      "absent-claim-rules",
      "error-codes",
      "invariant-answer",
      "system-gate",
      "tenant-links",
      "validation-messages",
      "vo-regex-invariant",
      "workflow-start-or-continue",
    ];
    beforeAll(async () => {
      for (const made of Object.values(calls)) made.clear();
      for (const id of SAMPLE) {
        const model = readFileSync(`test/fixtures/corpus/${id}.ddd`, "utf8");
        await generateSystemFiles(model.replaceAll("__PLATFORM__", "node"));
      }
      // Both halves of a conjunction hold a pattern with a quote in it.
      await generateSystemFiles(PATTERNS);
    }, 120_000);

    it("group what they did", () => {
      const wrong = [
        ...[...calls.tsNot].filter(([t, out]) => !negations(t).includes(shape(out))),
        ...[...calls.tsBare, ...calls.tsPlain].filter(([t, out]) => shape(out) !== shape(t)),
      ];
      expect(wrong).toEqual([]);
      expect(calls.tsNot.size).toBeGreaterThan(20);
      expect(calls.tsPlain.size).toBeGreaterThan(10);
      expect([...calls.tsNot.keys()].filter((t) => t.includes('/"/'))).not.toEqual([]);
    });
  });
});
