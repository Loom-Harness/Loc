// A gate is followed by the body it guards, so the printer parenthesises what
// would open that body itself.  One row per gate; each prints a value built
// without the parentheses, as an editor or a macro builds it, and reads the
// printed text back.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import {
  type Expression,
  isIfStmt,
  isInvariant,
  isObserveDecl,
  isOperation,
  isParenExpr,
  isProjection,
  isWorkflow,
  type Model,
} from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { printStmt } from "../../../src/language/print/print-stmt.js";
import { parseString } from "../../_helpers/index.js";

const source = (part: Partial<Record<string, string>>) => `
valueObject Fee { n: int }
system S {
  user { id: guid  admin: bool }
  subdomain D { context C has handlers {
    enum St { Open, Shut }
    aggregate Seat has crud { name: string  open: bool  st: St  fee: Fee?
      operation go() { }
      ${part.member ?? ""}
      ${part.invariant ?? ""}
    }
    ${part.context ?? ""}
  } }
}
language Domain { term Seat { plural: Seats } }`;

/** Conditions whose own text opens a brace or a branch. */
const CONDITIONS = [
  "open ? true : false",
  "match { open => true  else => false }",
  "fee == Fee { n: 1 }",
  "not open or (fee ?? Fee { n: 1 }) == Fee { n: 2 }",
];

interface Gate {
  /** The declaration with `gate` as its condition. */
  text: (gate: string) => string;
  /** The gate's slot in the parsed declaration, and the printed declaration. */
  at: (model: Model) => { holder: object; key: string; print: () => string; index?: number };
}

const first = <T>(model: Model, is: (n: unknown) => n is T, also: (n: T) => boolean): T =>
  AstUtils.streamAllContents(model)
    .filter((n): n is never => is(n) && also(n))
    .head()!;
const named = (name: string) => (n: { name?: string }) => n.name === name;

const GATES: Record<string, Gate> = {
  "an operation's requires": {
    text: (g) => source({ member: `operation x() requires ${g} { go() }` }),
    at: (m) => {
      const op = first(m, isOperation, named("x"));
      return { holder: op.gates, key: "0", print: () => printStructural(op) };
    },
  },
  "an operation's when": {
    text: (g) => source({ member: `operation x() when ${g} { go() }` }),
    at: (m) => {
      const op = first(m, isOperation, named("x"));
      return { holder: op, key: "when", print: () => printStructural(op) };
    },
  },
  "an if": {
    text: (g) => source({ member: `operation x() { if ${g} { go() } }` }),
    at: (m) => {
      const s = first(m, isIfStmt, () => true);
      return { holder: s, key: "cond", print: () => printStmt(s) };
    },
  },
  "a workflow's requires": {
    text: (g) => source({ context: `workflow x requires ${g} { create(n: int) { } }` }),
    at: (m) => {
      const w = first(m, isWorkflow, named("x"));
      return { holder: w, key: "gate", print: () => printStructural(w) };
    },
  },
  "a projection's requires": {
    text: (g) => source({ context: `projection X requires ${g} { n: int }` }),
    at: (m) => {
      const p = first(m, isProjection, named("X"));
      return { holder: p, key: "gate", print: () => printStructural(p) };
    },
  },
  "an observe's when": {
    text: (g) => source({ member: `observe onCreate when ${g} { go() }` }),
    at: (m) => {
      const o = first(m, isObserveDecl, () => true);
      return { holder: o, key: "guard", print: () => printStructural(o) };
    },
  },
};

describe.each(Object.entries(GATES))("%s", (_name, gate) => {
  it.each(CONDITIONS)("holds `%s` in parentheses", async (condition) => {
    const text = gate.text(`(${condition})`);
    const { model } = await parseString(text, { validate: false });
    const slot = gate.at(model);
    const holder = slot.holder as Record<string, Expression>;
    const written = holder[slot.key]!;
    if (!isParenExpr(written)) throw new Error("the gate is parenthesised in the source");
    const before = slot.print();
    holder[slot.key] = written.inner;
    expect(slot.print()).toBe(before);
  });

  it("prints a plain condition as it is", async () => {
    const { model } = await parseString(gate.text("open and st != Shut"), { validate: false });
    const slot = gate.at(model);
    expect(slot.print()).toMatch(/(requires|when|if) open and st != Shut/);
  });

  it("asks for the parentheses where the source leaves them out", async () => {
    const { errors } = await parseString(gate.text("open ? true : false"));
    expect(errors.join("\n")).toMatch(
      /The condition of '(requires|when|if)' ends at the first `\{`/,
    );
  });
});

it("an invariant's when has no body behind it", async () => {
  const { model, errors } = await parseString(
    source({ invariant: "invariant name != '' when open ? true : false".replace("''", '""') }),
  );
  expect(errors).toEqual([]);
  expect(printStructural(first(model, isInvariant, () => true))).toContain(
    "when open ? true : false",
  );
});
